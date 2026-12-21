import { cacheRedis, withTimeout } from "../config/redis.js";

/**
 * Small fail-open JSON cache on top of Redis.
 *
 * The application database lives in a remote region, so every Postgres query
 * costs a long network round-trip. Hot, safely-cacheable reads (session
 * billing summaries, company lists, recent runs, resume/preferences) are
 * served from Redis instead. Every helper swallows Redis errors: if the
 * cache is unavailable the caller simply runs its normal database query, so
 * caching can never take a page down.
 *
 * Entries are served stale-while-revalidate: once the fresh window passes,
 * the last cached value is returned immediately and a single background load
 * refreshes it. That keeps navigation instant instead of making one unlucky
 * request pay the full remote-database round-trip whenever a TTL expires.
 *
 * Values must be JSON-serializable. That matches what Express sends anyway
 * (Dates become ISO strings), so cached payloads are wire-identical.
 */

const inflight = new Map<string, Promise<unknown>>();
// How long after the fresh window an entry may still be served while it
// refreshes in the background. Mutations invalidate their keys/namespaces
// immediately, so this only bounds reads after an un-invalidated change.
const DEFAULT_STALE_SECONDS = 300;

type CacheEnvelope<T> = {
  value: T;
  freshUntil: number;
};

// Bumped from v1 because stored values are now envelopes carrying freshness
// metadata. The prefix change makes old raw-JSON entries harmless.
function cacheKey(key: string) {
  return `applyemail:cache:v2:${key}`;
}

async function readCacheEntry<T>(key: string): Promise<CacheEnvelope<T> | null> {
  try {
    const raw = await withTimeout(cacheRedis.get(cacheKey(key)), 500, "cache read");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "value" in parsed &&
      typeof (parsed as CacheEnvelope<T>).freshUntil === "number"
    ) {
      return parsed as CacheEnvelope<T>;
    }
    // Tolerate a hand-written/legacy raw value: serve it indefinitely until
    // its Redis TTL expires.
    return { value: parsed as T, freshUntil: Number.POSITIVE_INFINITY };
  } catch {
    return null;
  }
}

async function writeCacheEntry(
  key: string,
  value: unknown,
  ttlSeconds: number,
  staleSeconds: number
): Promise<void> {
  try {
    const envelope: CacheEnvelope<unknown> = {
      value,
      freshUntil: Date.now() + ttlSeconds * 1000
    };
    const hardTtlSeconds = Math.max(1, ttlSeconds + staleSeconds);
    await withTimeout(
      cacheRedis.set(cacheKey(key), JSON.stringify(envelope), "EX", hardTtlSeconds),
      500,
      "cache write"
    );
  } catch {
    // Cache write failures are never worth surfacing to a user.
  }
}

export async function cacheGetJson<T>(key: string): Promise<T | null> {
  const entry = await readCacheEntry<T>(key);
  return entry ? entry.value : null;
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  await writeCacheEntry(key, value, ttlSeconds, 0);
}

export async function cacheDel(...keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await withTimeout(cacheRedis.del(...keys.map(cacheKey)), 500, "cache delete");
  } catch {
    // Fail open: a stale entry simply lives until its TTL expires.
  }
}

function loadAndCache<T>(
  key: string,
  ttlSeconds: number,
  staleSeconds: number,
  loader: () => Promise<T>
): Promise<T> {
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;

  const promise = (async () => {
    const value = await loader();
    await writeCacheEntry(key, value, ttlSeconds, staleSeconds);
    return value;
  })();
  inflight.set(key, promise);
  promise
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    })
    .catch(() => {
      // The original promise still reports the error to its caller.
    });
  return promise;
}

function refreshInBackground<T>(
  key: string,
  ttlSeconds: number,
  staleSeconds: number,
  loader: () => Promise<T>
): void {
  if (inflight.has(key)) return;
  const promise = (async () => {
    try {
      const value = await loader();
      await writeCacheEntry(key, value, ttlSeconds, staleSeconds);
    } catch {
      // Keep serving the stale copy; the next request will try again.
    }
  })();
  inflight.set(key, promise);
  promise
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    })
    .catch(() => {
      // Already swallowed above; this just silences the finally chain.
    });
}

/**
 * Read-through cache with in-flight de-duplication and stale-while-revalidate.
 * Concurrent requests for the same cold key share one database load instead
 * of stampeding Postgres.
 */
export async function cached<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
  staleSeconds = DEFAULT_STALE_SECONDS
): Promise<T> {
  const entry = await readCacheEntry<T>(key);
  if (entry) {
    if (Date.now() < entry.freshUntil) return entry.value;
    refreshInBackground(key, ttlSeconds, staleSeconds, loader);
    return entry.value;
  }
  return loadAndCache(key, ttlSeconds, staleSeconds, loader);
}

/**
 * Versioned cache namespaces. Bumping a namespace version orphans every key
 * under it (they expire by TTL), which is how list caches are invalidated
 * when the underlying rows change without tracking each individual key.
 */
function versionKey(namespace: string, userId: string) {
  return `version:${namespace}:${userId}`;
}

export async function cacheVersion(namespace: string, userId: string): Promise<string> {
  try {
    return (await withTimeout(cacheRedis.get(cacheKey(versionKey(namespace, userId))), 500, "cache version")) ?? "1";
  } catch {
    return "1";
  }
}

/** Invalidate every versioned entry for one user in a namespace. */
export async function bumpCacheVersion(namespace: string, userId: string): Promise<void> {
  try {
    const key = cacheKey(versionKey(namespace, userId));
    await withTimeout(cacheRedis.incr(key), 500, "cache version bump");
    await withTimeout(cacheRedis.expire(key, 24 * 60 * 60), 500, "cache version ttl");
  } catch {
    // Fail open.
  }
}

/** Cached read whose key rotates whenever `bumpCacheVersion` is called. */
export async function cachedVersioned<T>(
  namespace: string,
  userId: string,
  suffix: string,
  ttlSeconds: number,
  loader: () => Promise<T>
): Promise<T> {
  const version = await cacheVersion(namespace, userId);
  return cached(`${namespace}:${userId}:v${version}:${suffix}`, ttlSeconds, loader);
}
