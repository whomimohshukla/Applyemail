import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { env } from "./env.js";

const sessionDatabaseUrl = new URL(env.DATABASE_URL);
const sslMode = sessionDatabaseUrl.searchParams.get("sslmode")?.toLowerCase();
if (sslMode && ["prefer", "require", "verify-ca"].includes(sslMode)) {
  sessionDatabaseUrl.searchParams.set("sslmode", "verify-full");
}

// The hosted Neon pooler accepts far fewer simultaneous connections than
// Prisma's CPU-based default (17 on this host) — excess connections just
// queue at the pooler. Cap the client pool near what the pooler can serve
// and give queued queries a bounded wait instead of hanging.
const prismaUrl = new URL(sessionDatabaseUrl.toString());
if (!prismaUrl.searchParams.has("connection_limit")) {
  prismaUrl.searchParams.set("connection_limit", "10");
}
if (!prismaUrl.searchParams.has("pool_timeout")) {
  prismaUrl.searchParams.set("pool_timeout", "20");
}

const basePrisma = new PrismaClient({
  datasources: { db: { url: prismaUrl.toString() } }
});

export function isRetryableDbConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P1017" || code === "P1001" || code === "P1008" || code === "P2024") return true;
  const message = String((error as { message?: unknown }).message ?? "").toLowerCase();
  return (
    message.includes("server has closed the connection") ||
    message.includes("connection terminated unexpectedly") ||
    message.includes("econnreset") ||
    message.includes("connection reset") ||
    message.includes("can't reach database server") ||
    message.includes("the database server was reached but timed out") ||
    message.includes("timed out fetching a new connection")
  );
}

const DB_READ_RETRY_DELAYS_MS = [300, 900];

/**
 * Retry a read when the remote pooler drops the connection (Neon recycles
 * pooled connections and suspends idle computes, which surfaces as P1017
 * "Server has closed the connection" or P2024 pool timeouts). Up to three
 * attempts with backoff cover the few seconds a waking compute needs.
 * Writes are never retried through this helper — a lost response could
 * otherwise duplicate a mutation.
 */
export async function retryDbRead<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= DB_READ_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isRetryableDbConnectionError(error) || attempt === DB_READ_RETRY_DELAYS_MS.length) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, DB_READ_RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastError;
}

const READ_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy"
]);

/**
 * Every read through this client automatically survives transient pooler
 * disconnects, so a dropped Neon connection no longer surfaces as a 500 on
 * whichever endpoint happens to run first (auth, leads, billing, ...).
 *
 * Exported typed as the plain PrismaClient: the extension only wraps query
 * execution (results are unchanged), and the plain type keeps the extended
 * transaction client assignable everywhere `$transaction` callbacks pass it
 * to helpers typed against `Prisma.TransactionClient`.
 */
export const prisma = basePrisma.$extends({
  query: {
    $allOperations({ operation, args, query }) {
      if (!READ_OPERATIONS.has(operation)) return query(args);
      return retryDbRead(() => query(args));
    }
  }
}) as unknown as PrismaClient;
export const sessionPool = new Pool({
  connectionString: sessionDatabaseUrl.toString(),
  max: 5,
  // The dashboard boots several API calls at once and session fallbacks are
  // rare. Keeping the fallback pool warm avoids paying a full TLS + pooler
  // handshake (several seconds to the hosted database) on the next write.
  idleTimeoutMillis: 5 * 60_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000
});

// A transient network error on an idle pooled connection must not take down the
// whole API. Log it and let the pool discard the broken client.
sessionPool.on("error", (error) => {
  console.error("[db] idle PostgreSQL client error:", error.message);
});

/**
 * The hosted database is in another region, so establishing each new pooled
 * connection costs several seconds. Prisma opens connections lazily on the
 * first query, which means the first page load after every server start paid
 * that handshake (or several, when multiple API calls arrived together).
 * Warm a handful of connections at boot and nudge them periodically so user
 * requests find ready connections.
 */
export async function warmDatabase(prismaConnections = 4): Promise<void> {
  const probes: Array<Promise<unknown>> = [];
  for (let i = 0; i < prismaConnections; i++) {
    probes.push(prisma.$queryRaw`SELECT 1`.catch(() => undefined));
  }
  probes.push(sessionPool.query("SELECT 1").catch(() => undefined));
  await Promise.all(probes);
}

let keepAliveTimer: ReturnType<typeof setInterval> | undefined;

export function startDatabaseKeepAlive(intervalMs = 60_000): void {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    void Promise.all([
      prisma.$queryRaw`SELECT 1`.catch(() => undefined),
      prisma.$queryRaw`SELECT 1`.catch(() => undefined),
      prisma.$queryRaw`SELECT 1`.catch(() => undefined),
      prisma.$queryRaw`SELECT 1`.catch(() => undefined),
      sessionPool.query("SELECT 1").catch(() => undefined)
    ]);
  }, intervalMs);
  keepAliveTimer.unref?.();
}

export function stopDatabaseKeepAlive(): void {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
  }
}
