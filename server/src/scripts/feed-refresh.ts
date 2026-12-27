import { prisma, sessionPool } from "../config/database.js";
import { cacheRedis, redis } from "../config/redis.js";
import { runFeedRefresh } from "../feed-agents/orchestrator.js";
import type { FeedSourceName } from "../feed-agents/types.js";

/**
 * Manual public feed refresh.
 *
 * Usage:
 *   npm run feed:refresh
 *   npm run feed:refresh -- --sources=yc,remotive,arbeitnow,sec,careers
 *   npm run feed:refresh -- --yc-pages=1 --remotive=25 --arbeitnow=20 --sec=5
 *   npm run feed:refresh -- --careers=https://example.com/careers
 *   npm run feed:refresh -- --backfill=0 --enrich=0 --no-prune
 */

function numericArg(name: string): number | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  if (!found) return undefined;
  const value = Number(found.slice(prefix.length));
  return Number.isFinite(value) ? value : undefined;
}

function stringArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main() {
  const sourcesArg = stringArg("sources");
  const sources = sourcesArg
    ? sourcesArg.split(",").map((value) => value.trim()).filter(Boolean) as FeedSourceName[]
    : undefined;
  const careersArg = stringArg("careers");
  const result = await runFeedRefresh({
    trigger: "cli",
    sources,
    ycPages: numericArg("yc-pages"),
    remotiveLimit: numericArg("remotive"),
    arbeitnowLimit: numericArg("arbeitnow"),
    secLimit: numericArg("sec"),
    careersUrls: careersArg ? careersArg.split(",").map((value) => value.trim()).filter(Boolean) : undefined,
    backfillLimit: numericArg("backfill"),
    websiteEnrichmentLimit: numericArg("enrich"),
    prune: !process.argv.includes("--no-prune")
  });
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((error) => {
    console.error("[feed-refresh] failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([
      prisma.$disconnect(),
      sessionPool.end(),
      cacheRedis.disconnect(),
      redis.disconnect()
    ]);
  });
