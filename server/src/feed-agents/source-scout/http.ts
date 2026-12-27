import { env } from "../../config/env.js";

/**
 * Bounded public-source fetching for feed Scouts.
 * Every request has an abort timeout and a descriptive User-Agent so a slow
 * third-party source can never hold a worker slot forever.
 */
export async function fetchText(
  url: string,
  options: { timeoutMs?: number; headers?: Record<string, string>; userAgent?: string; maxBytes?: number } = {}
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "user-agent": options.userAgent ?? env.FEED_USER_AGENT,
      accept: "*/*",
      ...options.headers
    }
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
  }
  const maxBytes = options.maxBytes ?? 5_000_000;
  if (!response.body) {
    const text = await response.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  // Stop reading as soon as maxBytes arrives instead of downloading an
  // unbounded third-party response into memory first.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function fetchJson<T>(
  url: string,
  options: { timeoutMs?: number; headers?: Record<string, string>; userAgent?: string } = {}
): Promise<T> {
  const text = await fetchText(url, {
    ...options,
    headers: { accept: "application/json", ...options.headers }
  });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Invalid JSON from ${new URL(url).hostname}`);
  }
}

export function asString(value: unknown, maxLength = 400): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

export function asStringArray(value: unknown, maxItems = 12): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, maxItems);
}

export function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function parseDate(value: unknown, fallback: Date = new Date()): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Unix seconds (Arbeitnow) vs milliseconds.
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    if (Number.isFinite(date.getTime())) return date;
  }
  if (typeof value === "string" && value.trim()) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date;
  }
  return fallback;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}
