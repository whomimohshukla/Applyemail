import type { ExtractedCandidate, VerifiedCandidate } from "../types.js";

/**
 * Verifier Agent
 * --------------
 * Rule-heavy gate between Extractor and Publisher. It never invents facts;
 * it checks structural provenance and computes a confidence score. Anything
 * below the publish bar goes to the "review" bucket (logged, not published)
 * rather than guessing.
 */

export const PUBLISH_CONFIDENCE_MIN = 60;

export function verifyCandidate(candidate: ExtractedCandidate, now = new Date()): VerifiedCandidate {
  const issues: string[] = [];
  if (!candidate.name || !candidate.normalizedName) issues.push("missing company name");
  if (candidate.website && !candidate.domain) issues.push("website did not yield a company domain");
  if (candidate.domain && candidate.domain.length > 253) issues.push("domain too long");

  for (const signal of candidate.signals) {
    if (!signal.sourceUrl) issues.push(`signal ${signal.dedupeKey} has no source URL`);
    if (signal.expiresAt.getTime() <= now.getTime()) issues.push(`signal ${signal.dedupeKey} is expired`);
    if (signal.observedAt.getTime() > now.getTime() + 2 * 24 * 60 * 60 * 1000) {
      issues.push(`signal ${signal.dedupeKey} has a future observation date`);
    }
  }

  // A company with no site/source/text at all is too thin to show.
  if (!candidate.website && candidate.sources.length === 0 && candidate.signals.length === 0) {
    issues.push("no public source or signal");
  }

  let confidence = candidate.baseConfidence;
  if (candidate.website) confidence += 6;
  if (candidate.domain) confidence += 4;
  if (candidate.sources.length > 0) confidence += 4;
  if (candidate.signals.length > 0) confidence += 4;
  if (candidate.description) confidence += 2;
  if (candidate.signals.some((signal) => signal.confidence >= 85)) confidence += 2;
  confidence = Math.max(0, Math.min(99, confidence - issues.length * 12));

  let verdict: VerifiedCandidate["verdict"] = "publish";
  if (issues.some((issue) => issue.includes("missing company name") || issue.includes("future observation") || issue.includes("no public source"))) {
    verdict = "reject";
  } else if (issues.length > 0 || confidence < PUBLISH_CONFIDENCE_MIN) {
    verdict = "review";
  }

  return { ...candidate, verdict, confidence, issues };
}
