import { Queue, Worker } from "bullmq";
import { env } from "../config/env.js";
import { cacheRedis, redis, withTimeout } from "../config/redis.js";
import { runFeedRefresh, type FeedRefreshResult } from "../feed-agents/orchestrator.js";
import { logErrorOnce } from "../utils/log-error-once.js";

/**
 * Public Company Feed Worker
 * --------------------------
 * The bounded agent pipeline (Source Scout → Extractor → Verifier → Privacy
 * Sanitizer → Publisher) now runs ONLY when a signed-in user explicitly asks
 * to refresh the feed (or via the CLI scripts). There is no repeatable
 * scheduler and no boot-time scrape: idle deployments do zero external work
 * and zero feed database writes.
 *
 * One low-frequency job at a time (concurrency 1) plus a global cooldown keeps
 * public sources respectful and protects the free-tier deployment from
 * accidental refresh storms.
 */

const FEED_QUEUE_NAME = "applyemail-feed";
const LEGACY_SCHEDULER_ID = "feed-refresh-recurring";
const ACTIVE_KEY = "applyemail:feed:refresh:active";
const COOLDOWN_KEY = "applyemail:feed:refresh:cooldown";
const STATUS_KEY = "applyemail:feed:refresh:status";
const ACTIVE_TTL_SECONDS = 15 * 60;
const ACTIVE_HEARTBEAT_MS = 60 * 1000;
const STATUS_TTL_SECONDS = 7 * 24 * 60 * 60;

export type FeedRefreshState = "idle" | "queued" | "running" | "completed" | "failed";

export type FeedRefreshSummary = {
  rawCandidates: number;
  extracted: number;
  verified: number;
  published: number;
  review: number;
  rejected: number;
  createdCompanies: number;
  createdSignals: number;
  updatedSignals: number;
  backfillPublished: number;
  failures: number;
  errors: number;
};

export type FeedRefreshStatus = {
  state: FeedRefreshState;
  running: boolean;
  trigger: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastRefreshedAt: string | null;
  error: string | null;
  result: FeedRefreshSummary | null;
  retryAfterSeconds: number;
};

export type FeedRefreshRequestResult = {
  status: "queued" | "running" | "cooldown" | "disabled" | "unavailable";
  retryAfterSeconds: number;
};

type StoredRefreshStatus = {
  state: FeedRefreshState;
  trigger: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastRefreshedAt: string | null;
  error: string | null;
  result: FeedRefreshSummary | null;
};

const REFRESH_STATES: FeedRefreshState[] = ["idle", "queued", "running", "completed", "failed"];

let feedQueue: Queue | null = null;
let feedWorker: Worker | null = null;

function getQueue() {
  if (!feedQueue) {
    feedQueue = new Queue(FEED_QUEUE_NAME, {
      connection: redis,
      defaultJobOptions: {
        removeOnComplete: 20,
        removeOnFail: 50,
        attempts: 1
      }
    });
  }
  return feedQueue;
}

function summarizeRefresh(result: FeedRefreshResult): FeedRefreshSummary {
  return {
    rawCandidates: result.rawCandidates,
    extracted: result.extracted,
    verified: result.verified,
    published: result.published,
    review: result.review,
    rejected: result.rejected,
    createdCompanies: result.createdCompanies,
    createdSignals: result.createdSignals,
    updatedSignals: result.updatedSignals,
    backfillPublished: result.backfill.published,
    failures: result.failures.length,
    errors: result.errors.length
  };
}

function emptyStoredStatus(): StoredRefreshStatus {
  return {
    state: "idle",
    trigger: null,
    startedAt: null,
    finishedAt: null,
    lastRefreshedAt: null,
    error: null,
    result: null
  };
}

