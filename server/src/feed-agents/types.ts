/**
 * Shared contracts for the Public Company Feed agent pipeline.
 *
 * Scout adapters produce loose public-source candidates. The Extractor
 * normalizes them, the Verifier decides what may be published, the Privacy
 * Sanitizer strips contact/PII patterns, and the Publisher writes the public
 * tables. None of these types carry private workspace fields.
 */

export type FeedSignalType =
  | "HIRING"
  | "SEED_FUNDING"
  | "REMOTE"
  | "NEW_COMPANY"
  | "EXPANSION";

export type FeedSourceKind =
  | "YC"
  | "JOBS_FEED"
  | "CAREERS_PAGE"
  | "SEC_EDGAR"
  | "FUNDING_NEWS"
  | "RESEARCHED"
  | "WEB_SEARCH"
  | "COMPANY_SITE";

export type FeedSourceName = "yc" | "remotive" | "arbeitnow" | "sec" | "careers";

export type ScoutCompany = {
  name: string;
  website?: string | null;
  logoUrl?: string | null;
  description?: string | null;
  industry?: string | null;
  location?: string | null;
  teamSize?: number | null;
  remoteFriendly?: boolean | null;
};

export type ScoutSignal = {
  type: FeedSignalType;
  title: string;
  summary?: string | null;
  sourceUrl: string;
  sourceName?: string | null;
  observedAt?: string | Date | null;
  expiresAt?: string | Date | null;
  confidence?: number | null;
  dedupeKey: string;
};

export type ScoutSource = {
  kind: FeedSourceKind;
  name: string;
  url: string;
  key: string;
};

export type ScoutCandidate = {
  company: ScoutCompany;
  signals: ScoutSignal[];
  sources: ScoutSource[];
  /** Human-readable source name for debugging and confidence defaults. */
  origin: string;
  baseConfidence?: number;
};

export type ExtractedSignal = {
  type: FeedSignalType;
  title: string;
  summary: string | null;
  sourceUrl: string;
  sourceName: string | null;
  observedAt: Date;
  expiresAt: Date;
  confidence: number;
  dedupeKey: string;
};

export type ExtractedSource = {
  kind: FeedSourceKind;
  name: string;
  url: string;
  key: string;
};

export type ExtractedCandidate = {
  name: string;
  normalizedName: string;
  website: string | null;
  domain: string | null;
  logoUrl: string | null;
  description: string | null;
  industry: string | null;
  location: string | null;
  teamSize: number | null;
  remoteFriendly: boolean;
  signals: ExtractedSignal[];
  sources: ExtractedSource[];
  origin: string;
  baseConfidence: number;
};

export type VerifiedCandidate = ExtractedCandidate & {
  verdict: "publish" | "review" | "reject";
  confidence: number;
  issues: string[];
};

export type PublishOutcome = {
  companyId: string;
  slug: string;
  createdCompany: boolean;
  createdSignals: number;
  updatedSignals: number;
  upsertedSources: number;
};

export type SerializedScoutFailure = {
  source: string;
  message: string;
};
