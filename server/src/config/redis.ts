import { Redis } from "ioredis";
import { logErrorOnce } from "../utils/log-error-once.js";
import { env } from "./env.js";

// Long-lived queue/worker connection. BullMQ requires `maxRetriesPerRequest:
// null` on the connection it owns, which also means commands issued while
// Redis is unreachable wait for reconnection instead of failing. That is
// correct for background jobs, but it must not be used for request-path
// reads: a Redis restart would stall every API call.
export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: true
});

/**
 * Fast-fail client for everything on the request path: sessions, the JSON
 * cache, rate limits, and one-off state such as billing orders.
 *
 * When Redis is unreachable these commands reject after a single reconnect
 * attempt (1s connect timeout) instead of waiting indefinitely for a restore,
 * so callers can fall back to Postgres or their own in-process copy. The
 * offline queue stays enabled because libraries such as rate-limit-redis
 * issue commands while the initial connection is still being established;
 * `maxRetriesPerRequest: 1` keeps those queued commands short-lived.
 */
export const cacheRedis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 1000,
  enableReadyCheck: true,
  // Commands that were in flight when the socket dropped must not be replayed
  // after a long reconnect: request-path callers time out and fall back.
  autoResendUnfulfilledCommands: false
});

/**
 * Hard ceiling for request-path Redis calls. ioredis can otherwise keep a
 * command queued for the whole reconnect loop; a timeout guarantees the
 * caller falls back to Postgres or an in-process copy instead of waiting.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  // Attach a handler so the abandoned command cannot surface as an unhandled
  // rejection when it eventually settles.
  promise.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

redis.on("error", (error: Error) => {
  logErrorOnce("ApplyEmail Redis connection error.", error);
});

cacheRedis.on("error", (error: Error) => {
  logErrorOnce("ApplyEmail cache Redis connection error.", error);
});