async function readStoredStatus(): Promise<StoredRefreshStatus> {
  try {
    const raw = await withTimeout(cacheRedis.get(STATUS_KEY), 800, "feed status read");
    if (!raw) return emptyStoredStatus();
    const parsed = JSON.parse(raw) as Partial<StoredRefreshStatus>;
    return {
      state: REFRESH_STATES.includes(parsed.state as FeedRefreshState) ? parsed.state as FeedRefreshState : "idle",
      trigger: typeof parsed.trigger === "string" ? parsed.trigger : null,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : null,
      finishedAt: typeof parsed.finishedAt === "string" ? parsed.finishedAt : null,
      lastRefreshedAt: typeof parsed.lastRefreshedAt === "string" ? parsed.lastRefreshedAt : null,
      error: typeof parsed.error === "string" ? parsed.error : null,
      result: parsed.result && typeof parsed.result === "object" ? parsed.result as FeedRefreshSummary : null
    };
  } catch {
    return emptyStoredStatus();
  }
}

async function writeStoredStatus(status: StoredRefreshStatus): Promise<void> {
  try {
    await withTimeout(
      cacheRedis.set(STATUS_KEY, JSON.stringify(status), "EX", STATUS_TTL_SECONDS),
      800,
      "feed status write"
    );
  } catch {
    // Status is best-effort; refresh itself never fails because of Redis.
  }
}

async function acquireKey(key: string, value: string, ttlSeconds: number): Promise<"ok" | "busy" | "error"> {
  try {
    const result = await withTimeout(
      cacheRedis.set(key, value, "EX", ttlSeconds, "NX"),
      800,
      "feed refresh lock"
    );
    return result === "OK" ? "ok" : "busy";
  } catch {
    return "error";
  }
}

async function releaseKey(key: string, token: string): Promise<void> {
  try {
    await withTimeout(
      cacheRedis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        token
      ),
      500,
      "feed refresh unlock"
    );
  } catch {
    // The TTL cleans up abandoned locks.
  }
}

async function renewKey(key: string, token: string, ttlSeconds: number): Promise<boolean> {
  try {
    const renewed = await withTimeout(
      cacheRedis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end",
        1,
        key,
        token,
        String(ttlSeconds)
      ),
      800,
      "feed refresh lock renew"
    );
    return renewed === 1;
  } catch {
    return false;
  }
}

async function clearKey(key: string): Promise<void> {
  try {
    await withTimeout(cacheRedis.del(key), 500, "feed lock clear");
  } catch {
    // Best-effort cleanup.
  }
}

async function setKey(key: string, value: string, ttlSeconds: number): Promise<boolean> {
  try {
    await withTimeout(cacheRedis.set(key, value, "EX", ttlSeconds), 800, "feed cooldown write");
    return true;
  } catch {
    return false;
  }
}

async function keyTtl(key: string): Promise<number> {
  try {
    const ttl = await withTimeout(cacheRedis.ttl(key), 500, "feed ttl read");
    return ttl > 0 ? ttl : 0;
  } catch {
    return 0;
  }
}

async function keyExists(key: string): Promise<boolean> {
  try {
    return (await withTimeout(cacheRedis.exists(key), 500, "feed lock read")) === 1;
  } catch {
    return false;
  }
}

export type FeedRefreshDecision =
  | { status: "disabled" }
  | { status: "running" }
  | { status: "cooldown"; retryAfterSeconds: number }
  | { status: "queued" };

/** Pure decision table for a manual refresh request (unit-testable). */
export function decideRefreshRequest(input: {
  enabled: boolean;
  active: boolean;
  cooldownSeconds: number;
}): FeedRefreshDecision {
  if (!input.enabled) return { status: "disabled" };
  if (input.active) return { status: "running" };
  if (input.cooldownSeconds > 0) return { status: "cooldown", retryAfterSeconds: input.cooldownSeconds };
  return { status: "queued" };
}

