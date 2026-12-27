import { prisma, sessionPool } from "../config/database.js";
import { cacheRedis, redis } from "../config/redis.js";
import { runFeedBackfill } from "../feed-agents/orchestrator.js";

/**
 * Backfill public companies from existing researched CompanyLead rows.
 *
 * Only public company columns are read, users with publicFeedOptOut=true are
 * skipped, and each private lead is linked to the canonical PublicCompany.
 *
 * Usage:
 *   npm run feed:backfill
 *   npm run feed:backfill -- --limit=500
 */

function numericArg(name: string): number | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  if (!found) return undefined;
  const value = Number(found.slice(prefix.length));
  return Number.isFinite(value) ? value : undefined;
}

async function main() {
  const result = await runFeedBackfill({ limit: numericArg("limit") ?? 300 });
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((error) => {
    console.error("[feed-backfill] failed:", error);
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
