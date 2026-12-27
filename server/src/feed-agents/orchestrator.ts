import { bumpCacheVersion } from "../services/cache.service.js";
import { extractCandidate } from "./extractor/extractor.agent.js";
import { backfillResearchedCompanies, pruneExpiredSignals, publishCandidate, type BackfillResult } from "./publisher/publisher.agent.js";
import { enrichMissingWebsites } from "./source-scout/adapters/web-search.adapter.js";
import { runSourceScout, type SourceScoutOptions } from "./source-scout/source-scout.agent.js";
import type { ExtractedCandidate, PublishOutcome } from "./types.js";
import { verifyCandidate } from "./verifier/verifier.agent.js";

/**
 * Feed Agent Orchestrator
 * -----------------------
 * Scout → Extract → Verify → Privacy Sanitizer → Publish.
 *
 * Bounded and observable: every stage returns counts, adapter failures are
 * isolated, and nothing blocks an API request. Used by the BullMQ worker and
 * the manual scripts.
 */

export type FeedRefreshOptions = SourceScoutOptions & {
  trigger?: string;
  backfillLimit?: number;
  websiteEnrichmentLimit?: number;
  prune?: boolean;
};

export type FeedRefreshResult = {
  trigger: string;
  startedAt: string;
  finishedAt: string;
  sourceCounts: Record<string, number>;
  failures: Array<{ source: string; message: string }>;
  rawCandidates: number;
  extracted: number;
  deduped: number;
  verified: number;
  published: number;
  review: number;
  rejected: number;
  createdCompanies: number;
  createdSignals: number;
  updatedSignals: number;
  webEnriched: number;
  backfill: BackfillResult;
  prunedSignals: number;
  errors: string[];
};

function mergeInto(target: ExtractedCandidate, incoming: ExtractedCandidate): void {
  if (!target.website && incoming.website) target.website = incoming.website;
  if (!target.domain && incoming.domain) target.domain = incoming.domain;
  if (!target.logoUrl && incoming.logoUrl) target.logoUrl = incoming.logoUrl;
  if (!target.description && incoming.description) target.description = incoming.description;
  if (!target.industry && incoming.industry) target.industry = incoming.industry;
  if (!target.location && incoming.location) target.location = incoming.location;
  if (!target.teamSize && incoming.teamSize) target.teamSize = incoming.teamSize;
  if (incoming.remoteFriendly) target.remoteFriendly = true;
  if (incoming.baseConfidence > target.baseConfidence) target.baseConfidence = incoming.baseConfidence;

  const sourceKeys = new Set(target.sources.map((source) => source.key));
  for (const source of incoming.sources) {
    if (!sourceKeys.has(source.key)) {
      target.sources.push(source);
      sourceKeys.add(source.key);
    }
  }
  const signalKeys = new Set(target.signals.map((signal) => signal.dedupeKey));
  for (const signal of incoming.signals) {
    if (!signalKeys.has(signal.dedupeKey)) {
      target.signals.push(signal);
      signalKeys.add(signal.dedupeKey);
    }
  }
}

export function dedupeExtracted(candidates: ExtractedCandidate[]): ExtractedCandidate[] {
  const result: ExtractedCandidate[] = [];
  const byDomain = new Map<string, ExtractedCandidate>();
  const byName = new Map<string, ExtractedCandidate[]>();

  for (const candidate of candidates) {
    let match: ExtractedCandidate | undefined;
    if (candidate.domain) {
      match = byDomain.get(candidate.domain);
    }
    if (!match) {
      const sameName = byName.get(candidate.normalizedName) ?? [];
      match = sameName.find((existing) =>
        !candidate.domain || !existing.domain || existing.domain === candidate.domain
      );
    }
    if (match) {
      mergeInto(match, candidate);
      if (match.domain) byDomain.set(match.domain, match);
      continue;
    }
    const copy: ExtractedCandidate = {
      ...candidate,
      signals: [...candidate.signals],
      sources: [...candidate.sources]
    };
    result.push(copy);
    if (copy.domain) byDomain.set(copy.domain, copy);
    const list = byName.get(copy.normalizedName) ?? [];
    list.push(copy);
    byName.set(copy.normalizedName, list);
  }
  return result;
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function next(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index]!, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
  return results;
}

export async function runFeedRefresh(options: FeedRefreshOptions = {}): Promise<FeedRefreshResult> {
  const startedAt = new Date();
  const trigger = options.trigger ?? "manual";
  const errors: string[] = [];
  const scout = await runSourceScout(options);

  const extracted: ExtractedCandidate[] = [];
  for (const raw of scout.candidates) {
    const candidate = extractCandidate(raw, startedAt);
    if (candidate) extracted.push(candidate);
  }
  const deduped = dedupeExtracted(extracted);

  let webEnriched = 0;
  const enrichmentLimit = options.websiteEnrichmentLimit ?? 4;
  if (enrichmentLimit > 0) {
    try {
      const enrichment = await enrichMissingWebsites(deduped, enrichmentLimit);
      webEnriched = enrichment.enriched;
    } catch (error) {
      errors.push(`web-enrichment: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const verified = deduped.map((candidate) => verifyCandidate(candidate, startedAt));
  const publishable = verified.filter((candidate) => candidate.verdict === "publish");
  const review = verified.filter((candidate) => candidate.verdict === "review").length;
  const rejected = verified.filter((candidate) => candidate.verdict === "reject").length;

  const outcomes = await runWithConcurrency(publishable, 4, async (candidate): Promise<PublishOutcome | null> => {
    try {
      return await publishCandidate(candidate);
    } catch (error) {
      errors.push(`publish ${candidate.name}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  });
  const successful = outcomes.filter((outcome): outcome is PublishOutcome => Boolean(outcome));

  let backfill: BackfillResult = { scanned: 0, published: 0, reviewed: 0, failed: 0 };
  const backfillLimit = options.backfillLimit ?? 40;
  if (backfillLimit > 0) {
    try {
      backfill = await backfillResearchedCompanies({ limit: backfillLimit });
    } catch (error) {
      errors.push(`backfill: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let prunedSignals = 0;
  if (options.prune !== false) {
    try {
      prunedSignals = await pruneExpiredSignals(30);
    } catch (error) {
      errors.push(`prune: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (successful.length > 0) {
    await bumpCacheVersion("feed", "global");
  }

  const finishedAt = new Date();
  return {
    trigger,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    sourceCounts: scout.counts,
    failures: scout.failures,
    rawCandidates: scout.candidates.length,
    extracted: extracted.length,
    deduped: deduped.length,
    verified: verified.length,
    published: successful.length,
    review,
    rejected,
    createdCompanies: successful.filter((outcome) => outcome.createdCompany).length,
    createdSignals: successful.reduce((sum, outcome) => sum + outcome.createdSignals, 0),
    updatedSignals: successful.reduce((sum, outcome) => sum + outcome.updatedSignals, 0),
    webEnriched,
    backfill,
    prunedSignals,
    errors
  };
}

export async function runFeedBackfill(options: { limit?: number } = {}): Promise<BackfillResult> {
  return backfillResearchedCompanies(options);
}