export async function getFeedRefreshStatus(): Promise<FeedRefreshStatus> {
  const [stored, active, retryAfterSeconds] = await Promise.all([
    readStoredStatus(),
    keyExists(ACTIVE_KEY),
    keyTtl(COOLDOWN_KEY)
  ]);
  const storedRunning = stored.state === "queued" || stored.state === "running";
  // A queued/running status without the active lock means the worker died or
  // restarted mid-refresh; surface it as failed instead of polling forever.
  const interrupted = !active && storedRunning;
  const running = active && storedRunning;
  return {
    state: interrupted ? "failed" : stored.state,
    running,
    trigger: stored.trigger,
    startedAt: stored.startedAt,
    finishedAt: stored.finishedAt,
    lastRefreshedAt: stored.lastRefreshedAt,
    error: interrupted ? (stored.error ?? "Refresh was interrupted. Please try again.") : stored.error,
    result: stored.result,
    retryAfterSeconds
  };
}

export async function requestFeedRefresh(): Promise<FeedRefreshRequestResult> {
  if (!env.FEED_ENABLED) return { status: "disabled", retryAfterSeconds: 0 };

  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const acquired = await acquireKey(ACTIVE_KEY, token, ACTIVE_TTL_SECONDS);
  if (acquired === "error") return { status: "unavailable", retryAfterSeconds: 0 };
  if (acquired === "busy") {
    const current = await getFeedRefreshStatus();
    return { status: "running", retryAfterSeconds: current.retryAfterSeconds };
  }

  const cooldownRemaining = await keyTtl(COOLDOWN_KEY);
  const decision = decideRefreshRequest({
    enabled: env.FEED_ENABLED,
    active: false,
    cooldownSeconds: cooldownRemaining
  });
  if (decision.status === "cooldown") {
    await releaseKey(ACTIVE_KEY, token);
    return { status: "cooldown", retryAfterSeconds: decision.retryAfterSeconds };
  }

  const previous = await readStoredStatus();
  const nowIso = new Date().toISOString();
  const queuedStatus: StoredRefreshStatus = {
    state: "queued",
    trigger: "manual",
    startedAt: nowIso,
    finishedAt: null,
    lastRefreshedAt: previous.lastRefreshedAt,
    error: null,
    result: null
  };
  await writeStoredStatus(queuedStatus);

  const cooldownSet = await setKey(COOLDOWN_KEY, "1", env.FEED_REFRESH_COOLDOWN_SECONDS);
  if (!cooldownSet) {
    await releaseKey(ACTIVE_KEY, token);
    return { status: "unavailable", retryAfterSeconds: 0 };
  }

  try {
    const queue = getQueue();
    await queue.add(
      "refresh-public-feed",
      { trigger: "manual", token },
      {
        jobId: `manual-${Date.now()}`,
        removeOnComplete: 20,
        removeOnFail: 50,
        attempts: 1
      }
    );
  } catch (error) {
    await releaseKey(ACTIVE_KEY, token);
    await clearKey(COOLDOWN_KEY);
    await writeStoredStatus({
      ...queuedStatus,
      state: "failed",
      finishedAt: new Date().toISOString(),
      error: "Could not queue the feed refresh."
    });
    throw error;
  }

  return { status: "queued", retryAfterSeconds: env.FEED_REFRESH_COOLDOWN_SECONDS };
}

