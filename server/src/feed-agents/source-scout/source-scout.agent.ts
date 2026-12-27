import { env } from "../../config/env.js";
import type { FeedSourceName, ScoutCandidate, SerializedScoutFailure } from "../types.js";
import { scoutArbeitnow } from "./adapters/arbeitnow.adapter.js";
import { scoutCareersPages } from "./adapters/careers.adapter.js";
import { scoutRemotive } from "./adapters/remotive.adapter.js";
import { scoutSecEdgar } from "./adapters/sec-edgar.adapter.js";
import { scoutYc } from "./adapters/yc.adapter.js";

/**
 * Source Scout Agent
 * ------------------
 * Runs the enabled public-source adapters concurrently and returns a bounded,
 * deduplicated-ish list of raw candidates. Failures are isolated per source so
 * one flaky or blocked provider never stops the rest of the refresh.
 */

export type SourceScoutOptions = {
  sources?: FeedSourceName[];
  ycPages?: number;
  remotiveLimit?: number;
  arbeitnowLimit?: number;
  secLimit?: number;
  careersUrls?: string[];
};

export type SourceScoutResult = {
  candidates: ScoutCandidate[];
  counts: Record<string, number>;
  failures: SerializedScoutFailure[];
};

const ALL_SOURCES: FeedSourceName[] = ["yc", "remotive", "arbeitnow", "sec", "careers"];

export function configuredCareerUrls(override?: string[]): string[] {
  if (override) return override;
  return (env.FEED_CAREERS_URLS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export async function runSourceScout(options: SourceScoutOptions = {}): Promise<SourceScoutResult> {
  const sources = (options.sources && options.sources.length > 0 ? options.sources : ALL_SOURCES)
    .filter((source) => ALL_SOURCES.includes(source));
  const tasks: Array<{ source: FeedSourceName; promise: Promise<ScoutCandidate[]> }> = [];

  if (sources.includes("yc")) {
    tasks.push({ source: "yc", promise: scoutYc(options.ycPages ?? env.FEED_YC_PAGES) });
  }
  if (sources.includes("remotive")) {
    tasks.push({ source: "remotive", promise: scoutRemotive(options.remotiveLimit ?? env.FEED_REMOTIVE_LIMIT) });
  }
  if (sources.includes("arbeitnow")) {
    tasks.push({ source: "arbeitnow", promise: scoutArbeitnow(options.arbeitnowLimit ?? env.FEED_ARBEITNOW_LIMIT) });
  }
  if (sources.includes("sec")) {
    tasks.push({ source: "sec", promise: scoutSecEdgar(options.secLimit ?? env.FEED_SEC_LIMIT) });
  }
  if (sources.includes("careers")) {
    const urls = configuredCareerUrls(options.careersUrls);
    if (urls.length > 0) {
      tasks.push({ source: "careers", promise: scoutCareersPages(urls) });
    }
  }

  const settled = await Promise.allSettled(tasks.map((task) => task.promise));
  const counts: Record<string, number> = {};
  const failures: SerializedScoutFailure[] = [];
  const candidates: ScoutCandidate[] = [];

  settled.forEach((result, index) => {
    const source = tasks[index]!.source;
    if (result.status === "fulfilled") {
      counts[source] = result.value.length;
      candidates.push(...result.value);
    } else {
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
      failures.push({ source, message });
    }
  });

  return { candidates, counts, failures };
}
