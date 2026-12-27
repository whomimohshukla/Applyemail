import { z } from "zod";
import { companyDomain, normalizeCompanyName } from "../../services/company-identity.service.js";
import {
  sanitizeCompanyName,
  sanitizePublicText,
  sanitizePublicUrl
} from "../privacy-sanitizer/privacy-sanitizer.agent.js";
import type {
  ExtractedCandidate,
  ExtractedSignal,
  ExtractedSource,
  FeedSignalType,
  FeedSourceKind,
  ScoutCandidate
} from "../types.js";

/**
 * Extractor Agent
 * ---------------
 * Converts loose Scout candidates into strict, normalized public records.
 * Deterministic cleanup happens here (not in an LLM): HTML/entity cleanup,
 * URL canonicalization, length caps, email/phone stripping and Zod validation.
 * Anything that fails validation is dropped instead of guessed.
 */

const SIGNAL_TYPES = ["HIRING", "SEED_FUNDING", "REMOTE", "NEW_COMPANY", "EXPANSION"] as const;
const SOURCE_KINDS = [
  "YC", "JOBS_FEED", "CAREERS_PAGE", "SEC_EDGAR", "FUNDING_NEWS",
  "RESEARCHED", "WEB_SEARCH", "COMPANY_SITE"
] as const;

const SIGNAL_TTL_DAYS: Record<FeedSignalType, number> = {
  HIRING: 30,
  SEED_FUNDING: 180,
  REMOTE: 60,
  NEW_COMPANY: 30,
  EXPANSION: 90
};

const extractedCandidateSchema = z.object({
  name: z.string().min(1).max(120),
  normalizedName: z.string().min(1).max(140),
  website: z.string().max(1000).nullable(),
  domain: z.string().max(255).nullable(),
  logoUrl: z.string().max(1000).nullable(),
  description: z.string().max(320).nullable(),
  industry: z.string().max(80).nullable(),
  location: z.string().max(120).nullable(),
  teamSize: z.number().int().min(1).max(1_000_000).nullable(),
  remoteFriendly: z.boolean(),
  signals: z.array(z.object({
    type: z.enum(SIGNAL_TYPES),
    title: z.string().min(1).max(160),
    summary: z.string().max(360).nullable(),
    sourceUrl: z.string().min(1).max(1000),
    sourceName: z.string().max(120).nullable(),
    observedAt: z.date(),
    expiresAt: z.date(),
    confidence: z.number().int().min(0).max(100),
    dedupeKey: z.string().min(1).max(220)
  })).max(12),
  sources: z.array(z.object({
    kind: z.enum(SOURCE_KINDS),
    name: z.string().min(1).max(120),
    url: z.string().min(1).max(1000),
    key: z.string().min(1).max(180)
  })).max(10),
  origin: z.string().min(1).max(40),
  baseConfidence: z.number().int().min(0).max(100)
});

const DEFAULT_BASE_CONFIDENCE: Record<string, number> = {
  yc: 92,
  careers: 90,
  remotive: 80,
  arbeitnow: 76,
  sec: 70,
  research: 78,
  web: 68
};

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function localDate(value: unknown, fallback: Date): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return fallback;
}

function clampConfidence(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function extractCandidate(raw: ScoutCandidate, now = new Date()): ExtractedCandidate | null {
  const name = sanitizeCompanyName(raw.company.name);
  if (!name) return null;
  const normalizedName = normalizeCompanyName(name);
  if (!normalizedName) return null;

  const website = sanitizePublicUrl(raw.company.website, { rejectDirectory: true });
  const domain = website ? companyDomain(website) ?? null : null;
  const logoUrl = sanitizePublicUrl(raw.company.logoUrl);
  const description = sanitizePublicText(raw.company.description, { maxLength: 300 });
  const industry = sanitizePublicText(raw.company.industry, { maxLength: 60, stripLinks: false });
  const location = sanitizePublicText(raw.company.location, { maxLength: 120 });
  const rawTeamSize = raw.company.teamSize;
  const teamSize = typeof rawTeamSize === "number" && Number.isFinite(rawTeamSize) && rawTeamSize >= 1 && rawTeamSize <= 1_000_000
    ? Math.round(rawTeamSize)
    : null;

  const sources: ExtractedSource[] = [];
  const seenSourceKeys = new Set<string>();
  for (const source of raw.sources) {
    if (!SOURCE_KINDS.includes(source.kind as FeedSourceKind)) continue;
    const url = sanitizePublicUrl(source.url);
    const sourceName = sanitizePublicText(source.name, { maxLength: 100, stripLinks: false });
    const sourceKey = sanitizePublicText(source.key, { maxLength: 160, stripLinks: false });
    if (!url || !sourceName || !sourceKey || seenSourceKeys.has(sourceKey)) continue;
    seenSourceKeys.add(sourceKey);
    sources.push({ kind: source.kind, name: sourceName, url, key: sourceKey });
  }
  // A validated company website is itself a public source.
  if (website && domain && !sources.some((source) => source.url === website)) {
    sources.push({
      kind: "COMPANY_SITE",
      name: `Company website · ${domain}`,
      url: website,
      key: `website:${domain}`
    });
  }

  const signals: ExtractedSignal[] = [];
  const seenDedupe = new Set<string>();
  for (const signal of raw.signals) {
    if (!SIGNAL_TYPES.includes(signal.type as FeedSignalType)) continue;
    const title = sanitizePublicText(signal.title, { maxLength: 150, stripLinks: false });
    const summary = sanitizePublicText(signal.summary, { maxLength: 340 });
    const sourceUrl = sanitizePublicUrl(signal.sourceUrl);
    if (!title || !sourceUrl) continue;
    const observedAt = localDate(signal.observedAt, now);
    // Tolerate small clock skew, clamp far-future observations to now.
    const normalizedObservedAt = observedAt.getTime() > now.getTime() + 2 * 24 * 60 * 60 * 1000 ? now : observedAt;
    const suppliedExpiry = signal.expiresAt ? localDate(signal.expiresAt, normalizedObservedAt) : null;
    const expiresAt = suppliedExpiry && suppliedExpiry.getTime() > normalizedObservedAt.getTime()
      ? suppliedExpiry
      : addDays(normalizedObservedAt, SIGNAL_TTL_DAYS[signal.type]);
    if (expiresAt.getTime() <= now.getTime()) continue; // already stale
    const dedupe = sanitizePublicText(signal.dedupeKey, { maxLength: 200, stripLinks: false })
      ?? `${signal.type}:${raw.origin}:${normalizedName}`;
    if (seenDedupe.has(dedupe)) continue;
    seenDedupe.add(dedupe);
    const sourceName = sanitizePublicText(signal.sourceName, { maxLength: 100, stripLinks: false });
    signals.push({
      type: signal.type,
      title,
      summary: summary ?? null,
      sourceUrl,
      sourceName: sourceName ?? null,
      observedAt: normalizedObservedAt,
      expiresAt,
      confidence: clampConfidence(signal.confidence ?? (raw.baseConfidence ?? DEFAULT_BASE_CONFIDENCE[raw.origin] ?? 70)),
      dedupeKey: dedupe
    });
  }

  const candidate: ExtractedCandidate = {
    name,
    normalizedName,
    website,
    domain,
    logoUrl,
    description,
    industry,
    location,
    teamSize,
    remoteFriendly: raw.company.remoteFriendly === true,
    signals,
    sources,
    origin: raw.origin.slice(0, 40),
    baseConfidence: clampConfidence(raw.baseConfidence ?? DEFAULT_BASE_CONFIDENCE[raw.origin] ?? 70)
  };
  const parsed = extractedCandidateSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