function getWorker() {
  if (!feedWorker) {
    feedWorker = new Worker(
      FEED_QUEUE_NAME,
      async (job) => {
        const trigger = typeof job.data?.trigger === "string" ? job.data.trigger : "manual";
        const token = typeof job.data?.token === "string" ? job.data.token : null;
        const startedAt = new Date().toISOString();
        const previous = await readStoredStatus();
        await writeStoredStatus({
          state: "running",
          trigger,
          startedAt,
          finishedAt: null,
          lastRefreshedAt: previous.lastRefreshedAt,
          error: null,
          result: null
        });

        // A real refresh can take longer than the lock TTL when upstream
        // sources or the database are slow. Keep the lock alive while this
        // job is running so status never falsely reports it as interrupted
        // and another request cannot start a parallel refresh.
        const heartbeat = token
          ? setInterval(() => {
            void renewKey(ACTIVE_KEY, token, ACTIVE_TTL_SECONDS);
          }, ACTIVE_HEARTBEAT_MS)
          : null;
        heartbeat?.unref?.();

        try {
          const result = await runFeedRefresh({ trigger });
          await writeStoredStatus({
            state: "completed",
            trigger,
            startedAt,
            finishedAt: result.finishedAt,
            lastRefreshedAt: result.finishedAt,
            error: null,
            result: summarizeRefresh(result)
          });
          console.log("[feed-worker] refresh finished", JSON.stringify({
            trigger: result.trigger,
            rawCandidates: result.rawCandidates,
            extracted: result.extracted,
            verified: result.verified,
            published: result.published,
            review: result.review,
            rejected: result.rejected,
            createdCompanies: result.createdCompanies,
            createdSignals: result.createdSignals,
            updatedSignals: result.updatedSignals,
            prunedSignals: result.prunedSignals,
            failures: result.failures.length,
            errors: result.errors.length
          }));
          return result as FeedRefreshResult;
        } catch (error) {
          await writeStoredStatus({
            state: "failed",
            trigger,
            startedAt,
            finishedAt: new Date().toISOString(),
            lastRefreshedAt: previous.lastRefreshedAt,
            error: error instanceof Error ? error.message : "Feed refresh failed.",
            result: null
          });
          throw error;
        } finally {
          if (heartbeat) clearInterval(heartbeat);
          if (token) await releaseKey(ACTIVE_KEY, token);
          else await clearKey(ACTIVE_KEY);
        }
      },
      {
        connection: redis.duplicate(),
        concurrency: 1
      }
    );

    feedWorker.on("completed", (job) => {
      console.log(`[feed-worker] job ${job.id} completed`);
    });
    feedWorker.on("failed", (job, error) => {
      logErrorOnce(`[feed-worker] job ${job?.id ?? "unknown"} failed:`, error);
    });
    feedWorker.on("error", (error) => {
      logErrorOnce("[feed-worker] worker error:", error);
    });
  }
  return feedWorker;
}

export async function startFeedWorker() {
  if (!env.FEED_ENABLED) {
    console.log("[feed-worker] disabled via FEED_ENABLED=false");
    return;
  }
  const queue = getQueue();
  getWorker();

  // Clean up the old repeatable job installed by earlier releases so an
  // existing deployment truly stops refreshing until a user requests it.
  try {
    const removed = await queue.removeJobScheduler(LEGACY_SCHEDULER_ID);
    if (removed) console.log("[feed-worker] removed legacy automatic refresh scheduler");
  } catch (error) {
    logErrorOnce("[feed-worker] could not remove legacy scheduler:", error);
  }
  try {
    const pending = await queue.getJobs(["delayed", "waiting"], 0, 100);
    for (const job of pending) {
      const trigger = typeof job.data?.trigger === "string" ? job.data.trigger : "";
      if (trigger !== "manual" && job.id) {
        await job.remove().catch(() => undefined);
      }
    }
  } catch (error) {
    logErrorOnce("[feed-worker] could not clear legacy refresh jobs:", error);
  }
  // A previous process that crashed mid-refresh may have left the single-flight
  // lock behind; clear it so the next explicit request is not ignored until TTL.
  await clearKey(ACTIVE_KEY);

  console.log("[feed-worker] started; feed refreshes run only on user request");
}

export async function triggerFeedRefresh(trigger = "manual") {
  const queue = getQueue();
  return queue.add("refresh-public-feed", { trigger }, {
    removeOnComplete: 20,
    removeOnFail: 50,
    attempts: 1
  });
}

export async function stopFeedWorker() {
  if (feedWorker) await feedWorker.close();
  if (feedQueue) await feedQueue.close();
  feedWorker = null;
  feedQueue = null;
}
