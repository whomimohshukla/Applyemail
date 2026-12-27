import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, retryDbRead } from "../config/database.js";
import { env } from "../config/env.js";
import {
  extractContactFromText,
  getBestFreeGeminiModelIds,
  getConfiguredModels,
  getWritingChatModel,
  invokeWithModelFallback,
  isModelConfigured
} from "./resume.service.js";
import {
  isWebSearchConfigured,
  searchTavily,
  TavilySearchError,
  type SearchEvidence
} from "./company-research.agent.js";
import type { ResumeLinks, ResumeProfile } from "./research.schemas.js";
import {
  findContact,
  findDecisionMakers,
  searchPeople,
  ContactOutError,
  type ContactOutPerson
} from "./contactout.service.js";
import { selectBestApiKey } from "./contact-management.service.js";
import {
  isGmailReconnectRequired,
  refreshGmailToken,
  sendGmailMessage,
  type GmailCredentials
} from "./gmail.service.js";
import { hasReadableResumeFile, readResumeAttachment } from "./resume-storage.service.js";
import { renderPlainTextEmail, resumeSignatureLinks } from "./email-template.service.js";
import {
  FOLLOW_UP_STYLE_RULES,
  fallbackFollowUpBody,
  followUpLengthIssue,
  messageRecipientEmail,
  normalizeForComparison,
  sanitizeFollowUpBody,
  scheduleFollowUpOnce,
  shortenFollowUpBody
} from "./followup.service.js";
import { hasPremiumAccess } from "./subscription.service.js";
import { bumpCacheVersion } from "./cache.service.js";
import { assertRecipientAllowed } from "./bounce.service.js";
import {
  companyDomainFromEmail,
  domainNameMatchesCompany,
  fetchPublicPageSnapshot,
  registrableDomain,
  replaceSiblingDomains,
  type PublicPageSnapshot
} from "./website-verify.service.js";
import { NO_COMPANY_NAME } from "./company-identity.service.js";
import {
  belongsToTargetCompany,
  buildDiscoveryQueries,
  contactOutPeopleToCandidates,
  isFormerRoleText,
  linkedinUrlSupported,
  rankDiscoveryCandidates,
  targetCompanyDomain,
  type DiscoveryCandidate,
  type DiscoveryTarget
} from "./people-discovery.js";

const discoveredPeopleSchema = z.object({
  people: z.array(z.object({
    fullName: z.string().trim().min(2).max(120),
    position: z.string().trim().max(160).default(""),
    // The employer exactly as the evidence states it. Required for the
    // strict same-name-company disambiguation filter below.
    company: z.string().trim().max(120).default(""),
    linkedinUrl: z.string().url().nullable().default(null),
    evidenceUrl: z.string().url(),
    reason: z.string().trim().max(500).default(""),
    location: z.string().trim().max(160).default("")
  })).max(20)
});

const emailDraftSchema = z.object({
  subject: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(8000),
  coverLetter: z.string().trim().max(12_000).default(""),
  followUpSubject: z.string().trim().max(160).default(""),
  followUpBody: z.string().trim().max(2000).default("")
});

const followUpDraftSchema = z.object({
  subject: z.string().trim().max(160).default(""),
  body: z.string().trim().max(2000).default("")
});

const replyDraftSchema = z.object({
  body: z.string().trim().max(8000).default("")
});

export type DiscoveredPerson = {
  fullName: string;
  position: string;
  company?: string;
  linkedinUrl: string | null;
  evidenceUrl: string;
  reason: string;
  location?: string;
};

export type EmailDraft = z.infer<typeof emailDraftSchema>;

function evidenceKey(value: string) {
  try {
    const url = new URL(value);
    url.hash = "";
    if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "");
    return url.href;
  } catch {
    return value;
  }
}

function linkedinProfileUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
    if (!/^\/in\//i.test(url.pathname)) return null;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function companyDomain(website: string | null) {
  if (!website) return null;
  try {
    const host = new URL(website).hostname.replace(/^www\./, "");
    // A LinkedIn/company-directory URL is not the company's own domain.
    if (DIRECTORY_HOSTS.has(registrableDomain(host) ?? "")) return null;
    return host;
  } catch {
    return null;
  }
}

const DIRECTORY_HOSTS = new Set([
  "linkedin.com", "crunchbase.com", "wellfound.com", "facebook.com", "instagram.com",
  "x.com", "twitter.com", "glassdoor.com", "indeed.com", "zoominfo.com", "rocketreach.co", "theorg.com"
]);

/**
 * Strict entity check: does this candidate belong to THIS company (the
 * lead), not a different company that happens to share its name?
 */
export function personBelongsToCompany(
  target: { name: string; website: string | null },
  candidate: { companyName?: string | null; companyDomainOrUrl?: string | null; evidenceUrl?: string | null }
): boolean {
  return belongsToTargetCompany(target, {
    companyName: candidate.companyName,
    companyDomainOrUrl: candidate.companyDomainOrUrl,
    evidenceUrl: candidate.evidenceUrl
  });
}

/**
 * For ContactOut results: a result with no company signal at all is
 * trusted only when the lookup was anchored to the person's own LinkedIn
 * URL (identity already established from target-company evidence).
 */
export function contactOutResultBelongsToCompany(
  target: { name: string; website: string | null },
  candidate: { companyName?: string | null; companyDomainOrUrl?: string | null },
  anchoredByLinkedinUrl: boolean
): boolean {
  const hasCompanySignal = Boolean(candidate.companyName?.trim() || candidate.companyDomainOrUrl?.trim());
  if (!hasCompanySignal) return anchoredByLinkedinUrl;
  return belongsToTargetCompany(target, {
    companyName: candidate.companyName,
    companyDomainOrUrl: candidate.companyDomainOrUrl
  });
}

function samePersonName(a: string, b: string): boolean {
  const normalize = (value: string) =>
    value.toLowerCase().replace(/[^a-z\s-]/g, " ").split(/\s+/).filter(Boolean).filter((t) => t.length > 1 || t === "");
  const ta = normalize(a);
  const tb = normalize(b);
  if (ta.length === 0 || tb.length === 0) return true;
  const lastA = ta[ta.length - 1];
  const lastB = tb[tb.length - 1];
  if (lastA !== lastB) return false;
  const firstA = ta[0];
  const firstB = tb[0];
  return firstA === firstB || firstA?.[0] === firstB?.[0];
}

function strValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type ContactSocialsSource = {
  websiteUrl?: string | null;
  githubUrl?: string | null;
  linkedinUrl?: string | null;
  twitterUrl?: string | null;
  facebookUrl?: string | null;
  location?: string | null;
  photoUrl?: string | null;
  company?: string | null;
};

function contactSocialsSourceOf(contact: { sourceData?: unknown }): ContactSocialsSource | null {
  if (typeof contact.sourceData !== "object" || contact.sourceData === null || Array.isArray(contact.sourceData)) {
    return null;
  }
  const source = contact.sourceData as Record<string, unknown>;
  const socials = source.contactOut;
  if (typeof socials !== "object" || socials === null) {
    return null;
  }
  const record = socials as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = strValue(record[key]);
      if (value) return value;
    }
    return null;
  };
  return {
    websiteUrl: pick("websiteUrl", "website_url", "website", "blog") as string | null,
    githubUrl: pick("githubUrl", "github_url", "github") as string | null,
    linkedinUrl: pick("linkedinUrl", "linkedin_url", "linkedin") as string | null,
    twitterUrl: pick("twitterUrl", "twitter_url", "twitter", "x") as string | null,
    facebookUrl: pick("facebookUrl", "facebook_url", "facebook") as string | null,
    location: pick("location", "locationName", "city") as string | null,
    photoUrl: pick("photoUrl", "photo_url", "photo", "image") as string | null,
    company: pick("company", "companyName") as string | null
  };
}

function splitName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

export async function getContactOutKey(userId: string) {
  // The platform owns the email provider key. A stored key is used only as a
  // local fallback so existing workspaces keep working during setup.
  if (env.CONTACTOUT_API_KEY) return env.CONTACTOUT_API_KEY;
  const stored = await selectBestApiKey(userId, "contactout");
  return stored ?? null;
}

export async function resolveOutreachModelId(
  userId: string,
  leadId: string,
  requestedModelId?: string | null
) {
  if (requestedModelId && isModelConfigured(requestedModelId)) {
    return requestedModelId;
  }

  const latest = await prisma.researchCompany.findFirst({
    where: { leadId, run: { userId } },
    orderBy: { run: { createdAt: "desc" } },
    select: { run: { select: { modelId: true } } }
  });
  if (latest?.run.modelId && isModelConfigured(latest.run.modelId)) {
    return latest.run.modelId;
  }

  const configured = getConfiguredModels();
  if (configured.length === 0) {
    throw new Error("No AI model is configured. Add OPENAI_API_KEY or GEMINI_API_KEY to server/.env.");
  }
  return configured[0]!.id;
}

/**
 * Every email-writing path (direct drafts, Quick Send, campaigns, polish)
 * prefers the best configured free Gemini model, falling back to the normal
 * model resolution only when no Gemini key is configured.
 */
export async function resolveEmailModelId(
  userId: string,
  leadId: string,
  requestedModelId?: string | null
) {
  if (getBestFreeGeminiModelIds().length > 0) {
    return getEmailWritingModelIds(requestedModelId)[0]!;
  }
  return resolveOutreachModelId(userId, leadId, requestedModelId);
}

async function getResearchContext(userId: string, leadId: string) {
  const researchCompany = await retryDbRead(() =>
    prisma.researchCompany.findFirst({
      where: { leadId, run: { userId } },
      orderBy: { run: { createdAt: "desc" } },
      include: { run: { select: { prompt: true, modelId: true } } }
    })
  );
  return {
    prompt: researchCompany?.run.prompt ?? "",
    modelId: researchCompany?.run.modelId ?? null
  };
}

const MAX_DISCOVERY_PEOPLE = 16;
const MAX_DISCOVERY_SEARCH_RESULTS = 10;

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      try {
        results[index] = { status: "fulfilled", value: await worker(items[index]!, index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }));
  return results;
}

function normalizeWebsiteUrl(website: string | null): URL | null {
  if (!website?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website.trim() : `https://${website.trim()}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

function companyPagePriority(url: string): number {
  let pathname = "";
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    return -1;
  }
  if (!pathname || pathname === "/") return 0;
  if (/(?:^|\/)(?:privacy|terms|legal|cookie|login|signin|sign-in|signup|sign-up|register|account|cart|checkout|pricing|demo|support|help|faq|press|news|blog|events?|webinars?|podcast|resources?|download|integrations?|features?|solutions?|customers?|partners?|contact)(?:\/|$)/.test(pathname)) {
    return -1;
  }
  if (/(?:team|leadership|leaders|people|founders?|management|staff|crew|our-team|meet-the-team|employees|who-we-are|our-story|about)/.test(pathname)) {
    return 3;
  }
  if (/(?:company|mission|culture|careers?|jobs?|work-with-us|life-at)/.test(pathname)) {
    return 2;
  }
  return 0;
}

function snapshotEvidenceContent(snapshot: PublicPageSnapshot): string {
  return [snapshot.description, snapshot.text].map((part) => part.trim()).filter(Boolean).join("\n").slice(0, 12_000);
}

function mergeEvidence(store: Map<string, SearchEvidence>, entry: SearchEvidence): void {
  const url = entry.url.trim();
  if (!url) return;
  const key = evidenceKey(url);
  const existing = store.get(key);
  const content = (entry.content ?? "").trim();
  if (!existing) {
    store.set(key, {
      title: (entry.title || url).slice(0, 300),
      url,
      content: content.slice(0, 12_000)
    });
    return;
  }
  if (content.length > existing.content.length) {
    store.set(key, {
      title: (entry.title || existing.title || url).slice(0, 300),
      url: existing.url,
      content: content.slice(0, 12_000)
    });
  } else if (!existing.title && entry.title) {
    store.set(key, { ...existing, title: entry.title.slice(0, 300) });
  }
}

function addSnapshotEvidence(
  store: Map<string, SearchEvidence>,
  snapshot: PublicPageSnapshot,
  companyName: string
): void {
  const content = snapshotEvidenceContent(snapshot);
  if (!content && !snapshot.title) return;
  mergeEvidence(store, {
    title: snapshot.title || `${companyName} — company page`,
    url: snapshot.url,
    content
  });
}

async function collectWebsiteSnapshots(
  website: string | null,
  companyName: string
): Promise<{ snapshots: PublicPageSnapshot[]; attempted: Set<string> }> {
  const snapshots: PublicPageSnapshot[] = [];
  const attempted = new Set<string>();
  const startUrl = normalizeWebsiteUrl(website);
  if (!startUrl) return { snapshots, attempted };

  const fetchSnapshot = async (url: string): Promise<PublicPageSnapshot | null> => {
    const key = evidenceKey(url);
    if (attempted.has(key)) return null;
    attempted.add(key);
    const snapshot = await fetchPublicPageSnapshot(url, { maxChars: 12_000, exactUrl: true }).catch(() => null);
    if (snapshot) snapshots.push(snapshot);
    return snapshot;
  };

  const homepage = await fetchSnapshot(startUrl.href);
  const linkedPages = (homepage?.links ?? [])
    .map((url) => ({ url, priority: companyPagePriority(url) }))
    .filter((item) => item.priority > 0)
    .sort((a, b) => b.priority - a.priority)
    .map((item) => item.url)
    .filter((url) => !attempted.has(evidenceKey(url)))
    .slice(0, 5);
  await runWithConcurrency(linkedPages, 4, (url) => fetchSnapshot(url));

  const teamLikeSnapshots = snapshots.filter((snapshot) => companyPagePriority(snapshot.url) >= 2).length;
  if (teamLikeSnapshots < 2) {
    const origin = (() => {
      try {
        return new URL(homepage?.url ?? startUrl.href).origin;
      } catch {
        return startUrl.origin;
      }
    })();
    const commonPages = ["/team", "/about", "/leadership", "/about-us", "/people"]
      .map((path) => `${origin}${path}`)
      .filter((url) => !attempted.has(evidenceKey(url)))
      .slice(0, 5);
    await runWithConcurrency(commonPages, 4, (url) => fetchSnapshot(url));
  }

  return { snapshots, attempted };
}

async function fetchTargetDomainSearchPages(
  store: Map<string, SearchEvidence>,
  targetDomain: string | null,
  attempted: Set<string>
): Promise<PublicPageSnapshot[]> {
  if (!targetDomain) return [];
  const urls = [...store.values()]
    .filter((entry) => registrableDomain(entry.url) === targetDomain)
    .map((entry) => ({ url: entry.url, priority: companyPagePriority(entry.url) }))
    .filter((item) => item.priority > 0 && !attempted.has(evidenceKey(item.url)))
    .sort((a, b) => b.priority - a.priority)
    .map((item) => item.url)
    .slice(0, 4);
  const snapshots: PublicPageSnapshot[] = [];
  await runWithConcurrency(urls, 4, async (url) => {
    const key = evidenceKey(url);
    if (attempted.has(key)) return;
    attempted.add(key);
    const snapshot = await fetchPublicPageSnapshot(url, { maxChars: 12_000, exactUrl: true }).catch(() => null);
    if (snapshot) snapshots.push(snapshot);
  });
  return snapshots;
}

function selectDiscoveryEvidence(
  store: Map<string, SearchEvidence>,
  target: DiscoveryTarget,
  targetDomain: string | null
): SearchEvidence[] {
  const companyKey = target.name.trim().toLowerCase();
  const ranked = [...store.values()]
    .map((entry, index) => {
      const domain = registrableDomain(entry.url);
      let score = 0;
      if (targetDomain && domain === targetDomain) score += 120;
      if (/linkedin\.com\/in\//i.test(entry.url)) score += 70;
      if (companyPagePriority(entry.url) >= 2) score += 15;
      if (domain && targetDomain && domain !== targetDomain) score += 15;
      if (companyKey && `${entry.title} ${entry.content}`.toLowerCase().includes(companyKey)) score += 10;
      if (entry.content.length > 200) score += 5;
      return { entry, index, score, domain };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 26);
  return ranked.map((item, index) => ({
    title: item.entry.title.slice(0, 300),
    url: item.entry.url,
    content: item.entry.content.slice(
      0,
      targetDomain && item.domain === targetDomain && index < 8 ? 6_000 : 2_000
    )
  }));
}

function contactOutPersonKey(person: ContactOutPerson): string {
  const linkedin = linkedinProfileUrl(person.linkedinUrl);
  if (linkedin) return `li:${linkedin.toLowerCase()}`;
  const name = (person.fullName ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return `name:${name}|${(person.company ?? "").trim().toLowerCase()}`;
}

async function collectContactOutDiscoveryCandidates(input: {
  apiKey: string;
  companyName: string;
  target: DiscoveryTarget;
  targetDomain: string | null;
  existingCount: number;
}): Promise<{ candidates: DiscoveryCandidate[]; warning: string | null }> {
  type LoaderOutcome =
    | { ok: true; people: ContactOutPerson[] }
    | { ok: false; error: unknown };
  type LoadBatchResult = {
    people: ContactOutPerson[];
    fatalError: ContactOutError | null;
    failed: boolean;
  };
  const collectBatch = (outcomes: LoaderOutcome[]): LoadBatchResult => {
    const byKey = new Map<string, ContactOutPerson>();
    let fatal: ContactOutError | null = null;
    let failed = false;
    for (const outcome of outcomes) {
      if (outcome.ok) {
        for (const person of outcome.people) {
          const key = contactOutPersonKey(person);
          if (!byKey.has(key)) byKey.set(key, person);
        }
        continue;
      }
      failed = true;
      if (outcome.error instanceof ContactOutError) {
        if (outcome.error.code === "INVALID_API_KEY" || outcome.error.code === "SANDBOX_KEY") {
          fatal = outcome.error;
        }
      }
    }
    return { people: [...byKey.values()], fatalError: fatal, failed };
  };
  const runLoaders = async (loaders: Array<() => Promise<ContactOutPerson[]>>): Promise<LoadBatchResult> => {
    const outcomes = await Promise.all(loaders.map(async (loader): Promise<LoaderOutcome> => {
      try {
        return { ok: true, people: await loader() };
      } catch (error) {
        return { ok: false, error };
      }
    }));
    return collectBatch(outcomes);
  };

  const fetchPage = async (page: number): Promise<LoadBatchResult> => {
    if (input.targetDomain) {
      return runLoaders([
        () => searchPeople(input.apiKey, {
          companyDomain: input.targetDomain,
          pageSize: 25,
          page,
          revealInfo: false
        }),
        () => findDecisionMakers(input.apiKey, {
          domain: input.targetDomain,
          page,
          revealInfo: false
        })
      ]);
    }
    if (input.companyName.trim()) {
      return runLoaders([
        () => searchPeople(input.apiKey, {
          companyName: input.companyName,
          pageSize: 25,
          page,
          revealInfo: false
        }),
        () => findDecisionMakers(input.apiKey, {
          name: input.companyName,
          page,
          revealInfo: false
        })
      ]);
    }
    return { people: [], fatalError: null, failed: false };
  };

  const people = new Map<string, ContactOutPerson>();
  const mergeBatch = (batch: LoadBatchResult) => {
    for (const person of batch.people) {
      const key = contactOutPersonKey(person);
      if (!people.has(key)) people.set(key, person);
    }
  };

  const first = await fetchPage(1);
  mergeBatch(first);
  let fatalError = first.fatalError;
  let sourceFailed = first.failed;
  if (!fatalError && (input.existingCount > 0 || people.size >= 18)) {
    const second = await fetchPage(2);
    mergeBatch(second);
    if (second.fatalError) fatalError = second.fatalError;
    if (second.failed) sourceFailed = true;
  }

  const candidates = contactOutPeopleToCandidates([...people.values()], input.target, {
    anchorDomain: input.targetDomain,
    anchoredByCompanySearch: Boolean(input.targetDomain),
    sourceLabel: "company search"
  });

  let warning: string | null = null;
  if (candidates.length === 0 && (fatalError || sourceFailed)) {
    const fatalCode = fatalError?.code ?? null;
    if (fatalCode === "INVALID_API_KEY") {
      warning = "ContactOut people search was unavailable (check the saved API key), so people came from public web sources only.";
    } else if (fatalCode === "SANDBOX_KEY") {
      warning = "ContactOut returned sample data only for this key, so it was skipped for people search.";
    } else {
      warning = "ContactOut people search was unavailable, so people came from public web sources only.";
    }
  }
  return { candidates, warning };
}

/**
 * Find as many real, currently-employed people as possible at a company from
 * public web results, the company's own team/about pages, and ContactOut
 * (when a premium key is configured). People are strictly identity-checked,
 * ranked for relevance, deduped, and previously-saved contacts are excluded so
 * rerunning "Find more people" keeps surfacing genuinely new people.
 */
export async function discoverCompanyPeople(input: {
  companyName: string;
  website: string | null;
  industry: string | null;
  location: string | null;
  prompt: string;
  profile: ResumeProfile;
  modelId: string;
  existing?: Array<{ fullName: string; linkedinUrl?: string | null }>;
  contactOutKey?: string | null;
}): Promise<{ people: DiscoveredPerson[]; warnings: string[] }> {
  const warnings: string[] = [];
  const existing = input.existing ?? [];
  const target: DiscoveryTarget = {
    name: input.companyName,
    website: input.website,
    location: input.location
  };
  const targetDomain = targetCompanyDomain(input.website);
  const searchConfigured = isWebSearchConfigured();
  if (!searchConfigured && !normalizeWebsiteUrl(input.website) && !input.contactOutKey) {
    throw new Error("People search is not configured. Add TINYFISH_API_KEY, STEEL_API_KEY, or TAVILY_API_KEY to server/.env.");
  }

  const queries = buildDiscoveryQueries({
    companyName: input.companyName,
    website: input.website,
    industry: input.industry,
    location: input.location,
    profile: input.profile
  });
  const searchTasks: Array<{ query: string; page: number }> = queries.map((query) => ({ query, page: 0 }));
  // Repeat the strongest queries on the next result page so reruns surface
  // genuinely new people, and take a second page of top queries on first run.
  const pageTwoQueries = queries.slice(0, existing.length > 0 ? 5 : 2);
  for (const query of pageTwoQueries) {
    searchTasks.push({ query, page: 1 });
  }

  const searchPromise = searchConfigured
    ? runWithConcurrency(searchTasks, 4, (task) => searchTavily(task.query, {
        limit: MAX_DISCOVERY_SEARCH_RESULTS,
        page: task.page,
        purpose: "Find current founders, executives, senior team members, hiring managers and recruiters at this exact company for a personal outreach email."
      }))
    : Promise.resolve([] as Array<PromiseSettledResult<SearchEvidence[]>>);
  const websitePromise = collectWebsiteSnapshots(input.website, input.companyName)
    .catch(() => ({ snapshots: [] as PublicPageSnapshot[], attempted: new Set<string>() }));
  const contactOutPromise = input.contactOutKey
    ? collectContactOutDiscoveryCandidates({
        apiKey: input.contactOutKey,
        companyName: input.companyName,
        target,
        targetDomain,
        existingCount: existing.length
      }).catch(() => ({ candidates: [] as DiscoveryCandidate[], warning: null as string | null }))
    : Promise.resolve({ candidates: [] as DiscoveryCandidate[], warning: null as string | null });

  const [searchOutcomes, websiteResult, contactOutResult] = await Promise.all([
    searchPromise,
    websitePromise,
    contactOutPromise
  ]);

  const evidenceByUrl = new Map<string, SearchEvidence>();
  let searchFailures = 0;
  let searchFailureReason: unknown = null;
  for (const outcome of searchOutcomes) {
    if (outcome.status === "rejected") {
      searchFailures += 1;
      searchFailureReason = outcome.reason;
      continue;
    }
    for (const result of outcome.value) mergeEvidence(evidenceByUrl, result);
  }
  for (const snapshot of websiteResult.snapshots) {
    addSnapshotEvidence(evidenceByUrl, snapshot, input.companyName);
  }
  const searchPageSnapshots = await fetchTargetDomainSearchPages(
    evidenceByUrl,
    targetDomain,
    websiteResult.attempted
  ).catch(() => []);
  for (const snapshot of searchPageSnapshots) {
    addSnapshotEvidence(evidenceByUrl, snapshot, input.companyName);
  }

  const contactOutCandidates = contactOutResult.candidates;
  if (contactOutResult.warning) warnings.push(contactOutResult.warning);

  if (evidenceByUrl.size === 0 && contactOutCandidates.length === 0) {
    if (searchOutcomes.length > 0 && searchFailures === searchOutcomes.length) {
      if (searchFailureReason instanceof TavilySearchError) throw searchFailureReason;
      throw new Error("People search could not reach a public web source. Try again.");
    }
    throw new Error("No public people or team pages were found for this company.");
  }

  const evidenceList = [...evidenceByUrl.values()];
  const selectedEvidence = selectDiscoveryEvidence(evidenceByUrl, target, targetDomain);
  let modelCandidates: DiscoveryCandidate[] = [];
  if (selectedEvidence.length > 0) {
    const existingLines = existing
      .slice(0, 80)
      .map((person) => `${person.fullName}${person.linkedinUrl ? ` (${person.linkedinUrl})` : ""}`);
    try {
      const response = await invokeWithModelFallback(input.modelId, (model) =>
        model.withStructuredOutput(discoveredPeopleSchema).invoke([
          "You find REAL, CURRENTLY-EMPLOYED people at one specific company from the supplied public evidence.",
          "Maximize useful coverage: return every real person the evidence supports (up to 16), not just one or two. Include founders, co-founders, C-suite, VPs, heads, directors, managers, recruiters/talent/HR, and relevant engineers/product/design/marketing/sales/operations staff when named in the evidence.",
          "Prefer decision-makers and people relevant to the user's background, but include additional verified current employees when they are clearly named.",
          "Do not invent names, roles, companies, locations, or LinkedIn URLs. Only return a person when the supplied evidence names them and connects them to this company.",
          "STRICT COMPANY IDENTITY (critical): Many unrelated companies share the same or similar names (different domains, countries, or industries — for example different companies called AskVinny vs Vinny). The target is defined by its name AND website domain AND industry/location context below. Include a person ONLY when the evidence clearly shows they work at THIS company now: evidence on the company's own domain, or evidence naming this company (matching domain/industry/location) as their current employer. If evidence could belong to a same-name different company, EXCLUDE them — a missing person is far better than a wrong-company person.",
          "CURRENT EMPLOYMENT ONLY: exclude former employees, departed/alumni, board members, investors, and advisors. Never describe a past role as current.",
          "For every person, set `company` to their employer exactly as the evidence states it (or leave it empty only when evidence is on the target company's own domain). Copy `evidenceUrl` EXACTLY from a supplied evidence URL. Copy `linkedinUrl` ONLY if a full linkedin.com/in/<slug> profile URL appears in the supplied evidence; otherwise use null. Set `location` only when the evidence states it.",
          `Company: ${input.companyName}`,
          `Company website: ${input.website ?? "unknown"}`,
          `Industry: ${input.industry ?? "unknown"}`,
          `Location: ${input.location ?? "unknown"}`,
          `User's outreach intent: ${input.prompt || "Find the strongest real people to contact for a thoughtful cold email."}`,
          `User's background: ${JSON.stringify({
            headline: input.profile.headline,
            roles: input.profile.roles,
            skills: input.profile.skills.slice(0, 10),
            industries: input.profile.industries.slice(0, 5)
          })}`,
          existingLines.length > 0
            ? `Already saved for this company (do NOT return these again; find additional real people): ${existingLines.join("; ")}`
            : "",
          `Evidence:\n${JSON.stringify(selectedEvidence)}`,
          "Return up to 16 people, strongest outreach targets first. If none are clearly supported, return an empty list."
        ].filter(Boolean).join("\n\n")));

      for (const person of response.people) {
        const verifiedEvidence = evidenceByUrl.get(evidenceKey(person.evidenceUrl)) ??
          evidenceList.find((entry) => entry.url === person.evidenceUrl);
        if (!verifiedEvidence) continue;
        const suggestedLinkedin = linkedinProfileUrl(person.linkedinUrl);
        const linkedinUrl = suggestedLinkedin && linkedinUrlSupported(suggestedLinkedin, evidenceList)
          ? suggestedLinkedin
          : null;
        modelCandidates.push({
          fullName: person.fullName.trim(),
          position: (person.position ?? "").trim(),
          company: (person.company ?? "").trim() || undefined,
          linkedinUrl,
          evidenceUrl: verifiedEvidence.url,
          reason: (person.reason ?? "").trim(),
          location: (person.location ?? "").trim() || undefined,
          source: "web-search",
          evidenceContent: `${verifiedEvidence.title} ${verifiedEvidence.content}`.slice(0, 12_000)
        });
      }
    } catch (modelError) {
      if (contactOutCandidates.length === 0) throw modelError;
      warnings.push("AI extraction was unavailable, so only ContactOut results are shown.");
    }
  }

  const ranked = rankDiscoveryCandidates([...modelCandidates, ...contactOutCandidates], {
    target,
    profile: input.profile,
    existing,
    excludeExisting: existing.length > 0
  });
  const people: DiscoveredPerson[] = ranked.slice(0, MAX_DISCOVERY_PEOPLE).map((candidate) => ({
    fullName: candidate.fullName,
    position: candidate.position,
    company: candidate.company,
    linkedinUrl: candidate.linkedinUrl,
    evidenceUrl: candidate.evidenceUrl,
    reason: candidate.reason,
    location: candidate.location
  }));
  return { people, warnings: [...new Set(warnings)] };
}

export async function saveDiscoveredContacts(input: {
  userId: string;
  leadId: string;
  companyName: string;
  website: string | null;
  people: DiscoveredPerson[];
  apiKey: string | null;
}) {
  const warnings: string[] = [];
  const domain = companyDomain(input.website);
  let emailsFound = 0;
  const savedContacts: Array<{
    id: string;
    fullName: string;
    position: string | null;
    linkedinUrl: string | null;
    email: string | null;
    emails: string[];
    phoneNumber: string | null;
    emailVerified: boolean;
    sourceData: unknown;
  }> = [];

  for (const person of input.people) {
    let result: Awaited<ReturnType<typeof findContact>> | null = null;
    if (input.apiKey) {
      try {
        const { firstName, lastName } = splitName(person.fullName);
        result = await findContact(input.apiKey, person.linkedinUrl
          ? { linkedinUrl: person.linkedinUrl }
          : {
              firstName,
              lastName,
              companyName: input.companyName,
              ...(domain ? { companyDomain: domain } : {})
            });
      } catch (error) {
        if (error instanceof ContactOutError) {
          if (error.code === "INVALID_API_KEY") {
            warnings.push("Email lookup is temporarily unavailable. People were saved without emails.");
          } else if (error.code === "SANDBOX_KEY") {
            warnings.push("Email lookup is not enabled on this instance yet. People were saved without emails.");
          } else if (error.code === "INSUFFICIENT_CREDITS") {
            warnings.push("Email lookup is temporarily unavailable. People were saved without emails.");
          } else if (error.code === "RATE_LIMITED") {
            warnings.push("Email lookup is busy. Use “Find email” on each person to retry.");
          } else if (error.code === "NETWORK_ERROR") {
            warnings.push("Could not reach the email lookup service. People were saved without emails.");
          }
        }
      }
    }

    // Strict entity verification of the ContactOut result: a namesake at
    // a different company (same person name, different employer) must
    // never contribute its email/phone/position to this company.
    if (result) {
      const candidateCompany = result.details?.company?.name ?? result.company;
      const candidateDomain = result.details?.company?.domain ?? result.details?.company?.url ?? null;
      const belongs = contactOutResultBelongsToCompany(
        { name: input.companyName, website: input.website },
        { companyName: candidateCompany, companyDomainOrUrl: candidateDomain },
        Boolean(person.linkedinUrl)
      );
      const nameMatchesPerson = !result.fullName || samePersonName(result.fullName, person.fullName);
      if (!belongs || !nameMatchesPerson) {
        warnings.push("A matched profile belonged to a different company, so its email was not saved here.");
        result = null;
      }
    }

    let resultEmail = result?.email ?? null;
    let discardedEmail: string | null = null;
    // Never move/copy an email that belongs to a contact at ANOTHER
    // company of this user — that was the cross-company contamination.
    if (resultEmail) {
      const emailOwner = await prisma.contact.findFirst({
        where: { userId: input.userId, email: resultEmail, companyLeadId: { not: input.leadId } },
        select: { id: true }
      });
      if (emailOwner) {
        discardedEmail = resultEmail;
        resultEmail = null;
        warnings.push("That email already belongs to a contact at another company, so it was not copied here.");
      }
    }
    if (resultEmail) emailsFound += 1;

    const fullName = result?.fullName || person.fullName;
    const { firstName, lastName } = splitName(fullName);
    // Existing-contact matching is scoped to THIS company lead only.
    let existing = await prisma.contact.findFirst({
      where: {
        userId: input.userId,
        companyLeadId: input.leadId,
        OR: [
          ...(person.linkedinUrl ? [{ linkedinUrl: person.linkedinUrl }] : []),
          ...(result?.linkedinUrl && result.linkedinUrl !== person.linkedinUrl ? [{ linkedinUrl: result.linkedinUrl }] : []),
          ...(resultEmail ? [{ email: resultEmail }] : []),
          { fullName }
        ]
      }
    });

    const email = resultEmail ?? existing?.email ?? null;
    const foundEmails = result
      ? [...new Set([
          result.email,
          ...(result.details?.workEmails ?? []),
          ...(result.details?.personalEmails ?? []),
          ...(result.details?.emails ?? [])
        ].filter((value): value is string => Boolean(value) && value !== discardedEmail))]
      : [];
    const existingSourceData =
      existing?.sourceData && typeof existing.sourceData === "object" && !Array.isArray(existing.sourceData)
        ? existing.sourceData as Record<string, unknown>
        : {};
    const data = {
      companyLeadId: input.leadId,
      firstName: result?.firstName || firstName,
      lastName: result?.lastName || lastName,
      fullName,
      email,
      emails: [...new Set([...(existing?.emails ?? []), ...(email ? [email] : []), ...foundEmails])],
      emailVerified: result?.verified ?? existing?.emailVerified ?? false,
      emailSource: result ? "contactout" : existing?.emailSource ?? "public-profile",
      position: result?.position || person.position || existing?.position || null,
      linkedinUrl: result?.linkedinUrl || person.linkedinUrl || existing?.linkedinUrl,
      phoneNumber: result?.phoneNumber ?? existing?.phoneNumber ?? null,
      confidence: result?.confidence ?? existing?.confidence ?? null,
      sourceProvider: result ? "contactout" : existing?.sourceProvider ?? "web-search",
      sourceData: {
        ...existingSourceData,
        evidenceUrl: person.evidenceUrl ?? existingSourceData.evidenceUrl ?? null,
        reason: person.reason || existingSourceData.reason || null,
        // Never replace a previously enriched profile with null.
        ...(result ? { contactOut: result } : {}),
        ...(person.location?.trim() ? { location: person.location.trim() } : {})
      } as unknown as Prisma.InputJsonValue,
      apiCreditsUsed: result?.creditsUsed ?? 0
    };

    const saved = existing
      ? await prisma.contact.update({ where: { id: existing.id }, data })
      : await prisma.contact.create({ data: { userId: input.userId, ...data } });
    savedContacts.push({
      id: saved.id,
      fullName: saved.fullName,
      position: saved.position,
      linkedinUrl: saved.linkedinUrl,
      email: saved.email,
      emails: saved.emails,
      phoneNumber: saved.phoneNumber,
      emailVerified: saved.emailVerified,
      sourceData: saved.sourceData
    });
  }

  await bumpCacheVersion("contacts", input.userId);
  return { emailsFound, warnings: [...new Set(warnings)], contacts: savedContacts };
}

export async function findEmailForContact(userId: string, contactId: string) {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, userId },
    include: { companyLead: true }
  });
  if (!contact) throw new Error("Contact not found.");
  if (!contact.companyLead) throw new Error("This contact is not linked to a company.");

  const apiKey = await getContactOutKey(userId);
  if (!apiKey) {
    throw new Error("Email lookup is temporarily unavailable. Starter and Pro members can retry in a moment.");
  }

  const { firstName, lastName } = splitName(contact.fullName);
  const domain = companyDomain(contact.companyLead.website);
  let result: Awaited<ReturnType<typeof findContact>>;
  try {
    result = await findContact(apiKey, contact.linkedinUrl
      ? { linkedinUrl: contact.linkedinUrl }
      : {
          firstName,
          lastName,
          companyName: contact.companyLead.name,
          ...(domain ? { companyDomain: domain } : {})
        });
  } catch (error) {
    if (error instanceof ContactOutError) {
      switch (error.code) {
        case "INVALID_API_KEY":
          throw new Error("Email lookup is temporarily unavailable. Please try again later.");
        case "SANDBOX_KEY":
          throw new Error("Email lookup is not enabled on this instance yet. You can still add the email manually.");
        case "INSUFFICIENT_CREDITS":
          throw new Error("Email lookup is temporarily unavailable. Please try again later.");
        case "RATE_LIMITED":
          throw new Error("Email lookup is busy right now. Wait a minute and try again.");
        case "NETWORK_ERROR":
          throw new Error("Could not reach the email lookup service. Check your connection and try again.");
        case "NOT_FOUND":
          throw new Error("We could not match this person. Paste the email manually or check their LinkedIn URL.");
        default:
          throw new Error(error.message);
      }
    }
    throw error;
  }

  if (!result.email) {
    throw new Error("We matched this person but returned no email. Try the manual entry below.");
  }

  // Strict entity verification: the matched profile must belong to THIS
  // company, not a same-name different company or a namesake person.
  const candidateCompany = result.details?.company?.name ?? result.company;
  const candidateDomain = result.details?.company?.domain ?? result.details?.company?.url ?? null;
  const belongsToThisCompany = contactOutResultBelongsToCompany(
    { name: contact.companyLead.name, website: contact.companyLead.website },
    { companyName: candidateCompany, companyDomainOrUrl: candidateDomain },
    Boolean(contact.linkedinUrl)
  );
  const nameMatchesContact = !result.fullName || samePersonName(result.fullName, contact.fullName);
  if (!belongsToThisCompany || !nameMatchesContact) {
    throw new Error(
      `We found a profile but it appears to belong to a different company${candidateCompany ? ` (“${candidateCompany}”)` : ""}, so we didn't save that email. Check that the LinkedIn URL is this person's profile at ${contact.companyLead.name}, search manually on ContactOut/Apollo, or paste the correct email below.`
    );
  }

  const duplicate = await prisma.contact.findFirst({
    where: { userId, email: result.email, id: { not: contact.id } }
  });
  if (duplicate) {
    throw new Error("That email is already saved on another contact.");
  }

  const existingSourceData =
    typeof contact.sourceData === "object" && contact.sourceData !== null && !Array.isArray(contact.sourceData)
      ? (contact.sourceData as Record<string, unknown>)
      : {};

  const foundEmails = [...new Set([
    result.email,
    ...(result.details?.workEmails ?? []),
    ...(result.details?.personalEmails ?? []),
    ...(result.details?.emails ?? [])
  ].filter((value): value is string => Boolean(value)))];

  return prisma.contact.update({
    where: { id: contact.id },
    data: {
      email: result.email,
      emails: [...new Set([...(contact.emails ?? []), ...foundEmails])],
      emailVerified: result.verified,
      emailSource: "contactout",
      position: result.position || contact.position,
      linkedinUrl: result.linkedinUrl || contact.linkedinUrl,
      phoneNumber: result.phoneNumber || contact.phoneNumber,
      confidence: Math.max(result.confidence, contact.confidence ?? 0),
      sourceProvider: "contactout",
      sourceData: { ...existingSourceData, contactOut: result } as unknown as Prisma.InputJsonValue,
      apiCreditsUsed: { increment: result.creditsUsed }
    }
  });
}

/**
 * Save an email the user found manually (e.g. on Apollo or the company site).
 */
export async function saveContactEmail(input: {
  userId: string;
  leadId: string;
  contactId: string;
  emails: string[];
  primary?: string;
}) {
  const contact = await prisma.contact.findFirst({
    where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId },
    select: { id: true, email: true, emails: true }
  });
  if (!contact) throw new Error("Contact not found for this company.");

  const incoming = [...new Set(input.emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
  const merged = [...new Set([
    ...(contact.emails ?? []),
    ...(contact.email ? [contact.email] : []),
    ...incoming
  ])];
  if (merged.length === 0) throw new Error("Enter at least one email address.");

  // When a user pastes a list, the first address is the one they expect to
  // send to. An explicit choice always wins; otherwise prefer the new list.
  const primary = (input.primary ?? incoming[0] ?? contact.email ?? merged[0]!).toLowerCase();
  if (!merged.includes(primary)) throw new Error("That email is not saved on this contact yet.");

  const duplicate = await prisma.contact.findFirst({
    where: {
      userId: input.userId,
      email: { in: [...new Set([...incoming, primary])] },
      id: { not: contact.id }
    },
    select: { email: true }
  });
  if (duplicate) {
    throw new Error(`That email is already saved on another contact${duplicate.email ? ` (${duplicate.email})` : ""}.`);
  }

  const primaryChanged = primary !== contact.email;
  const updated = await prisma.contact.update({
    where: { id: contact.id },
    data: {
      email: primary,
      emails: merged,
      ...(primaryChanged ? { emailVerified: false, emailSource: "manual" } : {})
    }
  });
  await bumpCacheVersion("contacts", input.userId);
  return updated;
}

/**
 * Save a phone number the user found manually (e.g. via the ContactOut /
 * Apollo web search fallback) onto the contact, mirroring saveContactEmail.
 */
export async function saveContactPhone(input: {
  userId: string;
  leadId: string;
  contactId: string;
  phone: string;
}) {
  const contact = await prisma.contact.findFirst({
    where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId },
    select: { id: true }
  });
  if (!contact) throw new Error("Contact not found for this company.");

  const phone = input.phone.trim();
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15 || !/^\+?[0-9\s().-]+$/.test(phone)) {
    throw new Error("Enter a valid phone number, including the country code if you have it.");
  }

  const updated = await prisma.contact.update({
    where: { id: contact.id },
    data: { phoneNumber: phone }
  });
  await bumpCacheVersion("contacts", input.userId);
  return updated;
}

const emptyLinks: ResumeLinks = { portfolio: "", github: "", linkedin: "", website: "", twitter: "", facebook: "", instagram: "", youtube: "", blog: "", medium: "", devto: "", dribbble: "", behance: "", codepen: "", stackoverflow: "", kaggle: "", leetcode: "" };

function normalizeLink(value: string | null | undefined) {
  if (!value) return "";
  let trimmed = value.trim().replace(/[),.;]+$/, "");
  if (!trimmed) return "";
  if (/^mailto:/i.test(trimmed)) return "";
  if (!/^https?:\/\//i.test(trimmed)) trimmed = `https://${trimmed.replace(/^\/+/, "")}`;
  try {
    const url = new URL(trimmed);
    if (!/^https?:$/.test(url.protocol)) return "";
    return url.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

export function extractResumeLinks(profile: ResumeProfile, chunks: unknown): ResumeLinks {
  const links: ResumeLinks = { ...emptyLinks, ...(profile.links ?? {}) };
  const rawText = [
    ...(Array.isArray(chunks) ? chunks.filter((chunk): chunk is string => typeof chunk === "string") : []),
    profile.summary,
    ...profile.achievements,
    ...profile.projects
  ].join("\n");
  // Deterministic extraction (visible URLs, markdown links, and the
  // contact block appended at upload time) fills anything the stored
  // profile is missing — manually edited profile values always win.
  const extracted = extractContactFromText(rawText);
  for (const key of Object.keys(links) as Array<keyof ResumeLinks>) {
    links[key] = normalizeLink(links[key]) || extracted.links[key];
  }
  return links;
}

export type ResumeContactDetails = {
  email: string;
  phone: string;
  currentRole: string;
  links: ResumeLinks;
};

/**
 * The candidate's full signature contact block, resolved deterministically:
 * stored profile fields first (the candidate can edit them), then values
 * extracted from the resume text itself (header email/phone, links).
 */
export function extractResumeContact(profile: ResumeProfile, chunks: unknown): ResumeContactDetails {
  const rawText = [
    ...(Array.isArray(chunks) ? chunks.filter((chunk): chunk is string => typeof chunk === "string") : []),
    profile.summary,
    ...profile.achievements,
    ...profile.projects
  ].join("\n");
  const extracted = extractContactFromText(rawText);
  return {
    email: profile.email?.trim() || extracted.email,
    phone: profile.phone?.trim() || extracted.phone,
    currentRole: profile.currentRole?.trim() || extracted.currentRole || profile.roles?.[0] || profile.headline || "",
    links: extractResumeLinks(profile, chunks)
  };
}

function firstNameOf(fullName: string) {
  return splitName(fullName).firstName || fullName;
}

const GENERIC_RECIPIENT_TOKENS = new Set([
  "contact", "contacts", "info", "information", "hello", "hi", "team", "teams",
  "careers", "career", "jobs", "job", "hiring", "hr", "human", "resources",
  "talent", "recruiting", "recruitment", "recruiter", "support", "help",
  "admin", "office", "sales", "inbox", "mail", "email", "general",
  "enquiries", "inquiries", "greeting", "greetings", "namaste", "dear",
  "sir", "madam", "people", "culture", "connect", "noreply", "no-reply",
  "webmaster", "postmaster"
]);

/**
 * The recipient's usable first name for greetings. Generic mailboxes
 * (contact@, careers@, hr@, info@…) and names derived from them have no
 * person to greet — callers must say "Hello," instead of "Hi Contact,".
 */
export function recipientFirstName(fullName: string | null | undefined): string | null {
  const raw = splitName(fullName ?? "").firstName.trim();
  const token = raw.split(/[^A-Za-z'-]/)[0] ?? "";
  if (token.length < 2) return null;
  if (GENERIC_RECIPIENT_TOKENS.has(token.toLowerCase())) return null;
  return token === token.toUpperCase()
    ? token.charAt(0).toUpperCase() + token.slice(1).toLowerCase()
    : token;
}

export function recipientGreeting(fullName: string | null | undefined): string {
  const firstName = recipientFirstName(fullName);
  return firstName ? `Hi ${firstName},` : "Hello,";
}

function countWords(value: string) {
  return value.trim() ? value.trim().split(/\s+/).length : 0;
}

/** Words in the message before the sign-off block (greeting, paragraphs, resume note). */
function contentWordCount(value: string) {
  const match = /^\s*(?:best|kind|warm)\s+regards\b/im.exec(value);
  const content = match ? value.slice(0, match.index) : value;
  return countWords(content);
}

// Quick Send drafts are short replies to a specific pasted post. Rotating the
// opening angle and ask style (together with the post's own nouns) keeps
// different posts from collapsing into the same template email.
const QUICK_OPENING_ANGLES = [
  "Name the exact role and the concrete problem it is hiring someone to solve, then prove you've solved a close version of it.",
  "Start with the single strongest overlap between the post's must-have and a named thing you built, then tie it to the role.",
  "Open with the specific product or system the post mentions and the result from your resume that maps directly onto it.",
  "Lead with one concrete number or system from your resume that answers the post's hardest requirement, then name the role.",
  "Begin with the plain reason you're writing about this exact role, immediately backed by one relevant thing you shipped."
];
const QUICK_ASK_STYLES = [
  "Would you be open to a short call this week?",
  "If this sounds relevant, I'd be glad to walk you through the most relevant work.",
  "Happy to share more detail or jump on a quick 15-minute call if useful.",
  "Could we grab 15 minutes to talk about the role?",
  "Open to a quick chat if my background fits what you need?"
];

/**
 * Clean up the structured hiring-post email before the paragraph formatter:
 * strip emojis / markdown decoration, normalize bullet markers to "- ", and
 * glue section headings to the bullets that follow them (one bullet per line,
 * no blank lines between bullets). Keeps the "clean structured format" plain
 * text and deterministic even if the model adds decoration.
 */
function prepareStructuredHiringBody(body: string): string {
  return body
    .replace(/\r\n/g, "\n")
    .replace(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[•*–—]\s+/gm, "- ")
    .replace(/(^\s*[A-Z][^\n:]{0,48}:\s*)\n{2,}(?=\s*-\s)/gm, "$1\n")
    .replace(/(^\s*-\s+[^\n]*)\n{2,}(?=\s*-\s)/gm, "$1\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

const STACK_ALIAS_RULES: Array<{ item: RegExp; post: RegExp }> = [
  { item: /^(js|javascript)$/, post: /\b(?:javascript|js)\b/ },
  { item: /^(ts|typescript)$/, post: /\b(?:typescript|ts)\b/ },
  { item: /^node(?:\.?js)?$/, post: /\bnode(?:\.?js)?\b/ },
  { item: /^react(?:\.?js)?$/, post: /\breact(?:\.?js)?\b/ },
  { item: /^next\.?js$/, post: /\bnext\.?js\b/ },
  { item: /^express(?:\.?js)?$/, post: /\bexpress(?:\.?js)?\b/ },
  { item: /^rest(?:ful)?(?:\s+apis?)?$/, post: /\brest(?:ful)?\b/ },
  { item: /^(postgres(?:ql)?|psql)$/, post: /\b(?:postgres(?:ql)?|psql|sql)\b/ },
  { item: /^(mysql|sqlite)$/, post: /\b(?:mysql|sqlite|sql)\b/ },
  { item: /^(mongodb|mongo|dynamodb)$/, post: /\b(?:mongodb|mongo|dynamodb|nosql)\b/ },
  { item: /^sql$/, post: /\bsql\b/ },
  { item: /^nosql$/, post: /\bnosql\b/ },
  { item: /^(aws|amazon web services)$/, post: /\b(?:aws|amazon web services)\b/ },
  { item: /^(gcp|google cloud(?: platform)?)$/, post: /\b(?:gcp|google cloud)\b/ },
  { item: /^docker$/, post: /\bdocker\b/ },
  { item: /^(kubernetes|k8s)$/, post: /\b(?:kubernetes|k8s)\b/ },
  { item: /^redis$/, post: /\bredis\b/ },
  { item: /^prisma$/, post: /\bprisma\b/ },
  { item: /^graphql$/, post: /\bgraphql\b/ },
  { item: /^tailwind(?:\s*css)?$/, post: /\btailwind\b/ },
  { item: /^kafka$/, post: /\bkafka\b/ },
  { item: /^rabbitmq$/, post: /\brabbitmq\b/ },
  { item: /^python$/, post: /\bpython\b/ },
  { item: /^java$/, post: /\bjava\b/ },
  { item: /^(c\+\+|cpp)$/, post: /\bc\+\+|\bcpp\b/ },
  { item: /^(golang|go)$/, post: /\b(?:golang|go)\b/ }
];

function stackItemAppearsInPost(item: string, postLower: string): boolean {
  const key = item.toLowerCase().replace(/\s+/g, " ").trim();
  if (!key) return false;
  const rule = STACK_ALIAS_RULES.find((candidate) => candidate.item.test(key));
  if (rule) return rule.post.test(postLower);
  const base = key.replace(/\.js$/, "");
  if (base.length < 2) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(base)}(?:[^a-z0-9]|$)`).test(postLower);
}

/**
 * Deterministic grounding for the hiring-post `Relevant stack:` line: keep
 * only technologies that actually appear in the pasted post AND were emitted
 * because the resume supports them. If fewer than 3 overlap, drop the line
 * entirely rather than pad it.
 */
function filterRelevantStackLine(body: string, postText: string): string {
  const postLower = postText.trim().toLowerCase();
  if (!postLower) return body;
  const filtered = body.replace(
    /^(\s*)(?:relevant|matching|preferred)?\s*(?:tech\s*)?stack\s*[:—-]\s*(.+)$/gim,
    (_line, indent: string, list: string) => {
      const items = list.split(/[,;|]+/).map((item) => item.trim()).filter(Boolean);
      const kept = items.filter((item) => stackItemAppearsInPost(item, postLower));
      if (kept.length < 3) return "";
      return `${indent}Relevant stack: ${kept.join(", ")}`;
    }
  );
  return filtered.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Quick Send never appends a generic remote-work sentence unless the post
 * itself raises remote work. Strip any that a model reintroduces.
 */
function stripUnsolicitedRemoteNote(body: string) {
  return body
    .split("\n")
    .map((line) => line
      .replace(/[^.!?\n]*\b(?:work(?:ing)?\s+remotely|remote\s+collaboration|remote\s+work|remote\s+role|remote\s+position|remote\s+setup)\b[^.!?\n]*[.!?]/gi, " ")
      .replace(/\s{2,}/g, " ")
      .trim())
    .filter((line, index, lines) => line !== "" || (index > 0 && lines[index - 1] !== ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

const GENERIC_ROLE_ANCHOR_WORDS = new Set([
  "founding", "senior", "junior", "staff", "lead", "principal", "engineer", "engineers",
  "developer", "manager", "intern", "product", "full", "stack", "frontend", "front-end",
  "backend", "back-end", "software", "technical", "the", "and", "for", "of", "at", "in",
  "with", "react", "typescript", "javascript", "node", "nodejs", "python", "java",
  "postgres", "postgresql", "aws", "docker", "remote", "hybrid", "role"
]);

/**
 * True when the opening paragraph names the company or the exact role from
 * the post. A resume-summary opening that could be sent to any company fails
 * and gets a dedicated tailoring pass.
 */
function quickOpeningHasPostAnchor(body: string, companyName: string, roleTitle: string) {
  const beforeSig = body.split(/^\s*(?:best|kind|warm)\s+regards\b/im)[0] ?? body;
  const paragraphs = beforeSig.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  const opening = paragraphs.find((paragraph) => !/^(hi|hello|dear)\b/i.test(paragraph)) ?? "";
  const hay = opening.toLowerCase();
  if (!hay) return false;
  const companyNorm = companyName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (companyNorm) {
    if (hay.includes(companyNorm)) return true;
    const companyTokens = companyNorm.split(" ").filter((token) =>
      token.length >= 4 && !["health", "tech", "labs", "group", "company", "limited", "solutions", "systems", "digital", "global"].includes(token)
    );
    if (companyTokens.some((token) => hay.includes(token))) return true;
  }
  const roleNorm = roleTitle.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (roleNorm) {
    if (roleNorm.split(" ").length <= 4 && hay.includes(roleNorm)) return true;
    const roleTokens = roleNorm.split(" ").filter((token) => token.length >= 4 && !GENERIC_ROLE_ANCHOR_WORDS.has(token));
    if (roleTokens.some((token) => hay.includes(token))) return true;
  }
  return false;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type EmployerCity = { city: string; country: string | null };

/**
 * Cities that describe an EMPLOYER's location in the resume, e.g.
 * "Taurgo Limited Remote – Cardiff, UK". The candidate works remotely for
 * that employer — the city is never where the candidate lives. Resume
 * profile extraction often copies such a city into profile.location,
 * which then leaks into emails as "based in Cardiff". These helpers let
 * prompts state the rule explicitly and scrub any slip deterministically.
 */
export function employerLocationCities(resumeExcerpt: string, profileLocation?: string | null): EmployerCity[] {
  const found: EmployerCity[] = [];
  const seen = new Set<string>();
  const push = (cityRaw: string, countryRaw?: string) => {
    const city = cityRaw.trim();
    const country = countryRaw?.trim() || null;
    const key = city.toLowerCase();
    if (!city || seen.has(key)) return;
    seen.add(key);
    found.push({ city, country });
  };
  for (const match of resumeExcerpt.matchAll(/Remote\s*[–—-]\s*([A-Z][A-Za-z ]*?),\s*([A-Z][A-Za-z ]*)/g)) {
    push(match[1]!, match[2]!);
  }
  for (const match of resumeExcerpt.matchAll(/Remote\s*[–—-]\s*([A-Z][A-Za-z ]*)/g)) {
    push(match[1]!);
  }
  if (found.length === 0 && profileLocation && /remote/i.test(resumeExcerpt)) {
    push(profileLocation.split(",")[0]!);
  }
  return found;
}

export function fixCandidateEmployerCity(text: string, cities: EmployerCity[]): string {
  let out = text;
  for (const { city, country } of cities) {
    const c = escapeRegExp(city);
    const countryBased = country ? `${country}-based` : "remote";
    out = out
      // "I'm based in Cardiff (and work remotely)" -> "I work remotely"
      .replace(new RegExp(`\\bI(?:'m| am)(?:\\s+currently)?\\s+(?:based|living|located|residing)\\s+in\\s+${c}(?:\\s*,?\\s*(?:and|while|but)\\s+(?:I\\s+)?work\\w*\\s+remotely)?`, "gi"), "I work remotely")
      // "remote talent/engineer from Cardiff" -> "remote talent/engineer"
      .replace(new RegExp(`\\b(remote\\s+(?:talent|engineer|engineers|collaboration|developer|developers))\\s+from\\s+${c}\\b`, "gi"), "$1")
      // "...contribute remotely from Cardiff" -> "...contribute remotely"
      .replace(new RegExp(`\\bremotely\\s+from\\s+${c}\\b`, "gi"), "remotely")
      // "a PropTech startup in Cardiff" (the employer) -> drop the city
      .replace(new RegExp(`\\b(startup|company|employer|organisation|organization)\\s+(?:based\\s+)?in\\s+${c}\\b`, "gi"), "$1")
      // "Cardiff-based startup" -> "UK-based startup"
      .replace(new RegExp(`\\b${c}-based\\b`, "gi"), countryBased)
      // fragment "..., based in Cardiff and working remotely" -> "..., working remotely"
      .replace(new RegExp(`\\b(?:based|living|located|residing)\\s+in\\s+${c}(?=\\s+(?:and|while|but)\\b)`, "gi"), "working remotely")
      // last resort for remaining candidate-location claims
      .replace(new RegExp(`\\b(?:based|living|located|residing)\\s+in\\s+${c}\\b`, "gi"), "working remotely");
  }
  return out;
}

/**
 * Deterministic link-line guarantee for email bodies: removes empty
 * `Portfolio:`-style label lines and duplicate link lines, rewrites a
 * label line whose URL went missing, and inserts any expected link that
 * is absent entirely (just before the sign-off closing). Models must
 * never be trusted alone with URLs.
 */
function ensureLinkLines(body: string, links: Array<{ label: string; url: string }>): string {
  const seenUrls = new Set<string>();
  const lines = body.split("\n").filter((line) => {
    if (/^\s*(portfolio|github|linkedin|website|blog|twitter|x|facebook|instagram|youtube|medium|dev\.to|dribbble|behance|codepen|stack overflow|stackoverflow|kaggle|leetcode)\s*:\s*$/i.test(line)) return false;
    const labeled = /^\s*(portfolio|github|linkedin|website|blog|twitter|x|facebook|instagram|youtube|medium|dev\.to|dribbble|behance|codepen|stack overflow|stackoverflow|kaggle|leetcode)\s*:\s*(https?:\/\/\S+)/i.exec(line);
    if (labeled) {
      if (seenUrls.has(labeled[2])) return false;
      seenUrls.add(labeled[2]);
    }
    return true;
  });
  let text = lines.join("\n");
  const missing: string[] = [];
  for (const link of links) {
    if (text.includes(link.url)) continue;
    const labelPattern = new RegExp(`^\\s*${escapeRegExp(link.label)}\\s*:.*$`, "mi");
    if (labelPattern.test(text)) {
      text = text.replace(labelPattern, `${link.label}: ${link.url}`);
    } else {
      missing.push(`${link.label}: ${link.url}`);
    }
  }
  if (missing.length > 0) {
    const arr = text.split("\n");
    const closingIndex = arr.findIndex((line) =>
      /^\s*(best regards|kind regards|warm regards|regards|sincerely|best|cheers)\s*[,!]?\s*$/i.test(line.trim())
    );
    arr.splice(closingIndex >= 0 ? closingIndex : arr.length, 0, ...missing);
    text = arr.join("\n");
  }
  return text;
}

const CONTACT_LINE_PATTERN = /^\s*(email|phone|github|linkedin|portfolio|website|blog|twitter|x|facebook|instagram|youtube|medium|dev\.to|dribbble|behance|codepen|stack overflow|stackoverflow|kaggle|leetcode)\s*:/i;
// Matches a closing phrase whether it stands alone ("Best regards,") or is
// glued to the name/role on the same line ("Best regards, Mimoh Shukla
// Founding Full Stack Engineer") — the inline form used to survive the
// rebuild and duplicate the sign-off.
const SIGNATURE_CLOSING_PATTERN = /^\s*((?:best|kind|warm)\s+regards|regards|sincerely|cheers)\b\s*[,!]?\s*(.*)$/i;

function signatureContactLines(contact: {
  email: string;
  phone: string;
  links: Array<{ label: string; url: string }>;
}): string[] {
  const lines: string[] = [];
  if (contact.email) lines.push(`Email: ${contact.email}`);
  if (contact.phone) lines.push(`Phone: ${contact.phone}`);
  for (const link of contact.links) lines.push(`${link.label}: ${link.url}`);
  return lines;
}

/**
 * Rebuilds the sign-off block deterministically:
 *   Best regards,
 *   <Full name>
 *   <Current role>
 *   Email: …
 *   Phone: …
 *   GitHub: … / LinkedIn: … / Portfolio: …
 * Any contact/link lines elsewhere in the body are removed first so each
 * value appears exactly once, in the signature — nowhere else.
 */
function normalizeSignatureBlock(
  body: string,
  name: string,
  currentRole: string,
  contact: { email: string; phone: string; links: Array<{ label: string; url: string }> }
): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let closingIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (SIGNATURE_CLOSING_PATTERN.test((lines[i] ?? "").trim())) { closingIndex = i; break; }
  }
  const contactLines = signatureContactLines(contact);
  if (closingIndex === -1) {
    const content = lines.filter((line) => !CONTACT_LINE_PATTERN.test(line.trim())).join("\n").trim();
    const sig = ["Best regards,", name, currentRole, ...contactLines].filter(Boolean);
    return content ? `${content}\n\n${sig.join("\n")}` : sig.join("\n");
  }
  const content = lines.slice(0, closingIndex).filter((line) => !CONTACT_LINE_PATTERN.test(line.trim())).join("\n").trimEnd();
  // Preserve any non-contact extra lines from the old signature (after name/role).
  const oldSig = lines.slice(closingIndex + 1).map((l) => l.trim()).filter(Boolean);
  const extras: string[] = [];
  let seenName = false;
  let seenRole = false;
  for (const line of oldSig) {
    if (CONTACT_LINE_PATTERN.test(line)) continue;
    if (!seenName) { seenName = true; continue; }
    if (!seenRole) { seenRole = true; continue; }
    extras.push(line);
  }
  const sig = [normalizedClosingLine(lines[closingIndex]!.trim()), name, currentRole, ...contactLines, ...extras].filter(Boolean);
  return content ? `${content}\n\n${sig.join("\n")}` : sig.join("\n");
}

/** "Best regards, Mimoh Shukla" → "Best regards," (name/role are rebuilt). */
function normalizedClosingLine(line: string) {
  const match = SIGNATURE_CLOSING_PATTERN.exec(line);
  if (!match) return "Best regards,";
  const phrase = match[1]!.replace(/\s+/g, " ").toLowerCase().replace(/^./, (character) => character.toUpperCase());
  return `${phrase},`;
}

/**
 * Polish safety net: if polishing dropped the original Email/Phone
 * signature lines, restore them (in place, after name/role) from the
 * original body. Link lines are handled by ensureLinkLines separately.
 */
function restoreMissingSignatureLines(body: string, originalBody: string): string {
  const wanted = new Map<string, string>();
  for (const raw of originalBody.split("\n")) {
    const line = raw.trim();
    const match = /^(email|phone)\s*:\s*(.+)$/i.exec(line);
    if (match && !wanted.has(match[1]!.toLowerCase())) {
      const label = match[1]!.toLowerCase() === "email" ? "Email" : "Phone";
      wanted.set(match[1]!.toLowerCase(), `${label}: ${match[2]!.trim()}`);
    }
  }
  if (wanted.size === 0) return body;
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let closingIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (SIGNATURE_CLOSING_PATTERN.test((lines[i] ?? "").trim())) { closingIndex = i; break; }
  }
  if (closingIndex === -1) return body;
  const segmentLabels = new Set<string>();
  for (const line of lines.slice(closingIndex + 1)) {
    const m = CONTACT_LINE_PATTERN.exec(line.trim());
    if (m) segmentLabels.add(m[1]!.toLowerCase());
  }
  const missing = ["email", "phone"].filter((label) => wanted.has(label) && !segmentLabels.has(label)).map((label) => wanted.get(label)!);
  if (missing.length === 0) return body;
  let insertAt = closingIndex + 1;
  let nonBlankSeen = 0;
  while (insertAt < lines.length) {
    if ((lines[insertAt] ?? "").trim() === "") { insertAt += 1; continue; }
    if (CONTACT_LINE_PATTERN.test((lines[insertAt] ?? "").trim())) break;
    nonBlankSeen += 1;
    insertAt += 1;
    if (nonBlankSeen >= 2) break;
  }
  lines.splice(insertAt, 0, ...missing);
  return lines.join("\n");
}

const linkLabelCanonical: Record<string, string> = {
  portfolio: "Portfolio",
  github: "GitHub",
  linkedin: "LinkedIn",
  website: "Website",
  blog: "Blog",
  twitter: "Twitter",
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  medium: "Medium",
  "dev.to": "Dev.to",
  dribbble: "Dribbble",
  behance: "Behance",
  codepen: "CodePen",
  "stack overflow": "Stack Overflow",
  stackoverflow: "Stack Overflow",
  kaggle: "Kaggle",
  leetcode: "LeetCode",
};

function linksFromBody(body: string): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  for (const line of body.split("\n")) {
    const match = /^\s*(portfolio|github|linkedin|website|blog|twitter|x|facebook|instagram|youtube|medium|dev\.to|dribbble|behance|codepen|stack overflow|stackoverflow|kaggle|leetcode)\s*:\s*(https?:\/\/\S+)/i.exec(line.trim());
    if (!match) continue;
    const label = linkLabelCanonical[match[1]!.toLowerCase()] ?? match[1]!;
    if (!out.some((link) => link.url === match[2])) out.push({ label, url: match[2]! });
  }
  return out;
}

/**
 * Guarantees the resume sentence (and, for fresh drafts, the thanks line)
 * that the format requires, without ever inventing one in polish mode:
 * draft mode inserts the standard sentence when absent; polish mode only
 * restores the exact attached-resume sentence from the user's original
 * when polishing dropped it.
 */
function ensureResumeAndThanks(
  body: string,
  options: { firstName: string; mode: "draft" | "polish"; originalBody?: string }
): string {
  const hasAttached = /attach/i.test(body);
  const hasThanks = /thanks for your time/i.test(body);
  if (hasAttached && (options.mode === "polish" || hasThanks)) return body;

  let attachedSentence: string | null = null;
  if (!hasAttached) {
    if (options.mode === "draft") {
      attachedSentence = "I've attached my resume in case it's useful.";
    } else if (options.originalBody) {
      const sourceLine = options.originalBody
        .split("\n")
        .map((line) => line.trim())
        .find((line) => /attach/i.test(line) && /resume|cv/i.test(line));
      attachedSentence = sourceLine ?? null;
    }
  }
  const thanksSentence = !hasThanks
    ? options.mode === "draft"
      ? (options.firstName ? `Thanks for your time, ${options.firstName}.` : "Thanks for your time.")
      : options.originalBody
        ? (options.originalBody
            .split("\n")
            .map((line) => line.trim())
            .find((line) => /thanks for your time/i.test(line)) ?? null)
        : null
    : null;
  if (!attachedSentence && !thanksSentence) return body;

  const arr = body.split("\n");
  const closingIndex = arr.findIndex((line) =>
    /^\s*(best regards|kind regards|warm regards|regards|sincerely|best|cheers)\s*[,!]?\s*$/i.test(line.trim())
  );
  const insertAt = closingIndex >= 0 ? closingIndex : arr.length;
  const insert: string[] = [];
  if (attachedSentence) insert.push(attachedSentence);
  if (thanksSentence) {
    if (insert.length > 0) insert.push("");
    insert.push(thanksSentence);
  }
  insert.push("");
  if (insertAt > 0 && arr[insertAt - 1]!.trim() !== "") insert.unshift("");
  arr.splice(insertAt, 0, ...insert);
  return arr.join("\n");
}

const RAW_PARAGRAPH_ANCHORS = [
  "I am currently", "I'm currently", "I currently work", "I work as",
  "As a founding", "As a senior engineer", "As an experienced engineer",
  "Owning the", "Owning features", "Owning the product",
  "I am particularly drawn", "I am particularly interested", "I am particularly excited",
  "I work remotely and would be happy",
  "I would welcome a", "I would welcome the", "I would welcome an",
  "I've attached my resume", "I have attached my resume", "My resume is attached",
  "Please find my resume attached", "Please find attached my resume", "Please see my resume attached"
];

/**
 * Deterministic "raw hand-written" layout for the main email body. Models
 * sometimes return one collapsed wall of text (bullets inline, no paragraph
 * breaks); this restores the format the user writes by hand — greeting on
 * its own line, blank line between paragraphs, "My experience includes:"
 * followed by one bullet per line, resume/thanks lines as their own
 * paragraphs, then the rebuilt signature block. Idempotent on bodies that
 * are already well formatted.
 */
export function formatRawEmailBody(body: string, options: { greeting: string; thanksLine: string }): string {
  const source = body.replace(/\r\n/g, "\n").trim();
  if (!source) return source;

  // Detach the signature so only the message content is reflowed.
  const sourceLines = source.split("\n");
  let closingIndex = -1;
  for (let i = sourceLines.length - 1; i >= 0; i--) {
    if (SIGNATURE_CLOSING_PATTERN.test((sourceLines[i] ?? "").trim())) { closingIndex = i; break; }
  }
  let content = source;
  let signature = "";
  if (closingIndex > 0) {
    content = sourceLines.slice(0, closingIndex).join("\n");
    signature = sourceLines.slice(closingIndex).map((line) => line.trim()).filter(Boolean).join("\n");
  }

  // Strip whatever greeting the model used (possibly glued to sentence 1).
  const contentLines = content.split("\n");
  const firstLineIndex = contentLines.findIndex((line) => line.trim() !== "");
  if (firstLineIndex >= 0 && /^\s*(hi|hello|dear|namaste|good\s+(morning|afternoon|evening))\b/i.test(contentLines[firstLineIndex]!)) {
    const line = contentLines[firstLineIndex]!;
    const commaIndex = line.indexOf(",");
    const rest = commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : "";
    contentLines.splice(firstLineIndex, 1, ...(rest ? [rest] : []));
    content = contentLines.join("\n");
  }

  let text = content;
  // Canonical thanks line (also fixes "Thanks for your time, Contact.").
  text = text.replace(/Thanks for your time,[^\n.]*\.?/gi, options.thanksLine);
  text = text.replace(/Thanks for your time(?!\s*,)\s*\.?/gi, options.thanksLine);
  // Normalise bullet markers, then put every inline bullet on its own line.
  text = text.replace(/(^|[\s:])•\s*/g, "$1- ");
  text = text.replace(/\s+(?=- [A-Z("])/g, "\n");
  // The experience intro always stands alone, right before its bullets.
  // Consume surrounding whitespace INCLUDING newlines, or a blank line
  // ends up stranded between the intro and the first bullet.
  text = text.replace(/\s*(My experience includes:)\s*/gi, "\n\n$1\n");
  // Restore paragraph breaks before the spec's anchor sentences when the
  // model glued them onto the previous paragraph.
  for (const anchor of RAW_PARAGRAPH_ANCHORS) {
    text = text.replace(
      new RegExp(`([.!?])\\s+(?=${escapeRegExp(anchor)})`, "gi"),
      "$1\n\n"
    );
  }
  text = text.replace(new RegExp(`([.!?])\\s+(?=(${escapeRegExp(options.thanksLine.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&"))}))`, "gi"), "$1\n\n");

  // Rebuild paragraphs: wrapped lines rejoin with a space, bullet lines
  // stay one-per-line, and a trailing intro line stays glued to its bullets.
  const blocks: string[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const lines = paragraph.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const firstBullet = lines.findIndex((line) => line.startsWith("- "));
    if (firstBullet === -1) {
      blocks.push(lines.join(" "));
      continue;
    }
    const pre = lines.slice(0, firstBullet).join(" ");
    const bullets = lines.slice(firstBullet).filter((line) => line.startsWith("- "));
    const post = lines.slice(firstBullet).filter((line) => !line.startsWith("- ")).join(" ");
    if (pre && /:$/.test(pre) && bullets.length > 0) {
      // "My experience includes:" / "Why I fit:" stays glued directly above
      // its bullets.
      blocks.push(`${pre}\n${bullets.join("\n")}`);
    } else {
      if (pre) blocks.push(pre);
      if (bullets.length > 0) blocks.push(bullets.join("\n"));
    }
    if (post) blocks.push(post);
  }

  // If a section heading ended up as its own paragraph (blank line before its
  // bullets), glue it directly above the following bullet block.
  const mergedBlocks: string[] = [];
  for (const block of blocks) {
    const previous = mergedBlocks[mergedBlocks.length - 1];
    if (
      previous
      && !previous.includes("\n")
      && /:$/.test(previous)
      && /^- /.test(block)
    ) {
      mergedBlocks[mergedBlocks.length - 1] = `${previous}\n${block}`;
    } else {
      mergedBlocks.push(block);
    }
  }

  const formatted = [options.greeting, ...mergedBlocks].filter(Boolean).join("\n\n").trim();
  const ordered = orderClosingNotes(formatted, options.thanksLine);
  return signature ? `${ordered}\n\n${signature}` : ordered;
}

/**
 * The resume note always sits directly above the thanks line, and the thanks
 * line directly above the sign-off. Models occasionally flip that order
 * ("Thanks for your time… I've attached my resume"), which reads like a
 * mail-merge mistake, so restore the human order deterministically.
 */
function orderClosingNotes(body: string, thanksLine: string): string {
  const parts = body.split(/\n{2,}/);
  let attachNote = "";
  let hasThanks = false;
  const kept: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed === thanksLine || /^thanks for your time\b/i.test(trimmed)) {
      hasThanks = true;
      continue;
    }
    if (/attach/i.test(trimmed) && /resume|cv\b/i.test(trimmed) && trimmed.length < 260) {
      const withoutThanks = trimmed.replace(new RegExp(escapeRegExp(thanksLine), "gi"), "").trim();
      if (withoutThanks !== trimmed) hasThanks = true;
      if (withoutThanks) attachNote = withoutThanks;
      continue;
    }
    if (trimmed.includes(thanksLine)) {
      const withoutThanks = trimmed.replace(new RegExp(escapeRegExp(thanksLine), "gi"), "").trim();
      hasThanks = true;
      if (withoutThanks) kept.push(withoutThanks);
      continue;
    }
    kept.push(trimmed);
  }
  if (!attachNote && !hasThanks) return body;
  return [...kept, attachNote, hasThanks ? thanksLine : ""].filter(Boolean).join("\n\n");
}

function employerCityRule(cities: EmployerCity[]): string {
  if (cities.length === 0) return "";
  const names = cities.map(({ city, country }) => (country ? `${city}, ${country}` : city)).join("; ");
  return `LOCATION RULE (critical): The candidate works REMOTELY. ${names} is the EMPLOYER's location from the resume (e.g. "Remote – ${names}"), NOT where the candidate lives. Never write that the candidate is based in, lives in, located in, or from any of those cities, and never copy profile.location as the candidate's home if it names one of them. If location must be mentioned, write only that the candidate works remotely (the employer may be described as UK-based etc. where supported).`;
}

/**
 * Subject rules: the subject must sell fit with THIS company, in this
 * company's own industry vocabulary — never the candidate's current
 * industry or a generic title line.
 */
const SUBJECT_RULES = [
  "SUBJECT (critical): 3-8 words, calm and human, written for THIS company and this person — never a generic title line.",
  "Build it from the TARGET company's world: its product, industry or a concrete challenge (from the evidence) plus the role the candidate is pursuing (from their resume headline/intent, or the exact open-role title when the evidence names one). A first name can work when it reads like a real note.",
  "Sound like a person, not a marketer: specific, lower-key, no hype, no clickbait, no exclamation marks, no emoji.",
  "NEVER lead with the candidate's current industry: do not write 'PropTech…' (or any current-employer industry) unless the target company is itself in that industry. The candidate's past domain is credibility in the BODY, not the subject.",
  "Good patterns: 'React + Postgres for {Company}'s onboarding', '{Role} for {Company}'s {specific challenge}', '{FirstName} — a note on the {team} role', 'The {product} migration — full-stack help'.",
  "Bad patterns (reject and rewrite): '{Candidate Title} interested in {Company}', 'Opportunity at …', 'Introduction', 'Collaboration', 'Excited about …', any subject that is only the candidate's title/stack ('Full Stack Engineer (React/Node)'), clickbait, or over 8 words.",
].join(" ");

function subjectNeedsRewrite(
  subject: string,
  target: { name: string; industry: string | null; description: string | null }
): boolean {
  const s = subject.trim();
  if (!s) return true;
  if (countWords(s) > 8) return true;
  if (/\b(interested in|connecting with|reaching out about|application for|opportunity|introduction|collaboration|excited|quick question)\b/i.test(s)) return true;
  // Reject a subject that is only the candidate's title or stack ("Full Stack
  // Engineer (React/Node)"), but allow a concrete stack hook that names the
  // company's own product or challenge ("React + Postgres for Acme's onboarding").
  const bareTitle = s.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
  if (/^(full[- ]?stack( engineer| developer)?|front[- ]?end( engineer| developer)?|back[- ]?end( engineer| developer)?|react( developer| engineer)?|node(\.js)?( developer| engineer)?|typescript( developer| engineer)?|software engineer)$/i.test(bareTitle)) return true;
  const targetText = `${target.name} ${target.industry ?? ""} ${target.description ?? ""}`.toLowerCase();
  // Candidate's CURRENT industry (PropTech/property) in the subject while
  // the target company is not in property at all = wrong-industry subject.
  if (/\bproptech\b|\bproperty\b/i.test(s) && !/proptech|property|real estate|housing|estate agent|conveyancing/i.test(targetText)) {
    return true;
  }
  return false;
}

export function normalizeFollowUpSubject(value: string | null | undefined, originalSubject: string) {
  const subject = (value ?? "").replace(/\s+/g, " ").trim();
  const fallback = originalSubject.trim() ? `Re: ${originalSubject.trim()}` : "Re: my note";
  if (!subject) return fallback;
  if (/^re:\s*\S/i.test(subject)) return subject;
  // Generic "following up" subjects read like a template; a reply thread
  // reads like a real conversation and lands in the same thread.
  if (/\b(follow(ing)?\s*up|checking\s*in|bumping|circling\s*back|touch(ing)?\s*base|quick\s*reminder)\b/i.test(subject)) {
    return fallback;
  }
  if (countWords(subject) > 8) return fallback;
  return subject;
}

/**
 * Extra targeted pass used only when the deterministic subject check
 * fails: rewrites ONLY the subject (body kept verbatim) using the target
 * company's industry/product vocabulary and the candidate's role.
 */
async function ensureSubjectQuality(
  model: StructuredDraftModel,
  draft: EmailDraftLike,
  context: { target: { name: string; industry: string | null; description: string | null }; personLine: string; candidateLine: string }
): Promise<EmailDraftLike> {
  if (!subjectNeedsRewrite(draft.subject, context.target)) return draft;
  try {
    const revised = await model.invoke([
      "You rewrite ONLY the email subject. Keep the body, cover letter and follow-up byte-for-byte identical; return them unchanged and return one improved subject.",
      SUBJECT_RULES,
      `Target company: ${context.target.name} (industry: ${context.target.industry ?? "unknown"}). Company context: ${(context.target.description ?? "").slice(0, 600)}`,
      context.personLine,
      context.candidateLine,
      `Current (weak) subject: ${draft.subject}`,
      `Email body (for context — reproduce unchanged):\n${draft.body.slice(0, 2500)}`,
      "Return JSON with subject, body, coverLetter, followUpSubject and followUpBody. Only `subject` may change.",
    ].join("\n\n"));
    const better = revised?.subject?.trim();
    if (better && !subjectNeedsRewrite(better, context.target)) {
      return { ...draft, subject: better };
    }
    if (better && countWords(better) <= 8) {
      return { ...draft, subject: better };
    }
  } catch {
    // Keep the reviewed draft's subject rather than failing the request.
  }
  return draft;
}

type EmailDraftLike = {
  subject: string;
  body: string;
  coverLetter: string;
  followUpSubject: string;
  followUpBody: string;
};

type StructuredDraftModel = {
  invoke: (input: string) => Promise<Partial<EmailDraftLike>>;
};

// Writing timeout/retry guard: the best free Gemini model can be temporarily
// overloaded on Google's free tier. Fail over quickly to the next free Gemini
// model and remember the fallback briefly instead of retrying a dead endpoint
// on every call.
const EMAIL_MODEL_TIMEOUT_MS = 20_000;
const EMAIL_MODEL_MAX_RETRIES = 0;
const PRIMARY_MODEL_COOLDOWN_MS = 5 * 60_000;
let primaryEmailModelCooldownUntil = 0;

function getEmailWritingModelIds(requestedModelId?: string | null): string[] {
  const gemini = getBestFreeGeminiModelIds();
  // OpenAI (when a key is configured) is the last-resort fallback after every
  // free Gemini model, so email writing keeps working when all Gemini
  // free-tier daily quotas are exhausted.
  const openAiFallbacks = getConfiguredModels()
    .map((model) => model.id)
    .filter((id) => id.startsWith("openai/"));
  if (gemini.length > 0) {
    const ordered = Date.now() < primaryEmailModelCooldownUntil && gemini.length > 1
      ? gemini.slice(1)
      : gemini;
    return [...ordered, ...openAiFallbacks];
  }
  if (requestedModelId && isModelConfigured(requestedModelId)) return [requestedModelId];
  const configured = getConfiguredModels();
  if (configured.length === 0) {
    throw new Error("No AI model is configured. Add OPENAI_API_KEY or GEMINI_API_KEY to server/.env.");
  }
  return [configured[0]!.id];
}

function createFollowUpDraftModel(requestedModelId: string) {
  const modelIds = getEmailWritingModelIds(requestedModelId);
  const primaryId = getBestFreeGeminiModelIds()[0] ?? null;
  const entries = modelIds.map((modelId) => ({
    modelId,
    runnable: getWritingChatModel(modelId, {
      maxRetries: EMAIL_MODEL_MAX_RETRIES,
      timeout: EMAIL_MODEL_TIMEOUT_MS
    }).withStructuredOutput(followUpDraftSchema) as unknown as {
      invoke: (input: string) => Promise<{ subject?: string; body?: string }>;
    }
  }));
  let activeIndex = 0;
  return {
    async invoke(input: string): Promise<{ subject?: string; body?: string }> {
      let lastError: unknown;
      const order = [...entries.slice(activeIndex), ...entries.slice(0, activeIndex)];
      for (const entry of order) {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const call = entry.runnable.invoke(input);
          call.catch(() => undefined);
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${entry.modelId} timed out after ${EMAIL_MODEL_TIMEOUT_MS}ms.`)),
              EMAIL_MODEL_TIMEOUT_MS
            );
          });
          let result: { subject?: string; body?: string };
          try {
            result = await Promise.race([call, timeout]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          activeIndex = entries.indexOf(entry);
          return result;
        } catch (error) {
          lastError = error;
          if (primaryId && entry.modelId === primaryId) {
            primaryEmailModelCooldownUntil = Date.now() + PRIMARY_MODEL_COOLDOWN_MS;
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error("Could not write a follow-up right now.");
    }
  };
}

function createReplyDraftModel(requestedModelId: string) {
  const modelIds = getEmailWritingModelIds(requestedModelId);
  const primaryId = getBestFreeGeminiModelIds()[0] ?? null;
  const entries = modelIds.map((modelId) => ({
    modelId,
    runnable: getWritingChatModel(modelId, {
      maxRetries: EMAIL_MODEL_MAX_RETRIES,
      timeout: EMAIL_MODEL_TIMEOUT_MS
    }).withStructuredOutput(replyDraftSchema) as unknown as {
      invoke: (input: string) => Promise<{ body?: string }>;
    }
  }));
  let activeIndex = 0;
  return {
    async invoke(input: string): Promise<{ body?: string }> {
      let lastError: unknown;
      const order = [...entries.slice(activeIndex), ...entries.slice(0, activeIndex)];
      for (const entry of order) {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const call = entry.runnable.invoke(input);
          call.catch(() => undefined);
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${entry.modelId} timed out after ${EMAIL_MODEL_TIMEOUT_MS}ms.`)),
              EMAIL_MODEL_TIMEOUT_MS
            );
          });
          let result: { body?: string };
          try {
            result = await Promise.race([call, timeout]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          activeIndex = entries.indexOf(entry);
          return result;
        } catch (error) {
          lastError = error;
          if (primaryId && entry.modelId === primaryId) {
            primaryEmailModelCooldownUntil = Date.now() + PRIMARY_MODEL_COOLDOWN_MS;
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error("Could not write a reply right now.");
    }
  };
}

function createEmailDraftModel(requestedModelId: string): StructuredDraftModel {
  const modelIds = getEmailWritingModelIds(requestedModelId);
  const primaryId = getBestFreeGeminiModelIds()[0] ?? null;
  const entries = modelIds.map((modelId) => ({
    modelId,
    runnable: getWritingChatModel(modelId, {
      maxRetries: EMAIL_MODEL_MAX_RETRIES,
      timeout: EMAIL_MODEL_TIMEOUT_MS
    }).withStructuredOutput(emailDraftSchema) as unknown as {
      invoke: (input: string) => Promise<Partial<EmailDraftLike>>;
    }
  }));
  let activeIndex = 0;
  return {
    async invoke(input: string) {
      let lastError: unknown;
      const order = [...entries.slice(activeIndex), ...entries.slice(0, activeIndex)];
      for (const entry of order) {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const call = entry.runnable.invoke(input);
          // The abandoned request must not surface as an unhandled rejection.
          call.catch(() => undefined);
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${entry.modelId} timed out after ${EMAIL_MODEL_TIMEOUT_MS}ms.`)),
              EMAIL_MODEL_TIMEOUT_MS
            );
          });
          let result: Partial<EmailDraftLike>;
          try {
            result = await Promise.race([call, timeout]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          activeIndex = entries.indexOf(entry);
          return result;
        } catch (error) {
          lastError = error;
          if (primaryId && entry.modelId === primaryId) {
            primaryEmailModelCooldownUntil = Date.now() + PRIMARY_MODEL_COOLDOWN_MS;
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error("Could not write an email right now.");
    }
  };
}

/**
 * Two mandatory senior-editor review passes over a generated/polished
 * draft before it is shown. Each pass re-checks facts against the source
 * of truth, the remote-work location rule, link integrity, sign-off,
 * company-specificity and (when set) the hard word-count ceiling. Extra
 * passes run only while the body is still over the ceiling.
 */
async function runReviewPasses(
  model: StructuredDraftModel,
  options: {
    sourceOfTruth: string;
    current: EmailDraftLike;
    maxBodyWords?: number | null;
    mode: "draft" | "polish";
    employerCities: EmployerCity[];
    /** Usable recipient first name, or null for a generic mailbox (contact@…). */
    firstName?: string | null;
    /** Detected/selected recipient persona; keeps the ask right for their role. */
    persona?: RecipientPersona;
    /** "quick" = short human reply to a pasted post; "quick-hiring" = clean structured reply to a hiring post. */
    style?: "standard" | "quick" | "quick-hiring";
    /** Quick style: hard ceiling on words before the sign-off block. */
    maxContentWords?: number;
    /** Whether the pasted post itself mentions remote work (quick style only). */
    postAllowsRemote?: boolean;
    /** Extra user-requested polish changes that reviewers must honor. */
    polishInstructions?: string;
  }
): Promise<EmailDraftLike> {
  let current = options.current;
  let pass = 0;
  const quick = options.style === "quick" || options.style === "quick-hiring";
  const hiring = options.style === "quick-hiring";
  const customPolishInstructions = options.mode === "polish"
    ? normalizePolishInstructions(options.polishInstructions)
    : "";
  const customPolishLine = customPolishInstructions
    ? polishInstructionsPrompt(customPolishInstructions)
    : "";
  const isOverLimit = () => quick
    ? Boolean(options.maxContentWords && contentWordCount(current.body) > options.maxContentWords)
    : Boolean(options.maxBodyWords && countWords(current.body) > options.maxBodyWords);
  while (pass < 2 || (isOverLimit() && pass < 6)) {
    pass += 1;
    const locationReviewLine = quick
      ? [
          employerCityRule(options.employerCities) || "The candidate works remotely; never invent a home city.",
          options.postAllowsRemote
            ? "REMOTE: this post mentions remote work, so ONE short natural sentence about remote collaboration is fine — never name a home city and never use the canned 'I work remotely and would be happy to discuss whether remote collaboration could work' sentence."
            : "REMOTE: do NOT mention remote work, relocation or location at all — the post never raises it. Delete any generic 'I work remotely' sentence."
        ].join(" ")
      : `- LOCATION: ${employerCityRule(options.employerCities) || "The candidate works remotely; never invent a home city."}`;
    const structureCheckLine = hiring
      ? `- STRUCTURE (clean structured reply to a HIRING POST): greeting is exactly \`${options.firstName ? `Hi ${options.firstName},` : "Hello,"}\` on its own line (never greet a generic mailbox word like Contact/Careers/HR as if it were a name). Then: (1) a 1-2 sentence opening that names the exact role and company from THIS post and immediately ties the candidate's strongest matching resume proof to the post's core requirement; (2) the plain label line \`Why I fit:\` followed directly by 3-4 short bullets, each on its own line starting \`- \`, each mapping ONE concrete requirement/responsibility/preferred-stack item from the post to a specific resume proof (named project/employer, technology and outcome when the source gives one — strongest first, no generic capability claims); (3) ONE plain line \`Relevant stack: ...\` listing ONLY technologies that appear in BOTH the post and the candidate's resume/profile (comma-separated, up to 10; omit the line if fewer than 3 technologies overlap); (4) 1-2 closing sentences: ONE low-pressure next step tied to this role/company plus ONE natural sentence saying the resume is attached. Then the line \`${options.firstName ? `Thanks for your time, ${options.firstName}.` : "Thanks for your time."}\` on its own line and the sign-off block (see LINKS). NO \`My experience includes:\` block, NO numbered lists, NO resume dump, NO separate company-flattery paragraph, NO emojis, NO markdown bold/headings, NEVER a second ask or restated interest. Raw format: blank line BETWEEN sections, each heading glued directly above its bullets (no blank line between heading and first bullet), one bullet per line with no blank lines between bullets, never one collapsed wall of text or inline bullets.`
      : quick
        ? `- STRUCTURE (quick reply to a pasted post): greeting is exactly \`${options.firstName ? `Hi ${options.firstName},` : "Hello,"}\` on its own line (never greet a generic mailbox word like Contact/Careers/HR as if it were a name). Then 3-4 SHORT prose paragraphs separated by blank lines, 1-2 sentences each: (1) a specific opening whose FIRST sentence names the company or exact role from THIS post plus one concrete detail from the post, immediately paired with the candidate's strongest matching resume proof (named project, system, technology or outcome) — if the opening is a generic resume summary that could go to any company, rewrite it completely; (2) optional one short paragraph with a second resume proof or relevant current-role context only if it adds something new; (3) ONE low-pressure, specific ask tied to this role/company. NO \`My experience includes:\` block, NO bullet or numbered lists, NO resume dump, NO separate company-flattery paragraph, NO generic capability claims, NEVER a second ask or restated interest. Then one natural sentence saying the resume is attached, the line \`${options.firstName ? `Thanks for your time, ${options.firstName}.` : "Thanks for your time."}\` on its own line, and the sign-off block (see LINKS). Raw format: blank line between paragraphs, never one collapsed wall of text.`
        : options.mode === "draft"
          ? `- STRUCTURE (draft mode): greeting is exactly \`${options.firstName ? `Hi ${options.firstName},` : "Hello,"}\` on its own line (never greet a generic mailbox word like Contact/Careers/HR as if it were a name). Then FOUR short prose paragraphs in this order, separated by blank lines: (1) SHORT INTRO (1-2 sentences): the routed-contact form ('I recently reached out to {named person} regarding the {role} at {Company}. I received {that person's} automatic reply mentioning that I should contact you for further assistance.') ONLY when supplied context names the prior person; otherwise one clause naming the role/company/signal from the evidence. Never invent a prior contact. (2) WHO I AM (2 sentences): "I'm {name}, a {current role} currently working with {current employer}." + hands-on experience with 3-6 resume-backed, role-relevant technologies/tools. (3) MY EXPERIENCE INCLUDES (prose paragraph, 2-3 sentences): the sentence lead-in "My experience includes" + 3-4 concrete resume-backed gerund phrases (work + technology + outcome where known) mapped to THIS role — prose only, never bullets, never a standalone heading. (4) WHAT I WANT (1-2 sentences): "I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could…" with ONE low-pressure ask angled to this recipient. Then the resume sentence, the thanks line and the sign-off block with links LAST (see LINKS). HARD NO: bullet/numbered lists, standalone \`My experience includes:\` heading, separate ownership paragraph, company-flattery paragraph, standalone remote sentence, second ask. Raw format: blank line between paragraphs, never one collapsed wall of text.`
          : customPolishInstructions
            ? "- STRUCTURE (polish mode): apply the USER-REQUESTED CHANGES below exactly while preserving the facts, contact/link lines and sign-off that the request does not ask to change. The user's requested structure, tone, focus, wording or length overrides ordinary polish preservation wherever they conflict."
            : "- STRUCTURE (polish mode): preserve the original's greeting, paragraph/bullet layout, facts, company hook, ask and sign-off in substance; improve only wording/flow. Never add sections, bullet lists or company claims the original did not have.";
    const formatLine = hiring
      ? "- FORMAT: plain text, hand-written, no markdown bold/headings, no emojis, no placeholders. Greeting line, blank line, opening paragraph, blank line, `Why I fit:` directly above its 3-4 `- ` bullet lines (no blank line between heading and first bullet; one bullet per line; no blank lines between bullets), blank line, optional `Relevant stack: ...` line, blank line, closing next-step + attached-resume sentences, thanks line, blank line, sign-off lines. Never use emojis, numbered lists, tables or one collapsed wall of text."
      : quick
        ? "- FORMAT: plain text, hand-written, no markdown bold/headings, no emojis, no placeholders. Greeting line, blank line, 3-4 short prose paragraphs separated by blank lines, resume sentence, thanks line, blank line, sign-off lines. Never use bullet points or section labels."
        : options.mode === "draft"
          ? "- FORMAT: plain text only, no markdown bold/headings, no emojis, no placeholders like {first name}. Raw hand-written layout: greeting line, blank line, intro paragraph, blank line, who-I-am paragraph, blank line, experience paragraph (starts 'My experience includes …' as a sentence, prose only), blank line, what-I-want paragraph, blank line, resume sentence, thanks line, blank line, sign-off lines with links last. Never use bullet points or section labels; never collapse paragraphs onto one line."
          : customPolishInstructions
            ? "- FORMAT: plain text only, no markdown bold/headings, no emojis, no placeholders. Follow the user's requested structural/format changes; otherwise preserve the original layout."
            : "- FORMAT: plain text only, no markdown bold/headings, no emojis, no placeholders. Preserve the original's paragraph and bullet layout; never add or remove sections.";
    const lengthLine = hiring
      ? `- LENGTH (hard limit): at most ${options.maxContentWords ?? 190} words before the sign-off block (greeting, opening, labels, bullets, stack line, closing sentences, thanks included). Ideal is 100-160 words. Currently ${contentWordCount(current.body)} words. Trim filler, keep the opening, 3-4 tight one-line bullets, the stack line only if useful, the ask, resume sentence and thanks — never drop the concrete proof, the ask, the thanks line or the sign-off.`
      : quick
        ? `- LENGTH (hard limit): at most ${options.maxContentWords ?? 140} words before the sign-off block (greeting, paragraphs, resume line and thanks included). Ideal is 70-115 words. Currently ${contentWordCount(current.body)} words. Cut every sentence that does not earn a reply; merge paragraphs if needed — without dropping the concrete proof, the ask, the resume sentence, the thanks line or the sign-off.`
        : options.maxBodyWords
          ? `- LENGTH (hard limit): the body including sign-off must stay at most ${options.maxBodyWords} words (aim for 130-185 words before the sign-off). Currently ${countWords(current.body)} words. Cut filler and tighten sentences until within the limit — keep the intro, who-I-am, concrete experience proof, ask, resume/thanks lines, links and sign-off.`
          : "- LENGTH: follow the requested polish length or user-requested changes; keep it tight and readable.";
    const coverLetterLine = quick
      ? "- COVER LETTER: leave as an empty string \"\". Quick Send sends only the short email; no formal cover letter."
      : options.mode === "draft"
        ? `- COVER LETTER: a complete formal letter (260-380 words) that is NOT a copy of the email body, ending \`Sincerely,\` + full name + current role + Email/Phone/GitHub/LinkedIn/Portfolio lines (only for supplied values). In the email body, keep the natural sentence noting the resume is attached and the line \`${options.firstName ? `Thanks for your time, ${options.firstName}.` : "Thanks for your time."}\` immediately before the sign-off.`
        : "- COVER LETTER: leave empty.";
    const reviewed = await model.invoke([
      `You are a senior editor doing review pass ${pass} on a ${hiring ? "clean structured Quick Send application reply to a hiring post" : quick ? "short Quick Send reply to a pasted post" : "cold outreach email"} to a named person${options.mode === "draft" ? " (and, when supplied, a named company)" : ""}. Check the draft against every rule below, FIX all violations, and return the corrected final JSON. Do not explain; output only the corrected fields.`,
      pass === 1
        ? "PASS FOCUS: factual accuracy, structure, links, sign-off, subject and the word ceiling — fix these first."
        : "PASS FOCUS: fresh-eyes voice. Make every sentence read like a sharp, busy human wrote it — cut stiffness, clichés, repeated sentence openings and anything that sounds like AI — without changing a single fact, link, the ask or the sign-off.",
      [
        "REVIEW CHECKLIST — fix every violation:",
        "- FACTS: every claim must be supported by the SOURCE OF TRUTH below. No invented employers, titles, dates, metrics, technologies, mutual connections, funding, headcount, customers or news. If a metric is not in the source, delete it.",
        customPolishLine,
        quick
          ? "- RESUME-LED, NOT POST-PARAPHRASE: the post says what they need, the resume proves why this candidate. The opening must contain concrete resume evidence (named project/system/technology/outcome from SOURCE OF TRUTH) mapped to the post's ask. Rewrite any paragraph that merely restates the post/company description or lists generic capabilities ('strong full-stack skills', 'experience with modern frameworks') without resume specifics; drop resume areas irrelevant to this post."
          : options.mode === "draft"
            ? "- RESUME-LED, NOT POST-PARAPHRASE: the role/company context says what they need; the resume proves why this candidate. WHO I AM must give name, current role, current employer and 3-6 role-relevant resume-backed technologies/tools, and MY EXPERIENCE INCLUDES must carry concrete resume evidence (named project/system/technology/outcome from SOURCE OF TRUTH) mapped to this role — while the intro stays a short context note, not a resume dump. Rewrite any paragraph that merely restates the post/company description or lists generic capabilities ('strong full-stack skills', 'experience with modern frameworks') without resume specifics; drop resume areas irrelevant to this role. User-supplied intro-context facts (prior person contacted, automatic reply, referral) are allowed facts — keep them, cleaned up, never delete them as invented."
            : "- RESUME-LED, NOT POST-PARAPHRASE: the email must keep concrete resume evidence (named project/system/technology/outcome from SOURCE OF TRUTH) mapped to the target role/post's ask. Rewrite any sentence that merely restates the post/company description or lists generic capabilities ('strong full-stack skills', 'experience with modern frameworks') without resume specifics; drop resume areas irrelevant to this role.",
        "- COMPANY DOMAIN: the company is defined by the supplied name and its exact domain. Never change the TLD, never name or link a different website for this company, and never borrow facts from a same-name company on another domain. If the source gives a domain, that domain is the only correct one.",
        options.persona
          ? `- RECIPIENT PERSONA (${PERSONA_LABEL_BY_ID[options.persona]}): fix the email so the framing, proof and closing ask match who this person actually is — not a generic applicant/HR email. ${recipientPersonaGuidance(options.persona)}${
              options.persona === "engineer"
                ? " This recipient is a senior/IC engineer peer, NOT HR or a hiring manager: delete any 'your hiring team', 'reviewing my application' or 'consider me for the role' phrasing and make the ask a request for their perspective or a pointer to the right person; never ask them to hire or interview the candidate."
                : ""
            }${
              options.persona === "founder" || options.persona === "founding_engineer"
                ? " Emphasize end-to-end ownership and shipped proof of work."
                : ""
            } Do not invent facts, links or metrics while doing this.`
          : "",
        locationReviewLine,
        "- VOICE: first person, natural, no hype, no empty flattery, no repetition, and never repeat the candidate's job title twice in one sentence.",
        "- HUMAN, NOT AI: rewrite anything that sounds like a cover letter, a LinkedIn bio, a marketing page or an AI assistant. No banned phrases (see the writer rules): 'I hope this email finds you well', 'I wanted to reach out' (vague form only — the factual 'I recently reached out to {named person}…' from supplied context is the required routed intro and must be kept), 'I came across', 'excited/passionate', 'leverage', 'synergy', 'robust', 'seamless', 'dynamic', 'proven track record', 'at the intersection of', 'aligns perfectly', 'delve', 'elevate', 'unlock', 'circle back', 'touch base'. Prefer contractions and plain words. Delete any sentence that could be pasted unchanged into an email to a different company.",
        quick
          ? `- QUICK-SEND BANNED: 'I saw your post', 'caught my eye', 'I'd love to', 'I would love to', 'lines up closely', 'I work remotely and would be happy to discuss whether remote collaboration could work', 'I work remotely and would be glad to talk about how I can fit into your setup'.${hiring ? " Also 'bringing hands-on experience building scalable web applications' and any generic capability summary in the opening." : " Prefer plain, specific wording."}`
          : "",
        hiring
          ? "- HIRING FORMAT CHECK: the opening names the role/company AND a concrete resume proof (named project/employer, technology, metric or outcome) — rewrite any generic capability summary like 'bringing hands-on experience building scalable web applications'. The `Why I fit:` section has 3-4 concise one-line `- ` bullets (3 is fine), each mapping a specific requirement/responsibility from the post to concrete resume proof (the strongest and most relevant first; drop tangential items, generic claims, and resume dumps); the `Relevant stack:` line (if present) lists ONLY technologies present in BOTH the post and the resume/profile (omit it if fewer than 3 overlap); every link appears exactly once in the signature block; no emojis, no markdown headings/bold, no numbered lists, no `My experience includes:` block."
          : "",
        "- ENGINE-INVENTED CONTEXT: if SOURCE OF TRUTH has no company description or evidence, delete every company claim and keep the opening anchored to the post's role/ask and the candidate's fit. Never substitute a different company or domain.",
        structureCheckLine,
        "- LINKS: the signature block (and nowhere else in the body) must contain `Best regards,` alone on its line, then the full name, the current role, then, in this order, `Email: …` and `Phone: …` lines (only when supplied) and one `Label: URL` line for EVERY supplied link (GitHub, LinkedIn, Portfolio, Website, Twitter, Blog, Medium, Dev.to, Dribbble, Behance, CodePen, Stack Overflow, Kaggle, LeetCode, Facebook, Instagram, YouTube) — each exactly once, on its own line, URLs character-for-character, none invented, none dropped. (polish mode: every contact/link line in the original must survive character-for-character in the signature.)",
        `- FOLLOW-UP (enforce strictly${options.mode === "polish" ? "; in polish mode shortening/rewriting the follow-up to this style is REQUIRED even when the original was long — that is not a substance change" : ""}):\n${FOLLOW_UP_STYLE_RULES}\nRewrite it from scratch if it exceeds 50 words or 3 sentences, re-sells the candidate, repeats the main email, or contains any banned phrase. The follow-up subject must be a reply to the main subject (\`Re: …\`), under 8 words, with no generic "following up" phrase.`,
        `- SUBJECT: ${SUBJECT_RULES} Reject and rewrite any subject that is generic, title-only, or themed around the candidate's current industry instead of this company's industry.`,
        lengthLine,
        coverLetterLine,
        formatLine,
      ].filter(Boolean).join("\n"),
      `SOURCE OF TRUTH:\n${options.sourceOfTruth}`,
      `CURRENT DRAFT UNDER REVIEW:\n${JSON.stringify(current)}`,
      "Return JSON with subject, body, coverLetter, followUpSubject and followUpBody.",
    ].join("\n\n"));

    if (!reviewed?.body?.trim()) break;
    current = {
      subject: reviewed.subject?.trim() || current.subject,
      body: reviewed.body.trim(),
      coverLetter: reviewed.coverLetter?.trim() || current.coverLetter,
      followUpSubject: reviewed.followUpSubject?.trim() || current.followUpSubject,
      followUpBody: reviewed.followUpBody?.trim() || current.followUpBody,
    };
  }
  return current;
}

export type RecipientEmailAngle = "recruiter" | "founder" | "product" | "engineering" | "generic";

/** Which flavour of the standard email fits this recipient's actual job. */
export function recipientEmailAngle(position: string | null | undefined): RecipientEmailAngle {
  const title = (position ?? "").toLowerCase();
  if (/recruit|talent|\bhr\b|human resources|people operations|head of people/i.test(title)) return "recruiter";
  if (/founder|co-?founder|chief|\bceo\b|\bcto\b|\bcoo\b|owner|partner/i.test(title)) return "founder";
  if (/product/i.test(title)) return "product";
  if (/engineer|developer|technical|architect|devops|platform|software/i.test(title)) return "engineering";
  return "generic";
}

/**
 * How the email should be angled for this person's actual job. A title is
 * never assumed to be HR/hiring: a senior engineer is written to as an IC
 * peer (ask for perspective / a pointer), a founder as a builder who owns
 * end-to-end outcomes, a founding engineer as a 0->1 peer, and so on.
 */
export type RecipientPersona =
  | "founder"
  | "founding_engineer"
  | "engineering_leader"
  | "engineer"
  | "recruiter"
  | "product"
  | "design"
  | "operations"
  | "marketing"
  | "sales"
  | "generic";

export type RecipientPersonaSource = "user" | "detected" | "generic";

export type RecipientPersonaResolution = {
  persona: RecipientPersona;
  source: RecipientPersonaSource;
  label: string;
};

export const RECIPIENT_PERSONA_OPTIONS: Array<{
  id: RecipientPersona;
  label: string;
  description: string;
}> = [
  { id: "founder", label: "Founder / executive", description: "Owns the company — leads with end-to-end ownership and what you can help build." },
  { id: "founding_engineer", label: "Founding engineer", description: "0→1 builder — talks shipping end-to-end from scratch." },
  { id: "engineering_leader", label: "Engineering leader", description: "Owns the engineering team — talks systems, reliability and delivery." },
  { id: "engineer", label: "Senior engineer (peer)", description: "Individual contributor, not HR — asks for perspective or a pointer, never to hire you." },
  { id: "recruiter", label: "Recruiter / HR", description: "Hires for the team — focuses on role fit, availability and process." },
  { id: "product", label: "Product", description: "Owns the product — focuses on user impact and outcomes." },
  { id: "design", label: "Design", description: "Owns design and craft — focuses on UX, design systems and user outcomes." },
  { id: "operations", label: "Operations", description: "Runs workflows and process — focuses on automation, reliability and efficiency." },
  { id: "marketing", label: "Marketing / growth", description: "Owns growth, brand or content — focuses on reach, conversion and pipeline." },
  { id: "sales", label: "Sales / customer success", description: "Owns customers and revenue — focuses on adoption, retention and growth." },
  { id: "generic", label: "General contact", description: "Balanced email that treats the recipient as a general contact." }
];

const PERSONA_LABEL_BY_ID: Record<RecipientPersona, string> = Object.fromEntries(
  RECIPIENT_PERSONA_OPTIONS.map((option) => [option.id, option.label])
) as Record<RecipientPersona, string>;

function normalizeTitleForPersona(position: string | null | undefined): string {
  return (position ?? "")
    .toLowerCase()
    .replace(/[._/•|–—,()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Deterministic persona detection from the recipient's actual job title. */
export function detectRecipientPersona(position: string | null | undefined): RecipientPersona {
  const title = normalizeTitleForPersona(position);
  if (!title) return "generic";

  // Recruiting / HR / talent / people roles come first so "Technical
  // Recruiter" or "Head of People" is never mistaken for an engineer.
  if (/\b(recruit(?:er|ing|ment)?|talent(?:\s+(?:acquisition|partner|lead|manager|team|scout))?|human\s+resources?|\bhr\b|people\s+(?:ops|operations|team|partner|lead|manager|director|chief)|head\s+of\s+(?:people|talent|recruiting)|chief\s+(?:people|human\s+resources)|hiring\s+manager|staffing|sourcer)\b/.test(title)) {
    return "recruiter";
  }
  // Founders and owner-operators.
  if (/\b(co[\s-]?founder|founder|owner|proprietor|entrepreneur|managing\s+partner|partner|ceo|chief\s+executive|president|chairman|managing\s+director|cfo|chief\s+financial)\b/.test(title)) {
    return "founder";
  }
  // Founding / first / early engineers (0->1 builders) are peers too, but
  // their ask is specifically about end-to-end zero-to-one shipping.
  if (/\b(founding|first|early)\s+(?:(?:software|full[\s-]?stack|backend|frontend|front[\s-]?end|back[\s-]?end|ai|ml|platform|data|infrastructure|product)\s+)?(?:engineer|developer|swe|dev|technical\s+staff)\b|\bengineer\s*(?:#\s*)?0?[1-4]\b|\bfounding\s+(?:team|member)\b/.test(title)) {
    return "founding_engineer";
  }
  const engineering = /\b(engineer(?:ing)?|software|developer|programmer|swe|architect|devops|sre|site\s+reliability|platform|infrastructure|technical|technology|cto|chief\s+(?:technology|technical)\s+officer|qa|quality\s+assurance|data\s+scientist|machine\s+learning|\bml\b|\bai\b|backend|back[\s-]?end|frontend|front[\s-]?end|full[\s-]?stack|mobile|ios|android|cloud|security|database)\b/.test(title);
  const engineeringLeader = /\b(cto|chief\s+(?:technology|technical)|vp|vice\s+president|head|director|manager|lead)\b/.test(title);
  if (engineering && engineeringLeader) return "engineering_leader";
  if (engineering) return "engineer";
  if (/\b(design(?:er|ing)?|ux|ui|user\s+experience|user\s+interface|creative|graphic|illustrat|brand\s+design)\b/.test(title)) {
    return "design";
  }
  if (/\bproduct\b|\bcpo\b|chief\s+product/.test(title)) {
    return "product";
  }
  if (/\b(operations?|ops|revops|revenue\s+operations|business\s+operations|supply\s+chain|logistics|procurement|program\s+manager|project\s+manager|chief\s+of\s+staff|delivery\s+manager|office\s+manager|it\s+operations|warehouse|fulfillment|implementation|support(?:\s+(?:lead|manager|engineer|specialist))?|coo|chief\s+operating)\b/.test(title)) {
    return "operations";
  }
  if (/\b(marketing|growth|content|brand|communications?|seo|demand\s+gen(?:eration)?|social\s+media|community|public\s+relations|cmo|chief\s+marketing)\b/.test(title)) {
    return "marketing";
  }
  if (/\b(sales|business\s+development|account\s+(?:executive|manager|director)|partnerships?|revenue|customer\s+success|bdr|sdr|solutions\s+consultant|commercial)\b/.test(title)) {
    return "sales";
  }
  return "generic";
}

const PERSONA_OVERRIDE_ALIASES: Record<string, RecipientPersona> = {
  founder: "founder",
  "co founder": "founder",
  cofounder: "founder",
  ceo: "founder",
  executive: "founder",
  owner: "founder",
  founding_engineer: "founding_engineer",
  "founding engineer": "founding_engineer",
  "founding-engineer": "founding_engineer",
  "first engineer": "founding_engineer",
  "early engineer": "founding_engineer",
  engineering_leader: "engineering_leader",
  "engineering leader": "engineering_leader",
  "engineering-leader": "engineering_leader",
  "engineering manager": "engineering_leader",
  "vp engineering": "engineering_leader",
  "head of engineering": "engineering_leader",
  cto: "engineering_leader",
  engineer: "engineer",
  "senior engineer": "engineer",
  "software engineer": "engineer",
  "individual contributor": "engineer",
  "ic engineer": "engineer",
  "senior software engineer": "engineer",
  peer: "engineer",
  recruiter: "recruiter",
  hr: "recruiter",
  "human resources": "recruiter",
  "talent": "recruiter",
  product: "product",
  "product manager": "product",
  design: "design",
  designer: "design",
  "ux designer": "design",
  operations: "operations",
  ops: "operations",
  marketing: "marketing",
  growth: "marketing",
  sales: "sales",
  "customer success": "sales",
  generic: "generic",
  general: "generic",
  other: "generic"
};

/** User override -> persona id, or null when unset/auto/unknown. */
export function normalizeRecipientPersonaOverride(value: string | null | undefined): RecipientPersona | null {
  const raw = (value ?? "").trim().toLowerCase();
  if (!raw || raw === "auto" || raw === "detect" || raw === "automatic" || raw === "autodetect") return null;
  const compact = raw.replace(/\s+/g, " ");
  if (PERSONA_OVERRIDE_ALIASES[compact]) return PERSONA_OVERRIDE_ALIASES[compact];
  const underscored = compact.replace(/[\s-]+/g, "_");
  if (PERSONA_OVERRIDE_ALIASES[underscored]) return PERSONA_OVERRIDE_ALIASES[underscored];
  // Also accept the visible option labels verbatim ("Founder / executive").
  for (const option of RECIPIENT_PERSONA_OPTIONS) {
    if (option.label.toLowerCase() === compact) return option.id;
  }
  return null;
}

export function resolveRecipientPersona(
  position: string | null | undefined,
  override?: string | null
): RecipientPersonaResolution {
  const overridden = normalizeRecipientPersonaOverride(override);
  const detected = detectRecipientPersona(position);
  const persona = overridden ?? detected;
  const source: RecipientPersonaSource = overridden ? "user" : detected === "generic" ? "generic" : "detected";
  return { persona, source, label: PERSONA_LABEL_BY_ID[persona] };
}

type PersonaAngleLines = {
  intro: string;
  who: string;
  experience: string;
  want: string;
  proof?: string;
};

const PERSONA_ANGLE_LINES: Record<RecipientPersona, PersonaAngleLines> = {
  founder: {
    intro: "RECIPIENT PERSONA — founder / co-founder / owner: write like a busy builder, not a job applicant. The intro names their product, stage or problem in one clause and ties your proof to what you could own end-to-end; never use HR/application language.",
    who: "WHO I AM for a founder: lead with end-to-end ownership — what you have taken from idea to shipped product (with outcome), then current role/employer in half a sentence and the 3-5 tools that matter for their problem. Capability before biography.",
    experience: "EXPERIENCE for a founder: show end-to-end proof — products/features you shipped from zero to production, with users/revenue/reliability or AI outcomes when the resume gives them. Products and outcomes over process words.",
    want: "WHAT I WANT for a founder: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss what I could help you build.' Offer a brief walkthrough of the most relevant shipped work and make clear you can take work end-to-end.",
    proof: "PROOF OF WORK for a founder: name one shipped product or end-to-end feature from the resume (what you built, the stack, the outcome) and, when supplied, reference a live product or repository already in the candidate's signature links. Never invent a link."
  },
  founding_engineer: {
    intro: "RECIPIENT PERSONA — founding / early engineer (peer): write engineer-to-engineer. The intro references their zero-to-one product or stack in one clause and your closest hands-on build proof; no HR/application language and do not assume they own hiring.",
    who: "WHO I AM for a founding engineer: lead with zero-to-one, end-to-end ownership — the products/features you built from scratch, the stack you used and what shipped — then current role/employer in half a sentence. Speak as a peer builder, not a candidate.",
    experience: "EXPERIENCE for a founding engineer: end-to-end shipping from zero to one — architecture choices, first versions, integrations, production launch and iteration speed. Concrete build stories beat team-leadership language.",
    want: "WHAT I WANT for a founding engineer: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to swap notes on what you're building and where I could help end-to-end.' If they are not the hiring contact, ask for their perspective or a pointer to the right person — never ask them to hire you.",
    proof: "PROOF OF WORK for a founding engineer: show one thing you built end-to-end from scratch (first version, stack, outcome) and reference a shipped product or repository only when it is in the supplied resume links."
  },
  engineering_leader: {
    intro: "RECIPIENT PERSONA — engineering leader (VP/Head/Director/Manager/Lead): one clause naming the team, system or delivery challenge you are writing about, then straight to proof. Technical credibility comes from specifics, never adjectives.",
    who: "WHO I AM for an engineering leader: current role/employer plus the systems and teams you work across and the core stack (languages, data stores, cloud, queues/caches) the resume supports.",
    experience: "EXPERIENCE for an engineering leader: named systems with concrete technology and outcome — delivery cadence, reliability/uptime, migrations, performance, code quality — depth on the 2-3 areas this team needs, nothing tangential.",
    want: "WHAT I WANT for an engineering leader: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could contribute to your engineering team.' A short walkthrough of one relevant system or delivery win is a good ask.",
    proof: "PROOF OF WORK for an engineering leader: one system or delivery outcome with a concrete technology and result (scale, uptime, latency, migration or release cadence) from the resume."
  },
  engineer: {
    intro: "RECIPIENT PERSONA — senior/IC engineer (peer, NOT HR or a hiring manager): write engineer-to-engineer with respect for their craft. The intro names their system, team or stack in one clause and your closest hands-on proof. Never thank them for reviewing your application, never call them a hiring manager or recruiter, and never imply they own hiring.",
    who: "WHO I AM for an engineer peer: current role/employer plus the systems you build and the core stack the resume supports — concise, technical, peer-level. No application or cover-letter language.",
    experience: "EXPERIENCE for an engineer peer: concrete systems and technology with outcomes (what you built, scale/reliability/performance), strongest match to their stack first.",
    want: "WHAT I WANT for an engineer peer (critical): acknowledge they may not be the hiring contact — for example 'I know hiring usually sits elsewhere, so I'm not asking you to hire me — I'd really value your perspective on the team, or a pointer to the right person if someone else owns hiring.' Offer a short technical conversation or walkthrough. NEVER ask them to hire you, never write 'your hiring team', and never treat them as HR or recruiting.",
    proof: "PROOF OF WORK for an engineer peer: one system or project with a named technology and measurable outcome from the resume; reference a live product or repository only when supplied in the candidate's links."
  },
  recruiter: {
    intro: "RECIPIENT PERSONA — recruiter/HR/talent: make fit and availability scannable in seconds. Intro names the exact role/opportunity first; no story, no flattery.",
    who: "WHO I AM for HR/recruiting: current role + employer, years of relevant experience, and the core stack/tools the job actually needs — in JD order where the resume supports it.",
    experience: "EXPERIENCE for HR/recruiting: lead with the requirements-mapped outcomes (what was shipped, with what, and the result), then breadth. Quantify when the resume does.",
    want: "WHAT I WANT for HR/recruiting: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience aligns with the requirements of the {role}.' One low-pressure ask for a short conversation about fit, availability and next steps in the process.",
    proof: "PROOF OF WORK for HR/recruiting: 1-2 resume-backed achievements mapped directly to the role's stated requirements, with numbers when the resume gives them."
  },
  product: {
    intro: "RECIPIENT PERSONA — product: lead with the product/user problem your work solved in one clause; product readers care about impact, not stack lists.",
    who: "WHO I AM for product: current role/employer, the product surface you own (apps, workflows, data, AI features), and the tools behind it that the resume supports.",
    experience: "EXPERIENCE for product: user- and product-facing outcomes first (adoption, conversion, time saved, quality), then the systems and technology that produced them.",
    want: "WHAT I WANT for product: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could support your product goals.'",
    proof: "PROOF OF WORK for product: one shipped product or workflow with a user/business outcome from the resume; link only supplied product or portfolio URLs."
  },
  design: {
    intro: "RECIPIENT PERSONA — design: lead with the user experience or craft problem your work solved in one clause; design readers care about the experience and the outcome, not a stack list.",
    who: "WHO I AM for design: current role/employer, the surfaces and systems you design or build (web apps, design systems, workflows), and the tools the resume supports.",
    experience: "EXPERIENCE for design: user-facing craft and outcomes first (flows shipped, usability, accessibility, consistency, conversion/time saved), then the tools and technology behind them.",
    want: "WHAT I WANT for design: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could contribute to your design and product work.'",
    proof: "PROOF OF WORK for design: one shipped experience or design system with a concrete user outcome from the resume; reference a portfolio link only when supplied."
  },
  operations: {
    intro: "RECIPIENT PERSONA — operations: lead with the workflow, process or reliability problem your work improved in one clause; operations readers care about measurable operational outcomes.",
    who: "WHO I AM for operations: current role/employer, the workflows or systems you run or automate, and the tools the resume supports.",
    experience: "EXPERIENCE for operations: operational outcomes first — automation, time/cost saved, reliability, throughput, fewer manual steps — then the tools and systems that produced them.",
    want: "WHAT I WANT for operations: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could improve your workflows and operations.'",
    proof: "PROOF OF WORK for operations: one workflow or system improvement with a concrete operational outcome (time saved, reliability, throughput) from the resume."
  },
  marketing: {
    intro: "RECIPIENT PERSONA — marketing/growth: lead with the audience, channel or conversion problem your work addressed in one clause; marketing readers care about reach and growth outcomes.",
    who: "WHO I AM for marketing: current role/employer, the channels or product surfaces you work on, and the tools the resume supports.",
    experience: "EXPERIENCE for marketing: growth and content outcomes first (traffic, conversion, activation, pipeline, engagement), then the tools and technical work behind them.",
    want: "WHAT I WANT for marketing: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could support your growth and marketing goals.'",
    proof: "PROOF OF WORK for marketing: one campaign, content or growth project with a concrete outcome from the resume; link only supplied work samples."
  },
  sales: {
    intro: "RECIPIENT PERSONA — sales/customer success: lead with the customer or revenue problem your work addressed in one clause; sales readers care about adoption, retention and revenue outcomes.",
    who: "WHO I AM for sales/customer success: current role/employer, the customers or product surface you work with, and the tools the resume supports.",
    experience: "EXPERIENCE for sales/customer success: customer and revenue outcomes first (adoption, retention, expansion, pipeline, satisfaction), then the technical work that enabled them.",
    want: "WHAT I WANT for sales/customer success: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could help your customers and revenue goals.'",
    proof: "PROOF OF WORK for sales/customer success: one customer-facing project or outcome with concrete retention/adoption/revenue impact from the resume."
  },
  generic: {
    intro: "RECIPIENT PERSONA — general contact: balanced and appreciative; one clause of context (role, team or supplied company signal), then your proof. No familiarity assumed and never assume they are HR or the hiring manager.",
    who: "WHO I AM: 'I'm {name}, a {current role} currently working with {current employer}.' Then one sentence: 'I have hands-on experience building and shipping {production applications / the role-relevant work} using {3-6 most relevant technologies/tools from the resume}.'",
    experience: "EXPERIENCE: keep the sample shape — concrete work areas with technologies and outcomes, strongest and most role-relevant first.",
    want: "WHAT I WANT: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could contribute to your team.' If they may not own hiring, offer the option of a pointer to the right person.",
    proof: "PROOF OF WORK: one resume-backed project, system or outcome that proves the core requirement; reference a live product or repository only when supplied in the candidate's links."
  }
};

/** Compact persona rule line reused by writer, Quick Send and reviewer prompts. */
export function recipientPersonaGuidance(persona: RecipientPersona): string {
  const lines = PERSONA_ANGLE_LINES[persona];
  return `${PERSONA_LABEL_BY_ID[persona]} — ${lines.want} ${lines.proof ?? ""}`.trim();
}

/**
 * How the opening context paragraph should be written, from what is actually
 * supplied (user intro context, why this contact was chosen, search intent).
 * A prior-contact/referral intro is only ever written when supplied — never
 * invented — so it reads as a real routed message, exactly like the sample:
 * "I recently reached out to Laura Beatty regarding the Senior Full Stack
 * Engineer position at PRODA. I received her automatic reply mentioning
 * that I should contact you for further assistance."
 */
export type EmailContextKind = "referred" | "specific-role" | "company-signal" | "general";

export function classifyEmailContext(...texts: Array<string | null | undefined>): EmailContextKind {
  const combined = texts.filter(Boolean).join("\n").toLowerCase();
  if (!combined.trim()) return "general";
  if (/auto(?:matic)?[-\s]?reply|automatically? replied|referred|referral|told me to contact|should contact you|contact you for further assistance|asked me to (?:contact|reach out|write)|directed me to|pointed me to|(?:recently|previously|earlier) (?:wrote|emailed|contacted|reached out) to|following up (?:with|on)|no reply (?:from|yet)/i.test(combined)) {
    return "referred";
  }
  if (/(?:for|about|regarding|interested in)[^.\n]{0,70}\b(?:role|position|opening|opportunity)\b|\b(?:role|position|opening)\b[^.\n]{0,50}\bat\b/i.test(combined)) {
    return "specific-role";
  }
  if (/launch|just raised|announced|expanding|growing (?:the|their|your)|new product|hiring for|recently (?:launched|announced|raised)/i.test(combined)) {
    return "company-signal";
  }
  return "general";
}

const RECIPIENT_ANGLE_LINES: Record<RecipientEmailAngle, { intro: string; who: string; experience: string; want: string }> = {
  recruiter: {
    intro: "RECIPIENT ANGLE — recruiter/HR: make fit and availability scannable in seconds. Intro names the exact role/opportunity first; no story, no flattery.",
    who: "WHO I AM for HR: current role + employer, years of relevant experience, and the core stack/tools the job actually needs — in JD order where the resume supports it.",
    experience: "EXPERIENCE for HR: lead with the requirements-mapped outcomes (what was shipped, with what, and the result), then breadth. Quantify when the resume does.",
    want: "WHAT I WANT for HR: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience aligns with the requirements of the {role}.' One low-pressure ask for a short conversation; mention availability only if supplied."
  },
  founder: {
    intro: "RECIPIENT ANGLE — founder/executive: direct and value-first. Intro is one short clause tying your proof to what they are building or stuck on; busy people skim, so every sentence must earn its place.",
    who: "WHO I AM for a founder: what you have actually built and shipped (with outcome), current role/employer in half a sentence, then the 3-5 tools that matter for their problem — capability before biography.",
    experience: "EXPERIENCE for a founder: business-shaped proof — speed of delivery, users/revenue/reliability/AI features shipped — when the resume gives it. Products and outcomes over process words.",
    want: "WHAT I WANT for a founder: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss what I could help you build.' Offering a brief walkthrough of the most relevant shipped work is the strongest ask here."
  },
  product: {
    intro: "RECIPIENT ANGLE — product leader: lead with the product/user problem your work solved, in one clause; product readers care about impact, not stack lists.",
    who: "WHO I AM for product: current role/employer, the product surface you own (apps, workflows, data, AI features), and the tools behind it that the resume supports.",
    experience: "EXPERIENCE for product: user- and product-facing outcomes first (adoption, conversion, time saved, quality), then the systems and technology that produced them.",
    want: "WHAT I WANT for product: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could support your product goals.'"
  },
  engineering: {
    intro: "RECIPIENT ANGLE — engineering leader: one clause naming the team/system/role you are writing about, then straight to proof. Technical credibility is shown with specifics, never adjectives.",
    who: "WHO I AM for engineering: current role/employer plus the systems you own and the core stack (languages, data stores, cloud, queues/caches) the resume supports.",
    experience: "EXPERIENCE for engineering: named systems with concrete technology and outcome (migrations, uptime, load/perf, pipeline quality); depth on the 2-3 areas this role needs, nothing tangential.",
    want: "WHAT I WANT for engineering: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could contribute to your engineering team.' A short walkthrough of one relevant system is a good ask."
  },
  generic: {
    intro: "RECIPIENT ANGLE — general/hiring team: balanced and appreciative; one clause of context (role, team or supplied company signal), then your proof. No familiarity assumed.",
    who: "WHO I AM: 'I'm {name}, a {current role} currently working with {current employer}.' Then one sentence: 'I have hands-on experience building and shipping {production applications / the role-relevant work} using {3-6 most relevant technologies/tools from the resume}.'",
    experience: "EXPERIENCE: keep the sample shape — concrete work areas with technologies and outcomes, strongest and most role-relevant first.",
    want: "WHAT I WANT: 'I'm particularly interested in the opportunity at {Company} and would appreciate the chance to discuss how my experience could contribute to your team.'"
  }
};

function contextIntroLine(kind: EmailContextKind, contextNote: string): string {
  const supplied = contextNote.trim()
    ? ` USER-SUPPLIED INTRO CONTEXT (its facts are allowed and this paragraph must use them, cleaned up in your own words): "${contextNote.trim().slice(0, 600)}".`
    : "";
  switch (kind) {
    case "referred":
      return `- PART 1 — SHORT INTRO, REFERRED/ROUTED (1-2 sentences): write the routed-contact form ONLY from supplied facts, e.g. 'I recently reached out to {named person} regarding the {role/opportunity} at {Company}. I received {that person's} automatic reply mentioning that I should contact you for further assistance.' Use the person's name exactly as supplied; use a pronoun (her/his) ONLY if the supplied context makes it unambiguous, otherwise write '{Name}'s automatic reply' or 'their automatic reply'. If no prior person is supplied, write 'I recently wrote to your team about {the opportunity} and was directed to contact you.' NEVER invent a person, an automatic reply or a referral.${supplied}`;
    case "specific-role":
      return `- PART 1 — SHORT INTRO, SPECIFIC ROLE (1-2 sentences): first sentence names the exact role and company from the supplied context/evidence ('I recently reached out regarding the {Role} position at {Company}' only when a prior contact is supplied; otherwise 'I'm writing about the {Role} opening at {Company}'), second sentence (optional) is one evidence-backed clause on why this role/team fits. No flattery paragraph.${supplied}`;
    case "company-signal":
      return `- PART 1 — SHORT INTRO, COMPANY SIGNAL (1-2 sentences): one short clause using ONE evidence-backed signal (product, launch, hiring need or problem from the supplied evidence), then why you are writing to this person. If the signal is thin, drop it and write the strongest role-based intro instead.${supplied}`;
    default:
      return `- PART 1 — SHORT INTRO (1-2 sentences): a direct, honest reason for writing to THIS person/company/role. If one evidence-backed company detail fits, fold it into a single clause. No company-flattery paragraph.${supplied}`;
  }
}

/**
 * Standard email structure — the proven sample shape every recipient gets,
 * with the wording angled to their job:
 *   greeting
 *   1. short intro (context: routed contact / role / company signal)
 *   2. who I am ("I'm {Name}, a {Role} currently working with {Employer}…")
 *   3. "My experience includes …" — one prose paragraph, never bullets
 *   4. what I want ("I'm particularly interested … would appreciate the chance to discuss …")
 *   resume-attached sentence, thanks line, sign-off with Email/Phone/links LAST.
 */
export function buildStandardBodyInstructions(
  greetingLine: string,
  thanksLine: string,
  usableFirstName: string | null,
  options?: {
    angle?: RecipientEmailAngle;
    persona?: RecipientPersona;
    contextKind?: EmailContextKind;
    contextNote?: string;
  }
): string[] {
  const personaLines = options?.persona ? PERSONA_ANGLE_LINES[options.persona] : null;
  const angleLines: PersonaAngleLines = personaLines ?? RECIPIENT_ANGLE_LINES[options?.angle ?? "generic"];
  return [
    "EMAIL BODY — plain text, no markdown formatting, no placeholders. Write this proven 4-paragraph note in this exact order, warm and human, like the real sample a hiring team already loves:",
    `- Begin with exactly \`${greetingLine}\` on its own line${usableFirstName ? "" : " (the address is a generic mailbox like contact@ — never turn the local-part word into a name)"}.`,
    contextIntroLine(options?.contextKind ?? "general", options?.contextNote ?? ""),
    `- ${angleLines.intro}`,
    "- Do not open with 'I hope this email finds you well', a vague 'I wanted to reach out', or 'I came across'. (Exception: the factual routed form 'I recently reached out to {named person}…' above, when that context is supplied.)",
    `- PART 2 — WHO I AM (exactly 2 sentences): "I'm {candidate's full name}, a {current role} currently working with {current employer, with its descriptor like 'a UK-based PropTech startup' ONLY when the resume supports country/industry}." Then: "I have hands-on experience {doing the core work this role needs — building and shipping production applications, running/designing/delivering/analysing/supporting as the resume fits} using {3-6 technologies, tools or methods from the resume, strongest match to THIS role first}." ${angleLines.who} Never list a technology the resume does not support, and never repeat the job title twice in one sentence.`,
    `- PART 3 — MY EXPERIENCE INCLUDES (one prose paragraph, 2-3 sentences, NO bullets): begin the paragraph with the sentence lead-in "My experience includes" followed by 3-4 concrete gerund phrases separated by commas and a final "and", each phrase naming real resume-backed work mapped to THIS role — the sample shape is: designing backend systems, building data-intensive workflows, integrating AI/LLM-powered features using Claude, Gemini, and OpenAI APIs, and taking features from development to production. Use MAGNITUDES, not abstractions: every phrase needs a concrete noun (system, product, workflow, surface) and, where the resume supports it, a technology or an outcome/metric; add ONE short second sentence only when a quantified resume outcome strengthens this exact match. ${angleLines.experience} Drop every resume area this role does not need — relevance impresses, completeness bores. "My experience includes" is a sentence lead-in inside the paragraph, NEVER a standalone heading line and NEVER followed by a bullet list.`,
    ...(personaLines?.proof ? [`- ${personaLines.proof}`] : []),
    `- PART 4 — WHAT I WANT (1-2 sentences, final paragraph before the resume note): ${angleLines.want} One clear, low-pressure ask only — never stack two asks, restate interest twice, or write 'I would love to explore opportunities'.`,
    "COMPANY CONTEXT IS OPTIONAL: when the supplied company facts are thin or empty, write the strongest email the role and resume support without company context. Never fill that gap with generic flattery, and never borrow facts or a domain from a same-name company.",
    "- HARD NO: no bullet or numbered lists, no standalone `My experience includes:` heading, no separate ownership/working-style paragraph, no separate remote-work sentence, no self-praise or hype adjectives ('passionate', 'excited', 'leverage', 'robust', 'seamless'), no emojis or markdown.",
    "- Location/remote: the candidate works remotely — NEVER name a home city for the candidate (see the LOCATION RULE above; an employer's city in the resume is not the candidate's home). Omit location/remote entirely unless it is genuinely relevant; if needed, fold one short natural clause into the intro or ask, never a standalone 'I work remotely.' sentence.",
    "- Do NOT put link or contact lines anywhere in the body — they belong only in the sign-off block at the very end.",
    "- One natural sentence saying the resume is attached (the sample form: 'I've attached my resume for your consideration.').",
    `- Exactly \`${thanksLine}\` on its own line immediately before the sign-off (no name after it for generic mailboxes).`,
    "- Sign off exactly as separate lines: `Best regards,` then the candidate's full name on its own line, the current role on its own line, then `Email: ...`, `Phone: ...`, and EVERY supplied link line (GitHub, LinkedIn, Portfolio, Website, Twitter, Blog, Medium, Dev.to, Dribbble, Behance, CodePen, Stack Overflow, Kaggle, LeetCode, Facebook, Instagram, YouTube) using ONLY the supplied candidate contact values, character-for-character (omit a line only when its value is empty — never drop a supplied link). The signature, with links LAST, is the final block of the email. Never put the name or role on the same line as `Best regards,`.",
    "FORMAT (raw, hand-written): greeting on its own line, blank line, Part 1 intro paragraph, blank line, Part 2 who-I-am paragraph, blank line, Part 3 experience paragraph, blank line, Part 4 what-I-want paragraph, blank line, resume sentence, thanks line, blank line, sign-off block. Five short prose paragraphs total; never collapse them together, never add bullets or section labels.",
    "Aim for 130-185 words before the sign-off (the sample is ~140). Never exceed 210 words before the sign-off. No emojis, no markdown headings, no bold, no tables."
  ];
}

export async function generateOutreachEmail(input: {
  userId: string;
  leadId: string;
  contactId: string;
  modelId: string;
  /** Extra, user-supplied context (e.g. a pasted post) that shapes the email. */
  intent?: string;
  /** Verbatim source the writer may quote facts from (never invent beyond it). */
  sourceNote?: string;
  /** User-supplied intro context (e.g. "I contacted Laura Beatty; her auto-reply asked me to write to you") used for the opening paragraph. */
  contextNote?: string;
  /** User override for who the recipient is (e.g. "founder", "engineer", "recruiter"). Auto-detected from their title when omitted. */
  recipientType?: string | null;
  /** "quick" writes a short human reply to a pasted post; "quick-hiring" writes a clean structured application reply to a hiring post. */
  style?: "standard" | "quick" | "quick-hiring";
}): Promise<EmailDraft> {
  const [resume, lead, contact, research] = await Promise.all([
    prisma.resume.findUnique({ where: { userId: input.userId } }),
    retryDbRead(() => prisma.companyLead.findFirst({ where: { id: input.leadId, userId: input.userId } })),
    retryDbRead(() => prisma.contact.findFirst({ where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId } })),
    getResearchContext(input.userId, input.leadId)
  ]);
  if (!resume) throw new Error("Upload a resume before writing an outreach email.");
  if (!lead) throw new Error("Company not found.");
  if (!contact) throw new Error("Contact not found for this company.");

  const profile = resume.profile as unknown as ResumeProfile;
  const links = extractResumeLinks(profile, resume.chunks);
  const contactInfo = extractResumeContact(profile, resume.chunks);
  const rawEvidence = Array.isArray(lead.evidence)
    ? (lead.evidence as Array<{ title?: string; url?: string; content?: string }>)
    : [];
  const resumeExcerpt = Array.isArray(resume.chunks) && typeof resume.chunks[0] === "string"
    ? resume.chunks[0].slice(0, 6_000)
    : profile.summary;
  const employerCities = employerLocationCities(resumeExcerpt, profile.location);
  const locationRule = employerCityRule(employerCities);
  const quickStyle = input.style === "quick" || input.style === "quick-hiring";
  const hiringStyle = input.style === "quick-hiring";
  const postText = input.sourceNote?.trim() || "";
  const postMentionsRemote = /\b(?:remote|remotely|work\s+from\s+home|wfh|remote-first|remote-friendly|work\s+from\s+anywhere)\b/i.test(postText);
  const postRejectsRemote = /\b(?:no\s+remote|not\s+remote|remote\s+is\s+not|onsite\s+only|on-site\s+only|in-office\s+only)\b/i.test(postText);
  const postAllowsRemote = postMentionsRemote && !postRejectsRemote;
  const quickOpeningAngle = quickStyle
    ? QUICK_OPENING_ANGLES[Math.floor(Math.random() * QUICK_OPENING_ANGLES.length)]!
    : "";
  const quickAskStyle = quickStyle
    ? QUICK_ASK_STYLES[Math.floor(Math.random() * QUICK_ASK_STYLES.length)]!
    : "";
  const quickLocationInstruction = quickStyle
    ? [
        locationRule,
        postAllowsRemote
          ? "REMOTE IN THIS POST: the post mentions remote work, so you may include ONE short, natural sentence about working remotely and overlapping with the team; fold it into the ask or second paragraph. Never name a home city and never use the canned sentence 'I work remotely and would be happy to discuss whether remote collaboration could work.'"
          : "DO NOT mention remote work, relocation or location at all — this post never raises it. Never write a generic 'I work remotely' sentence and never name a home city."
      ].filter(Boolean).join(" ")
    : locationRule;
  const profileLocationForPrompt = employerCities.some(
    (entry) => profile.location?.toLowerCase().includes(entry.city.toLowerCase())
  )
    ? `Works remotely (resume employer location ${employerCities.map((e) => e.country ? `${e.city}, ${e.country}` : e.city).join("; ")} is the employer's location, NOT the candidate's home)`
    : profile.location;
  const sourceData = typeof contact.sourceData === "object" && contact.sourceData !== null && !Array.isArray(contact.sourceData)
    ? contact.sourceData as Record<string, unknown>
    : {};
  const contactReason = typeof sourceData.reason === "string" ? sourceData.reason : "";
  const contactSocialsSource = contactSocialsSourceOf(contact);
  const contactSocials = {
    websiteUrl: contactSocialsSource?.websiteUrl ?? null,
    githubUrl: contactSocialsSource?.githubUrl ?? null,
    linkedinUrl: contactSocialsSource?.linkedinUrl ?? null,
    twitterUrl: contactSocialsSource?.twitterUrl ?? null,
    facebookUrl: contactSocialsSource?.facebookUrl ?? null
  };
  const position = contact.position ?? "";
  // Greeting identity: a real person gets "Hi {first name},"; a generic
  // mailbox (contact@/careers@/hr@…) gets a plain "Hello," — never the
  // local-part word dressed up as a name ("Hi Contact,").
  const usableFirstName = recipientFirstName(contact.fullName);
  const greetingLine = usableFirstName ? `Hi ${usableFirstName},` : "Hello,";
  const thanksLine = usableFirstName ? `Thanks for your time, ${usableFirstName}.` : "Thanks for your time.";
  const recipientDisplayName = usableFirstName ? contact.fullName : "the hiring team";
  const hasNamedCompany = lead.name.trim() !== NO_COMPANY_NAME;
  // Company identity is the stored website domain, unless the recipient's own
  // address is on a domain that names this company — then that address wins
  // (a stale research website must not turn taurgo.in into taurgo.com).
  const emailDomain = companyDomainFromEmail(contact.email);
  const leadDomain = lead.website ? registrableDomain(lead.website) : null;
  const recipientDomain = hasNamedCompany && emailDomain && domainNameMatchesCompany(emailDomain, lead.name)
    ? emailDomain
    : leadDomain;
  // If the recipient's own domain names this company but the stored website is
  // a different domain, the stored description and evidence belong to a
  // same-name company elsewhere. Drop them: no company context is better than
  // the wrong company, so the email relies on the post and resume only.
  const identityMismatch = Boolean(
    recipientDomain && leadDomain && recipientDomain !== leadDomain && emailDomain === recipientDomain
  );
  const canUseCompanyFacts = hasNamedCompany && !identityMismatch;
  const companyFacts = canUseCompanyFacts
    ? {
        description: lead.description,
        industry: lead.industry,
        location: lead.location,
        teamSize: lead.teamSize,
        remoteFriendly: lead.remoteFriendly,
        fitReason: lead.fitReason
      }
    : { description: null, industry: null, location: null, teamSize: null, remoteFriendly: null, fitReason: null };
  const evidence = rawEvidence
    .filter((item) => canUseCompanyFacts
      ? true
      : identityMismatch && Boolean(item.url && registrableDomain(item.url) === recipientDomain))
    .slice(0, 4);
  const companyForPrompt = {
    name: hasNamedCompany ? lead.name : "",
    website: identityMismatch && recipientDomain ? `https://${recipientDomain}` : (canUseCompanyFacts ? lead.website : null),
    domain: recipientDomain,
    ...companyFacts,
    evidence
  };
  const personaResolution = resolveRecipientPersona(position, input.recipientType);
  const persona = personaResolution.persona;
  const roleType = persona === "engineer"
    ? "individual contributor engineer (peer — likely NOT HR or a hiring manager)"
    : persona === "founding_engineer"
      ? "founding/early engineer (peer builder, zero-to-one)"
      : persona === "engineering_leader"
        ? "engineering leader"
        : persona === "founder"
          ? "founder or senior executive"
          : persona === "recruiter"
            ? "recruiter / HR / talent"
            : persona === "product"
              ? "product leader"
              : persona === "design"
                ? "designer / design leader"
                : persona === "operations"
                  ? "operations lead"
                  : persona === "marketing"
                    ? "marketing / growth lead"
                    : persona === "sales"
                      ? "sales / customer success lead"
                      : "general contact (may not be HR or the hiring manager)";
  const variationSeed = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const userIntent = input.intent?.trim() || research.prompt || "Reach out about a relevant role or conversation.";
  const sourceNoteLine = input.sourceNote?.trim()
    ? `Source note supplied by the user (these facts are allowed; nothing beyond them):\n${input.sourceNote.trim()}`
    : "";

  const quickBodyInstructions = [
    "EMAIL BODY — plain text, no markdown formatting, no placeholders. SHORT, HUMAN, ONE-TO-ONE:",
    `- Begin with exactly \`${greetingLine}\` on its own line${usableFirstName ? "" : " (the address is a generic mailbox like contact@ — never turn the local-part word into a name)"}.`,
    "- Write 3-4 short paragraphs separated by blank lines, 1-2 sentences each. Aim for 70-115 words before the resume/thanks lines; never exceed 140 words before the sign-off.",
    `- OPENING (1-2 sentences) — this is the whole game. Use this angle: ${quickOpeningAngle} The FIRST sentence must name the company or the exact role from the post AND one concrete detail from the post (their product, problem, domain or must-have requirement — use the post's own words), then immediately prove you've done something very close with ONE concrete resume result (a named project, system, technology or outcome). A generic resume-summary first sentence that could go to any company is a failure. No warm-up, no 'I saw your post', no 'caught my eye', no generic restating of the post.`,
    "- SECOND PARAGRAPH (optional, 1-2 sentences, only if it adds something new): one more resume proof that maps to another requirement in the post, or one line of relevant current-role context. Drop every resume item that is irrelevant to this post; never dump the resume.",
    `- ASK (one sentence, one ask only): low-pressure and specific, in the spirit of: "${quickAskStyle}" Tie it to the role or company (a short call or offering to walk through the most relevant work). No 'I would love to explore opportunities', no second ask, no restated interest.`,
    "- Do NOT write a separate company-flattery paragraph. Fold ONE evidence-backed company detail into the opening only if it genuinely fits; if company facts are thin, rely on the post and resume.",
    "- HARD NO: no `My experience includes:` section, no bullet or numbered lists, no resume snapshot, no generic capability claims ('strong full-stack skills'), no self-praise, no two asks.",
    quickLocationInstruction,
    "- Do NOT put link or contact lines anywhere in the body — they belong only in the sign-off block below.",
    "- One natural sentence saying the resume is attached.",
    `- Exactly \`${thanksLine}\` on its own line immediately before the sign-off (no name after it for generic mailboxes).`,
    "- Sign off exactly as separate lines: `Best regards,` then the candidate's full name on its own line, the current role on its own line, then `Email: ...`, `Phone: ...`, and EVERY supplied link line (GitHub, LinkedIn, Portfolio, Website, Twitter, Blog, Medium, Dev.to, Dribbble, Behance, CodePen, Stack Overflow, Kaggle, LeetCode, Facebook, Instagram, YouTube) using ONLY the supplied candidate contact values, character-for-character (omit a line only when its value is empty — never drop a supplied link). Never put the name or role on the same line as `Best regards,`.",
    "FORMAT (raw, hand-written): real blank lines between paragraphs; resume sentence, thanks line and sign-off each on their own lines. No emojis, no markdown headings, no bold, no tables, no bullets."
  ];
  const quickHiringBodyInstructions = [
    "EMAIL BODY — plain text, no markdown, no emojis, no placeholders. A SHORT, CLEAN, STRUCTURED application reply to a HIRING POST (follow the post's structured job-advert style, but plain text and no emojis):",
    `- Begin with exactly \`${greetingLine}\` on its own line${usableFirstName ? "" : " (the address is a generic mailbox like support@ — never turn the local-part word into a name)"}.`,
    "- OPENING (1-2 sentences): name the exact role and company from the post, then immediately attach the candidate's strongest resume proof that maps to the post's core requirement (a named project/employer, technology and outcome when the resume gives one). Never open with a generic capability summary like 'bringing hands-on experience building scalable web applications' — the opening must contain a concrete resume fact (named project/employer, technology, metric or outcome). No warm-up, no 'I saw your post', no generic restating of the post.",
    "- Then the plain label line `Why I fit:` on its own line, followed directly (no blank line) by 3-4 short bullets (3 is fine when a fourth would be a weak fit), each starting `- ` and each on its own line. Every bullet maps ONE concrete requirement, responsibility or preferred-stack item from THIS post to a specific resume proof (what the candidate built + technology + outcome when known). Strongest first, most relevant to the post's core requirements. Drop resume content irrelevant to this post and drop tangentially relevant items; no generic capability claims ('strong full-stack skills', 'passionate'), no self-praise, no invented metrics.",
    "- Then ONE plain line `Relevant stack: ...` listing comma-separated technologies that appear in BOTH the post and the candidate's resume/profile (up to 10; exact names from the post/resume). Omit this line entirely if fewer than 3 technologies overlap. Never list a technology the resume does not support.",
    "- CLOSING (1-2 sentences): ONE low-pressure next step tied to this role/company (e.g. offering a short call or to walk through the most relevant work) plus ONE natural sentence saying the resume is attached.",
    "- HARD NO: no `My experience includes:` block, no numbered lists, no emojis, no markdown headings or bold, no resume dump, no separate company-flattery paragraph, no generic capability claims, no second ask, no restated interest.",
    quickLocationInstruction,
    "- Do NOT put link or contact lines anywhere in the body — they belong only in the sign-off block below.",
    `- Exactly \`${thanksLine}\` on its own line immediately before the sign-off (no name after it for generic mailboxes).`,
    "- Sign off exactly as separate lines: `Best regards,` then the candidate's full name on its own line, the current role on its own line, then `Email: ...`, `Phone: ...`, and EVERY supplied link line (GitHub, LinkedIn, Portfolio, Website, Twitter, Blog, Medium, Dev.to, Dribbble, Behance, CodePen, Stack Overflow, Kaggle, LeetCode, Facebook, Instagram, YouTube) using ONLY the supplied candidate contact values, character-for-character (omit a line only when its value is empty — never drop a supplied link). Never put the name or role on the same line as `Best regards,`.",
    "FORMAT (raw, hand-written): real blank lines BETWEEN sections (after the greeting, after the opening, after the bullets, after the stack line, after the closing); `Why I fit:` sits directly above its bullets with NO blank line between the heading and the first bullet; one bullet per line; NO blank lines between bullets; `Relevant stack:` is one plain line; closing sentences, thanks line and sign-off each clear. Never collapse the body into one paragraph or put bullets inline."
  ];
  const draftContextNote = input.contextNote?.trim() || "";
  const standardBodyInstructions = buildStandardBodyInstructions(greetingLine, thanksLine, usableFirstName, {
    angle: quickStyle ? undefined : recipientEmailAngle(position),
    persona,
    contextKind: quickStyle ? undefined : classifyEmailContext(draftContextNote, contactReason, userIntent, lead.fitReason ?? ""),
    contextNote: draftContextNote
  });
  const coverInstructions = quickStyle
    ? ["COVER LETTER: set coverLetter to an empty string \"\" — Quick Send sends only the short email, no cover letter."]
    : [
        "COVER LETTER — plain text, more formal than the email, 260-380 words:",
        `- Greeting: \`Dear ${usableFirstName ? contact.fullName : "Hiring Team"},\``,
        "- 3-4 paragraphs covering the role/company the candidate is pursuing, a concise professional summary, 2-3 strongest evidence-backed achievements, why this role and company specifically (grounded in the post; omit invented company facts), and a closing ask that notes the attachments.",
        "- Finish with `Sincerely,` then the candidate's full name, current role, and Email/Phone plus EVERY supplied link line (GitHub, LinkedIn, Portfolio, Website, Twitter, Blog, Medium, Dev.to, Dribbble, Behance, CodePen, Stack Overflow, Kaggle, LeetCode, Facebook, Instagram, YouTube — only for supplied values, never drop one).",
        "- It must be a complete, ready-to-send attachment, not a copy of the email body."
      ];

  const model = createEmailDraftModel(input.modelId);
  const draft = await model.invoke([
    "You are a sharp, emotionally intelligent writer who also happens to be a senior engineer. You write one-to-one cold emails that get replies because they feel like a real person did ten minutes of homework — not like a cover letter, a template, or an AI assistant.",
    ...(hiringStyle
      ? [
          "QUICK SEND HIRING MODE (critical): this is a clean structured reply to a HIRING POST. Use the format: greeting, short opening naming the role and company plus a concrete resume proof (never a generic 'bringing hands-on experience…' summary), a `Why I fit:` section with 3-4 tight resume-backed `- ` bullets mapped to the post's requirements, one `Relevant stack:` line listing only technologies present in BOTH the post and the resume, a short low-pressure next step and resume-attached sentence. Plain text, no emojis, no markdown headings/bold, no numbered lists.",
          "QUICK-SEND BANNED PHRASES (never use): 'I saw your post', 'caught my eye', 'I'd love to', 'I would love to', 'lines up closely', 'bringing hands-on experience building scalable web applications', 'I work remotely and would be happy to discuss whether remote collaboration could work', 'I work remotely and would be glad to talk about how I can fit into your setup'."
        ]
      : quickStyle
        ? [
            "QUICK SEND MODE (critical): this is a short, human reply to a specific post the recipient published or shared. It must read like a sharp person typing a genuinely relevant note — 3-4 short paragraphs of plain prose, under 20 seconds to read, no template sections, no bullet list.",
            "QUICK-SEND BANNED PHRASES (never use): 'I saw your post', 'caught my eye', 'I'd love to', 'I would love to', 'lines up closely', 'I work remotely and would be happy to discuss whether remote collaboration could work', 'I work remotely and would be glad to talk about how I can fit into your setup'."
          ]
        : []),
    "Write in the candidate's first-person voice. Every response must be unique: derive the hook, the examples, the structure and the wording from this exact person, this exact company, this exact post and this exact resume. Never produce generic template copy.",
    "Ground every claim in the supplied resume/profile. Never invent employers, titles, dates, metrics, technologies, mutual connections, or company facts. If a metric is not in the resume, do not add one.",
    "CONTEXT PRIORITY (critical): the post/company context says WHAT they need; the RESUME is the proof of why this candidate. Build the email resume-first: map the single strongest requirement in the post to specific resume evidence (a named project, system, technology or outcome), and lead with that proof. Never paraphrase the post or company description as filler, and never make generic capability claims the resume does not substantiate. Relevance beats completeness — if a resume area is irrelevant to this post, drop it.",
    "SHOW, DON'T TELL: every claim needs a concrete noun (a system, product, database, workflow, number) and an active verb. One specific proof beats three adjectives. Delete self-praise such as 'passionate', 'excited', 'strong', 'proven', 'robust', 'seamless' and 'dynamic'.",
    "WRITE IT THE WAY YOU'D SAY IT: 'I built the billing flow that cut failed payments' beats 'Responsible for the development of billing functionality'. Active voice, real nouns, contractions where natural (I've, I'm, that's). Never open consecutive bullets with the same verb, and never repeat the recipient's name beyond the greeting.",
    "HUMAN TEST: read the email aloud. Would a busy founder believe a real engineer typed it in ten minutes between meetings? If a sentence sounds like a cover letter, a LinkedIn bio, a marketing page or ChatGPT wrote it, rewrite it in plainer, warmer words.",
    "BANNED (never use): 'I hope this email finds you well', 'I hope you are doing well', 'I wanted to reach out', 'I am reaching out because', 'I came across', 'I am excited/thrilled/passionate', 'leverage', 'synergy', 'spearheaded', 'cutting-edge', 'robust', 'seamless', 'dynamic', 'proven track record', 'at the intersection of', 'aligns perfectly', 'resonates', 'delve', 'elevate', 'unlock', 'game-changer', 'circle back', 'touch base'. Also avoid 'just' as a softener and exclamation marks.",
    "SPECIFICITY TEST: every paragraph must contain a detail that could only be true for this person, this company, this post or this resume. If a sentence could be pasted into an email to any other company unchanged, delete it.",
    "VARY THE MUSIC: mix short and medium sentences; avoid three parallel clauses in a row, stacked adjectives and repeated sentence openings. One idea per sentence.",
    "Company facts must come only from the supplied company description, fitReason and evidence excerpts. Do not assert funding, headcount, customers, roadmap or recent news unless the evidence states it.",
    "COMPANY IDENTITY: a company is its name AND its exact website domain. Many unrelated companies share a name on different domains/TLDs (for example one on .in and another on .com); they are different companies. Never mention, link or imply a domain other than the supplied company website and the candidate's own links. Never swap one TLD for another, and if the supplied evidence is thin, write from the post and resume instead of guessing a website.",
    quickLocationInstruction,
    "Adapt to the recipient's actual role and never guess them into HR/hiring: recruiters care about role fit, availability and process; founders/co-founders care about end-to-end ownership and what the candidate can build; founding engineers care about zero-to-one end-to-end shipping; senior/IC engineers are peers, not HR — never ask them to hire, ask for perspective or a pointer to the right hiring contact; engineering leaders care about systems, reliability and delivery; product leaders care about product and user impact; operations care about workflows and automation; marketing and sales care about growth, adoption and revenue.",
    `RECIPIENT PERSONA (${personaResolution.label}, ${personaResolution.source === "user" ? "user-selected" : "detected from their title"}): ${recipientPersonaGuidance(persona)} Use the person's actual title and team when supplied; never invent familiarity, never address a non-HR person as HR/recruiting, and never imply an IC engineer owns hiring.`,
    persona === "engineer"
      ? "CRITICAL PEER RULE: this recipient is an individual contributor/senior engineer, NOT a recruiter or hiring manager. Do NOT write 'your hiring team', do NOT thank them for reviewing the application, and do NOT ask them to hire, interview or consider you. Ask for their perspective on the team or a pointer to the person who owns hiring."
      : "",
    "PROOF OF WORK: back the core claim with one concrete resume-backed artifact — shipped product, named system, measurable outcome or live link already supplied in the candidate's profile/signature. Never invent metrics, links or proof.",
    "",
    ...(hiringStyle ? quickHiringBodyInstructions : quickStyle ? quickBodyInstructions : standardBodyInstructions),
    "",
    SUBJECT_RULES,
    "",
    ...coverInstructions,
    "",
    `FOLLOW-UP — plain text, completely different wording from the email above:\n${FOLLOW_UP_STYLE_RULES}\nFOLLOW-UP SUBJECT: reply to the main subject — \`Re: {main subject}\` (or a slightly tightened version of it). Never write a new pitch, a generic "Following up" line, or more than 8 words.`,
    "",
    `Variation id (use it only to vary phrasing; never print it): ${variationSeed}`,
    `Candidate profile: ${JSON.stringify({
      fullName: profile.fullName,
      headline: profile.headline,
      currentRole: contactInfo.currentRole,
      email: contactInfo.email,
      phone: contactInfo.phone,
      summary: profile.summary,
      skills: profile.skills.slice(0, 20),
      roles: profile.roles,
      achievements: profile.achievements,
      projects: profile.projects,
      yearsExperience: profile.yearsExperience,
      location: profileLocationForPrompt
    })}`,
    `Candidate contact details for the sign-off (use exactly these values): ${JSON.stringify({ email: contactInfo.email, phone: contactInfo.phone, currentRole: contactInfo.currentRole, links })}`,
    `Resume excerpt (source of truth for achievements and wording): ${resumeExcerpt}`,
    `Company: ${JSON.stringify(companyForPrompt)}`,
    `Person being emailed: ${JSON.stringify({
      fullName: recipientDisplayName,
      firstName: usableFirstName ?? "",
      greeting: greetingLine,
      position,
      roleType,
      recipientPersona: personaResolution,
      reason: contactReason,
      socials: {
        portfolio: contactSocials.websiteUrl ?? null,
        github: contactSocials.githubUrl ?? null,
        linkedin: contactSocials.linkedinUrl ?? null,
        twitter: contactSocials.twitterUrl ?? null,
        facebook: contactSocials.facebookUrl ?? null
      }
    })}`,
    `User's search intent: ${userIntent}`,
    "Return JSON with subject, body, coverLetter, followUpSubject and followUpBody."
  ].join("\n\n"));

  // Two senior-editor review passes before the draft is shown: facts,
  // location (remote, never the employer's city), links exactly once,
  // sign-off, company-specificity, follow-up brevity and word ceiling.
  const sourceOfTruth = [
    `Candidate profile: ${JSON.stringify({
      fullName: profile.fullName,
      headline: profile.headline,
      summary: profile.summary,
      skills: profile.skills.slice(0, 20),
      roles: profile.roles,
      achievements: profile.achievements,
      projects: profile.projects,
      yearsExperience: profile.yearsExperience,
      location: profileLocationForPrompt
    })}`,
    `Candidate contact block for the sign-off (Email/Phone/GitHub/LinkedIn/Portfolio — each exactly once, only in the signature): ${JSON.stringify({ email: contactInfo.email, phone: contactInfo.phone, links })}`,
    `Resume excerpt (source of truth):\n${resumeExcerpt}`,
    `Company: ${JSON.stringify(companyForPrompt)}`,
    `Person being emailed: ${JSON.stringify({
      fullName: recipientDisplayName,
      firstName: usableFirstName ?? "",
      greeting: greetingLine,
      position,
      roleType,
      recipientPersona: personaResolution,
      reason: contactReason
    })}`,
    `RECIPIENT PERSONA RULE (${personaResolution.label}): ${recipientPersonaGuidance(persona)}${
      persona === "engineer"
        ? " This person is a peer/IC engineer, NOT HR or a hiring manager — never ask them to hire you and never write 'your hiring team'; ask for perspective or a pointer."
        : ""
    }`,
    `User's search intent: ${userIntent}`,
    ...(sourceNoteLine ? [sourceNoteLine] : []),
    ...(draftContextNote
      ? [`User-supplied intro context (these facts are allowed in the opening paragraph and must NOT be deleted as invented):\n${draftContextNote}`]
      : [])
  ].join("\n\n");
  let reviewed = await runReviewPasses(model as unknown as StructuredDraftModel, {
    mode: "draft",
    employerCities,
    firstName: usableFirstName,
    persona,
    style: hiringStyle ? "quick-hiring" : quickStyle ? "quick" : "standard",
    maxBodyWords: quickStyle ? undefined : 280,
    maxContentWords: hiringStyle ? 190 : quickStyle ? 140 : undefined,
    postAllowsRemote,
    current: {
      subject: draft.subject ?? "",
      body: draft.body ?? "",
      coverLetter: draft.coverLetter?.trim() || draft.body || "",
      followUpSubject: draft.followUpSubject ?? "",
      followUpBody: draft.followUpBody ?? ""
    },
    sourceOfTruth
  });

  // Quick Send safeguard: if the reviewed opening is a generic resume summary
  // that never names the company/role from the post, run one focused pass to
  // anchor it in this exact post and a concrete resume proof.
  if (quickStyle && !quickOpeningHasPostAnchor(reviewed.body, companyForPrompt.name, position)) {
    try {
      const tailoredInstructions = hiringStyle
        ? [
            "You are finalizing a clean structured Quick Send application reply to a specific HIRING POST. Fix ONE thing: the opening must be unmistakably about THIS post and this candidate.",
            "In the OPENING (1-2 sentences), name the exact role or company from the post and a concrete post detail, then immediately tie it to one concrete resume proof from SOURCE OF TRUTH. Never invent experience.",
            "Keep the clean structured hiring format: greeting, opening, `Why I fit:` directly above 3-4 one-line `- ` bullets (each mapping a post requirement to a resume proof), optional `Relevant stack:` line listing only technologies in both the post and resume (omit if fewer than 3 overlap), one low-pressure next step plus one attached-resume sentence, thanks line and exact sign-off/link lines. Plain text, no emojis, no markdown, no numbered lists, no `My experience includes:` block. At most 190 words before the sign-off (ideal 100-160).",
            "Preserve the subject in substance (improve it only if vague), the follow-up in substance, the resume sentence, the thanks line and the exact sign-off/contact/link lines. Leave coverLetter as an empty string."
          ]
        : [
            "You are finalizing a SHORT Quick Send reply to a specific pasted post. Fix ONE thing: the opening must be unmistakably about THIS post and this candidate.",
            "In the FIRST paragraph, name the company or exact role from the post AND one concrete detail from the post (their product, problem, domain or a must-have requirement — use the post's own words), then immediately tie it to one concrete resume proof (named project, employer, technology or outcome from SOURCE OF TRUTH). Never invent experience. A generic resume-summary opening that could be sent to any company is a failure.",
            "Keep every other rule: 70-115 words before the resume/thanks lines and never over 140; 3-4 short prose paragraphs; no bullets and no `My experience includes:` block; one low-pressure ask only; no generic remote sentence unless the post mentions remote work; no banned phrases ('caught my eye', 'I saw your post', 'I'd love to', 'lines up closely'); plain hand-written text.",
            "Preserve the subject in substance (improve it only if vague), the follow-up in substance, the resume sentence, the thanks line and the exact sign-off/contact/link lines. Leave coverLetter as an empty string."
          ];
      const tailored = await model.invoke([
        ...tailoredInstructions,
        `SOURCE OF TRUTH:\n${sourceOfTruth}`,
        `CURRENT DRAFT:\n${JSON.stringify(reviewed)}`,
        "Return JSON with subject, body, coverLetter, followUpSubject and followUpBody."
      ].join("\n\n"));
      if (tailored?.body?.trim()) {
        reviewed = {
          subject: tailored.subject?.trim() || reviewed.subject,
          body: tailored.body.trim(),
          coverLetter: "",
          followUpSubject: tailored.followUpSubject?.trim() || reviewed.followUpSubject,
          followUpBody: tailored.followUpBody?.trim() || reviewed.followUpBody
        };
      }
    } catch {
      // Keep the reviewed draft; post-processing still guarantees format/signature.
    }
  }

  const subjectFixed = await ensureSubjectQuality(model as unknown as StructuredDraftModel, reviewed, {
    target: { name: companyForPrompt.name, industry: companyFacts.industry, description: companyFacts.description },
    personLine: companyForPrompt.name
      ? `Person being emailed: ${recipientDisplayName} (${position || "senior team member"}) at ${companyForPrompt.name}. Recipient greeting: ${greetingLine}`
      : `Person being emailed: ${recipientDisplayName} (${position || "senior team member"}). Recipient greeting: ${greetingLine}`,
    candidateLine: `Candidate: ${profile.fullName} — ${profile.headline}; roles: ${(profile.roles ?? []).join(", ")}; search intent: ${userIntent.slice(0, 700)}`
  });

  // Deterministic guard for the highest-risk identity error: no draft may
  // mention a sibling domain of the company (taurgo.com when the recipient is
  // at taurgo.in). Same-core TLD swaps are always a different company.
  const clean = (value: string) => replaceSiblingDomains(value, recipientDomain);
  // Quick Send: never leave an unsolicited remote note in a post that never
  // mentions remote work (models slip into one canned line otherwise).
  const reviewedBody = quickStyle && !postAllowsRemote
    ? stripUnsolicitedRemoteNote(reviewed.body)
    : reviewed.body;
  const preparedBody = hiringStyle
    ? filterRelevantStackLine(prepareStructuredHiringBody(reviewedBody), postText)
    : reviewedBody;

  return {
    subject: clean(subjectFixed.subject),
    body: clean(formatRawEmailBody(
      ensureResumeAndThanks(
        normalizeSignatureBlock(
          ensureLinkLines(fixCandidateEmployerCity(preparedBody, employerCities), []),
          profile.fullName,
          contactInfo.currentRole,
          { email: contactInfo.email, phone: contactInfo.phone, links: resumeSignatureLinks(contactInfo.links) }
        ),
        { firstName: usableFirstName ?? "", mode: "draft" }
      ),
      { greeting: greetingLine, thanksLine }
    )),
    coverLetter: quickStyle
      ? ""
      : clean(ensureLinkLines(fixCandidateEmployerCity(reviewed.coverLetter?.trim() || reviewed.body, employerCities), [])),
    followUpSubject: clean(normalizeFollowUpSubject(reviewed.followUpSubject, subjectFixed.subject)),
    // Hard length guard: a generated follow-up is never sent long.
    followUpBody: clean(shortenFollowUpBody(
      fixCandidateEmployerCity(reviewed.followUpBody, employerCities),
      usableFirstName ?? ""
    ))
  };
}

export const MAX_POLISH_INSTRUCTIONS_LENGTH = 1_000;

/** Trim and bound user-written polish instructions before prompting. */
export function normalizePolishInstructions(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, MAX_POLISH_INSTRUCTIONS_LENGTH);
}

/**
 * Prompt block for user-requested polish changes. These instructions are
 * intentionally high priority so the two review passes apply them instead of
 * reverting the draft to the generic polish behavior.
 */
export function polishInstructionsPrompt(value: string | null | undefined): string {
  const instructions = normalizePolishInstructions(value);
  if (!instructions) return "";
  return [
    "USER-REQUESTED CHANGES (apply these to the final result; highest priority after factual truth):",
    instructions,
    "Apply every requested change to the subject, body and follow-up wherever relevant. Where these requests conflict with the default polish preservation, tone, length, layout or style preferences, the user's request wins. Facts the user states in these requested changes — for example a person they already contacted, an automatic reply that directed them to this recipient, a referral, or the exact role/company they mean — are user-supplied facts: work them into the email in clean wording exactly as described. Beyond what the user states, still never invent employers, metrics, technologies, dates or URLs; always keep the supplied contact/link lines and the full sign-off (the app restores them). The resume note and thanks line may be adjusted or omitted only when the user explicitly asks."
  ].join("\n");
}

export type PolishTone = "warm" | "professional" | "concise" | "direct";
export type PolishLength = "keep" | "shorter" | "much-shorter";

const polishToneInstructions: Record<PolishTone, string> = {
  warm: "Warm and friendly: human, appreciative, lightly conversational. Keep it professional, never chummy or overly familiar.",
  professional: "Professional and polished: measured, credible, formal enough for a first email to a senior leader. No slang, no hype.",
  concise: "Concise and direct: short sentences, no filler, every line earns its place. Respectful but efficient with the reader's time.",
  direct: "Founder-direct: plainspoken and confident, leads with relevance and a clear ask. Still polite — no pressure tactics."
};

function polishLengthInstruction(length: PolishLength, originalWords: number, targetWords: number, maxBodyWords: number) {
  if (length === "keep") {
    return `Keep roughly the same length as the original: it is ${originalWords} words — stay between ${Math.round(originalWords * 0.9)} and ${maxBodyWords} words.`;
  }
  if (length === "shorter") {
    return `Shorten by about 25 percent: from ${originalWords} words to about ${targetWords} words, and never exceed ${maxBodyWords} words. Count your words as you write. Cut filler, shorten sentences and merge overlapping bullets — while keeping every concrete fact, every link line and the full sign-off.`;
  }
  return `Shorten by about 40 percent: from ${originalWords} words to about ${targetWords} words, and never exceed ${maxBodyWords} words. Count your words as you write. Keep only the strongest proof points, the company hook, every link line and the ask; merge bullets and cut whole low-value sentences rather than trimming a few words here and there.`;
}

/**
 * Polish (not regenerate) an existing draft the user may have hand-edited.
 * Preservation is the point: facts, links, sign-off and personalisation from
 * the supplied copy are kept verbatim in substance; only wording, flow and
 * the requested tone/length change. The client keeps a snapshot so the user
 * can undo if they prefer their own version.
 */
export async function polishOutreachEmail(input: {
  userId: string;
  leadId: string;
  contactId: string;
  modelId: string;
  subject: string;
  body: string;
  followUpSubject?: string;
  followUpBody?: string;
  tone: PolishTone;
  length: PolishLength;
  /** Optional user-written changes to apply during polish. */
  instructions?: string;
  /** Optional persona override; auto-detected from the contact's title when omitted. */
  recipientType?: string | null;
}): Promise<{ subject: string; body: string; followUpSubject: string; followUpBody: string }> {
  const [lead, contact, resume] = await Promise.all([
    prisma.companyLead.findFirst({ where: { id: input.leadId, userId: input.userId } }),
    prisma.contact.findFirst({ where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId } }),
    prisma.resume.findUnique({ where: { userId: input.userId } })
  ]);
  if (!lead) throw new Error("Company not found.");
  if (!contact) throw new Error("Contact not found for this company.");

  const resumeProfile = resume?.profile as unknown as ResumeProfile | undefined;
  const contactInfo = resumeProfile ? extractResumeContact(resumeProfile, resume?.chunks) : null;
  const resumeExcerpt = resume && Array.isArray(resume.chunks) && typeof resume.chunks[0] === "string"
    ? resume.chunks[0].slice(0, 6_000)
    : (resumeProfile?.summary ?? "");
  const employerCities = employerLocationCities(resumeExcerpt, resumeProfile?.location);
  const locationRule = employerCityRule(employerCities);

  const hasNamedCompany = lead.name.trim() !== NO_COMPANY_NAME;
  const companyNameForPrompt = hasNamedCompany ? lead.name : "";
  const usableFirstName = recipientFirstName(contact.fullName);
  const greetingLine = usableFirstName ? `Hi ${usableFirstName},` : "Hello,";
  const thanksLine = usableFirstName ? `Thanks for your time, ${usableFirstName}.` : "Thanks for your time.";
  const recipientDisplayName = usableFirstName ? contact.fullName : "the hiring team";
  // Same identity rule as drafting: the recipient's address must not be
  // described with a same-name company's facts from another domain.
  const emailDomain = companyDomainFromEmail(contact.email);
  const leadDomain = lead.website ? registrableDomain(lead.website) : null;
  const recipientDomain = hasNamedCompany && emailDomain && domainNameMatchesCompany(emailDomain, lead.name)
    ? emailDomain
    : leadDomain;
  const identityMismatch = Boolean(
    recipientDomain && leadDomain && recipientDomain !== leadDomain && emailDomain === recipientDomain
  );

  const polishPersona = resolveRecipientPersona(contact.position, input.recipientType);
  const customInstructions = normalizePolishInstructions(input.instructions);
  const customInstructionsBlock = polishInstructionsPrompt(customInstructions);
  const customEditsClosing = /\b(?:remove|delete|drop|omit|skip|without|don'?t include|no)\b[^.\n]{0,80}\b(?:resume|thanks|thank you)\b/i.test(customInstructions);
  const customMayLengthen = /\b(?:longer|expand|elaborate|more detail|more detailed|fuller|flesh out|add (?:more )?(?:detail|context|examples?|a paragraph)|extra paragraph|broader)\b/i.test(customInstructions);

  const originalWords = countWords(input.body);
  const targetWords = input.length === "much-shorter"
    ? Math.max(40, Math.round(originalWords * 0.6))
    : input.length === "shorter"
      ? Math.max(40, Math.round(originalWords * 0.75))
      : originalWords;
  const maxBodyWords = input.length === "keep"
    ? Math.max(40, Math.round(originalWords * 1.1))
    : Math.round(targetWords * 1.15);

  const model = createEmailDraftModel(input.modelId);
  const draft = await model.invoke([
    "You are polishing a cold outreach email the candidate has already reviewed and possibly hand-edited. Polish it — do not rewrite it from scratch unless the user's requested changes below ask for a rewrite.",
    customInstructionsBlock,
    "PRESERVE EXACTLY (unless the user's requested changes above ask otherwise; never drop, move to attachments, or reword into a summary):",
    "- Every fact, employer, title, metric, technology and date in the original.",
    "- Every contact/link line (Email/Phone/GitHub/LinkedIn/Portfolio) in the original sign-off, character-for-character.",
    "- The greeting with the recipient's first name and the full sign-off (name + headline).",
    "- The company-specific hook and the closing ask.",
    "Never invent new employers, metrics, technologies, mutual connections or company facts. If the original has no metric, do not add one.",
    `RECIPIENT PERSONA (${polishPersona.label}): ${recipientPersonaGuidance(polishPersona.persona)}${
      polishPersona.persona === "engineer"
        ? " One allowed correction: this recipient is a senior/IC engineer peer, NOT HR or a hiring manager. If the original treats them as HR/hiring (for example 'your hiring team', 'review my application' or asking them to hire/consider the candidate), fix the ask to a peer-appropriate ask for their perspective or a pointer to the right person unless the user's requested changes say otherwise."
        : " Keep the ask and proof-of-work framing appropriate for this persona."
    }`,
    locationRule,
    "One mandatory correction (not a fact change): if the current draft says the candidate is based in, lives in, located in or from an employer city listed in the LOCATION RULE, replace that with a simple statement that the candidate works remotely. The candidate works remotely — an employer's city is never the candidate's home.",
    "",
    `TONE: ${polishToneInstructions[input.tone]}`,
    `LENGTH: ${polishLengthInstruction(input.length, originalWords, targetWords, maxBodyWords)}${customInstructions ? " If the user's requested changes specify a different length, follow the user's request instead." : ""}`,
    `Also fix grammar, awkward phrasing, repetition and overly long sentences. Keep plain text only: no markdown bold/headings in the body. Keep the first-person voice, contractions and a calm, human tone — remove any hype or AI-sounding filler while preserving the writer's meaning${customInstructions ? "; the user's requested changes override the default preservation/structure rules above wherever they conflict." : "."}`,
    `Rewrite the follow-up to this exact style (shortening a long follow-up is required, not a substance change):\n${FOLLOW_UP_STYLE_RULES}\nKeep its subject as a reply to the main subject (\`Re: …\`), under 8 words, with no generic "following up" phrase.\nImprove the subject if it is vague, generic, or themed around the candidate's current industry instead of this company's industry — rewrite it as 3-8 calm, specific words about this company/person and the role being pursued. No clickbait, exclamation marks or emoji.`,
    "Return JSON with subject, body, followUpSubject and followUpBody. Leave coverLetter empty.",
    "",
    `Recipient: ${recipientDisplayName} (${contact.position ?? "senior team member"})${companyNameForPrompt ? ` at ${companyNameForPrompt}` : ""}. Persona: ${polishPersona.label} (${polishPersona.source}). Greeting: ${greetingLine}`,
    `Current subject: ${input.subject}`,
    `Current body:\n${input.body}`,
    `Current follow-up subject: ${input.followUpSubject ?? ""}`,
    `Current follow-up body:\n${input.followUpBody ?? ""}`
  ].filter(Boolean).join("\n\n"));

  // Two senior-editor review passes before the polished version is shown:
  // preservation of every fact/link/sign-off, the remote-work location
  // correction, follow-up brevity, and the hard word-count ceiling for
  // the chosen length (extra passes only while still over the ceiling).
  // The ceiling passed to reviewers reserves room for the resume/thanks
  // lines that are deterministically restored afterwards if dropped.
  const restoredLineWords = (input.body ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => (/attach/i.test(line) && /resume|cv/i.test(line)) || /thanks for your time/i.test(line))
    .reduce((total, line) => total + countWords(line), 0);
  const reviewMaxBodyWords = Math.max(40, Math.round(maxBodyWords * 0.92) - restoredLineWords);
  const reviewed = await runReviewPasses(model as unknown as StructuredDraftModel, {
    mode: "polish",
    employerCities,
    firstName: usableFirstName,
    persona: polishPersona.persona,
    maxBodyWords: customMayLengthen ? undefined : reviewMaxBodyWords,
    polishInstructions: customInstructions,
    current: {
      subject: draft.subject?.trim() || input.subject,
      body: draft.body?.trim() || input.body,
      coverLetter: "",
      followUpSubject: draft.followUpSubject?.trim() || (input.followUpSubject ?? ""),
      followUpBody: draft.followUpBody?.trim() || (input.followUpBody ?? "")
    },
    sourceOfTruth: [
      `Recipient: ${recipientDisplayName} (${contact.position ?? "senior team member"})${companyNameForPrompt ? ` at ${companyNameForPrompt}` : ""}. Persona: ${polishPersona.label} (${polishPersona.source}). Greeting: ${greetingLine}`,
      `RECIPIENT PERSONA RULE (${polishPersona.label}): ${recipientPersonaGuidance(polishPersona.persona)}${
        polishPersona.persona === "engineer"
          ? " This recipient is a peer/IC engineer, NOT HR or a hiring manager: correct any hiring-manager assumption to a request for their perspective or a pointer to the right person."
          : ""
      }`,
      `ORIGINAL subject (preserve in substance unless the user requested a subject change): ${input.subject}`,
      `ORIGINAL body (preserve every fact, link line and the sign-off unless the user requested a change; wording/flow and the mandatory remote-work location correction may change):\n${input.body}`,
      `ORIGINAL follow-up subject: ${input.followUpSubject ?? ""}`,
      `ORIGINAL follow-up body:\n${input.followUpBody ?? ""}`,
      `Candidate resume excerpt (fact backbone — never add facts beyond the original + resume):\n${resumeExcerpt}`,
      customInstructions ? `USER-REQUESTED CHANGES (must be applied in the final result):\n${customInstructions}` : ""
    ].filter(Boolean).join("\n\n")
  });

  const subjectFixed = customInstructions && /\bsubject\b/i.test(customInstructions)
    ? reviewed
    : await ensureSubjectQuality(model as unknown as StructuredDraftModel, reviewed, {
        target: {
          name: companyNameForPrompt,
          industry: identityMismatch ? null : lead.industry,
          description: identityMismatch ? null : lead.description
        },
        personLine: `Recipient: ${recipientDisplayName} (${contact.position ?? "senior team member"})${companyNameForPrompt ? ` at ${companyNameForPrompt}` : ""}. Greeting: ${greetingLine}`,
        candidateLine: `Candidate: ${resumeProfile?.fullName ?? ""} — ${resumeProfile?.currentRole || resumeProfile?.headline || ""}; roles: ${(resumeProfile?.roles ?? []).join(", ")}`
      });

  // Never let a same-name sibling domain survive a polish pass.
  const clean = (value: string) => replaceSiblingDomains(value, recipientDomain);

  const polishedWithSignature = resumeProfile && contactInfo
    ? normalizeSignatureBlock(
        ensureLinkLines(fixCandidateEmployerCity(reviewed.body || input.body, employerCities), linksFromBody(input.body)),
        resumeProfile.fullName,
        contactInfo.currentRole,
        { email: contactInfo.email, phone: contactInfo.phone, links: resumeSignatureLinks(contactInfo.links) }
      )
    : restoreMissingSignatureLines(
        ensureLinkLines(fixCandidateEmployerCity(reviewed.body || input.body, employerCities), linksFromBody(input.body)),
        input.body
      );
  const polishedBody = customEditsClosing
    ? polishedWithSignature
    : ensureResumeAndThanks(polishedWithSignature, {
        firstName: usableFirstName ?? "",
        mode: "polish",
        originalBody: input.body
      });

  return {
    subject: clean(subjectFixed.subject || input.subject),
    body: clean(formatRawEmailBody(polishedBody, { greeting: greetingLine, thanksLine })),
    followUpSubject: clean(normalizeFollowUpSubject(reviewed.followUpSubject || (input.followUpSubject ?? ""), subjectFixed.subject || input.subject)),
    followUpBody: clean(shortenFollowUpBody(
      fixCandidateEmployerCity(reviewed.followUpBody || (input.followUpBody ?? ""), employerCities),
      usableFirstName ?? ""
    ))
  };
}

/**
 * Auto-save a direct (non-campaign) email draft for one person. Exactly one
 * direct draft is kept per contact: repeated saves update the same DRAFT
 * row, so closing, discarding, switching person or reloading never loses
 * written work. Identical re-saves are no-ops; clearing both subject and
 * body removes the draft. Campaign drafts (metadata.campaignDraft) are
 * never touched here.
 */
/**
 * Write a fresh follow-up check-in for an email that already went out.
 * This is only about the original ask: it never re-sells, never attaches
 * the resume and never repeats the original email wording. Falls back to
 * a short human template when the AI model is unavailable.
 */
export async function generateFollowUpDraft(input: {
  userId: string;
  messageId: string;
}): Promise<{ subject: string; body: string }> {
  const message = await prisma.outreachMessage.findFirst({
    where: { id: input.messageId, contact: { userId: input.userId } },
    include: {
      contact: {
        include: {
          companyLead: { select: { name: true, industry: true } }
        }
      }
    }
  });
  if (!message || !message.sentAt) {
    throw new Error("Sent email not found.");
  }

  const meta = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
    ? message.metadata as Record<string, unknown>
    : {};
  const originalBody = (typeof meta.renderedBody === "string" && meta.renderedBody.trim())
    ? meta.renderedBody
    : (message.body ?? "");
  const firstName = recipientFirstName(message.contact.fullName) ?? "";
  const greeting = firstName ? `Hi ${firstName},` : "Hello,";
  const fallbackSubject = normalizeFollowUpSubject("", message.subject);
  let subject = fallbackSubject;
  let body = fallbackFollowUpBody(firstName, originalBody);

  try {
    const modelId = await resolveEmailModelId(input.userId, message.contact.companyLeadId ?? "", undefined);
    const model = createFollowUpDraftModel(modelId);
    const result = await model.invoke([
      "You are writing ONE short follow-up email to the original outreach email below.",
      FOLLOW_UP_STYLE_RULES,
      [
        `Greeting must be exactly: ${greeting}`,
        "The follow-up must use completely different wording from the original email — never repeat its sentences, facts, pitch or ask in new words.",
        "No resume/CV/attachment mentions, no links, no bullets, no sign-off block (the system appends the sender's name).",
        "Return JSON with subject (reply subject starting with Re:) and body (the short check-in)."
      ].join("\n"),
      `Recipient: ${message.contact.fullName}${message.contact.position ? ` — ${message.contact.position}` : ""}${message.contact.companyLead?.name ? ` at ${message.contact.companyLead.name}` : ""}`,
      `Original subject: ${message.subject}`,
      `Original email body (do NOT copy sentences from this):\n${originalBody.slice(0, 4000)}`
    ].join("\n\n"));

    const candidateSubject = normalizeFollowUpSubject(result?.subject, message.subject);
    let candidateBody = sanitizeFollowUpBody(typeof result?.body === "string" ? result.body : "");
    if (candidateBody) {
      const lengthIssue = followUpLengthIssue(candidateBody);
      if (lengthIssue) {
        candidateBody = shortenFollowUpBody(candidateBody, firstName);
      }
      if (
        candidateBody
        && !followUpLengthIssue(candidateBody)
        && normalizeForComparison(candidateBody) !== normalizeForComparison(originalBody)
      ) {
        subject = candidateSubject;
        body = candidateBody;
      }
    }
  } catch (error) {
    console.warn("[follow-up draft] AI writer unavailable, using short template:", error instanceof Error ? error.message : error);
  }

  // Final guarantee: the returned draft is always sanitized, short enough
  // and never a word-for-word copy of the email it follows up on.
  const finalBody = sanitizeFollowUpBody(body);
  return {
    subject,
    body: finalBody && normalizeForComparison(finalBody) !== normalizeForComparison(originalBody)
      ? finalBody
      : fallbackFollowUpBody(firstName, originalBody)
  };
}

/**
 * Draft a plain-text reply to a recruiter's response. The reply composer in
 * the Follow-ups inbox lets the user review, edit and explicitly send it.
 * Never auto-sends, never invents facts, and falls back to a short human
 * acknowledgment when the model is unavailable.
 */
export async function generateReplyDraftText(input: {
  userId: string;
  leadId?: string | null;
  recipientName: string;
  recipientFirstName: string | null;
  recipientRole?: string | null;
  companyName?: string | null;
  subject: string;
  originalBody?: string | null;
  replyBody: string;
  candidateName?: string | null;
  candidateRole?: string | null;
  candidateSummary?: string | null;
}): Promise<string> {
  const firstName = input.recipientFirstName?.trim() || "";
  const greeting = firstName ? `Hi ${firstName},` : "Hello,";
  const fallback = `${greeting}\n\nThanks for getting back to me — I appreciate the update. I'll take care of the next step on my end and follow up with you shortly.`;
  const nameLine = [
    input.recipientName ? `Recipient: ${input.recipientName}` : null,
    input.recipientRole ? `Recipient role: ${input.recipientRole}` : null,
    input.companyName ? `Company: ${input.companyName}` : null
  ].filter(Boolean).join(" · ");
  const candidateLine = [
    input.candidateName ? `Candidate: ${input.candidateName}` : null,
    input.candidateRole ? `Candidate current role: ${input.candidateRole}` : null,
    input.candidateSummary ? `Candidate background: ${input.candidateSummary.slice(0, 800)}` : null
  ].filter(Boolean).join(" · ");

  let body = fallback;
  try {
    const modelId = await resolveEmailModelId(input.userId, input.leadId ?? "", undefined);
    const model = createReplyDraftModel(modelId);
    const result = await model.invoke([
      "You are writing ONE reply to the latest email from a recruiter or hiring contact about a job application.",
      [
        `Greeting must be exactly: ${greeting}`,
        "Write 2-4 short, natural paragraphs in plain text. Warm, professional, concise (roughly 45-140 words). No markdown, no bullets unless genuinely needed.",
        "Respond directly to what they actually said. If they asked for a step or information, acknowledge it and say you will take care of it or answer what you can; never claim a task is already completed unless the context says so.",
        "Reply in the same language as their latest message.",
        "NEVER invent facts, dates, availability, salary expectations, experience, URLs, links, phone numbers or attachments. Do not make commitments the candidate did not provide.",
        "No sign-off or signature block — the system appends the candidate's real signature. Return JSON with only a `body` field containing the reply text."
      ].join("\n"),
      nameLine,
      candidateLine,
      `Original email subject: ${input.subject}`,
      `Our original email (context only — do not quote it back):\n${(input.originalBody ?? "").slice(0, 2500)}`,
      `Their latest reply (respond to this):\n${input.replyBody.slice(0, 6000)}`
    ].filter(Boolean).join("\n\n"));

    let candidate = typeof result?.body === "string"
      ? result.body.replace(/```(?:json|text)?/gi, "").replace(/```/g, "").trim()
      : "";
    // If the model ignored the no-signature rule, trim that block so the
    // system's accurate signature is the only signature in the sent reply.
    candidate = candidate.replace(/\n+(?:best|kind|warm)\s+regards\s*,?[\s\S]*$/i, "").trim();
    // Models often run the greeting into the first paragraph. Keep the
    // greeting on its own line like a hand-typed email, and guarantee the
    // recipient's name is addressed correctly.
    if (candidate) {
      const leadingGreeting = /^(?:hi|hello|dear|hey)\b[^\n,]{0,60},\s*/i;
      const greetingMatch = leadingGreeting.exec(candidate);
      if (greetingMatch) {
        candidate = `${greeting}\n\n${candidate.slice(greetingMatch[0].length).trim()}`;
      } else {
        candidate = `${greeting}\n\n${candidate}`;
      }
      candidate = candidate.replace(/\n{3,}/g, "\n\n").trim();
    }
    if (candidate.length > 20 && normalizeForComparison(candidate) !== normalizeForComparison(input.replyBody)) {
      body = candidate;
    }
  } catch (error) {
    console.warn("[reply draft] AI writer unavailable, using short acknowledgment:", error instanceof Error ? error.message : error);
  }

  const clean = body.replace(/\r\n/g, "\n").trim();
  return clean && normalizeForComparison(clean) !== normalizeForComparison(input.replyBody) ? clean : fallback;
}

export async function saveDirectDraft(input: {
  userId: string;
  leadId: string;
  contactId: string;
  subject: string;
  body: string;
  followUpSubject?: string;
  followUpBody?: string;
  /** Allow saving even when this exact email was just sent (partial retry). */
  allowAfterRecentSend?: boolean;
}) {
  const contact = await prisma.contact.findFirst({
    where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId },
    select: { id: true, email: true }
  });
  if (!contact) throw new Error("Contact not found for this company.");

  const subject = input.subject.trim();
  const body = input.body.trim();
  const draftMetadata = {
    direct: true,
    directDraft: true,
    recipientEmail: contact.email ?? undefined,
    followUpSubject: input.followUpSubject?.trim() ?? "",
    followUpBody: input.followUpBody?.trim() ?? ""
  };
  const metadata = draftMetadata as unknown as Prisma.InputJsonValue;

  const recentDrafts = await prisma.outreachMessage.findMany({
    where: { contactId: contact.id, status: "DRAFT" },
    include: { followUps: true },
    orderBy: { updatedAt: "desc" },
    take: 5
  });
  const existing = recentDrafts.find((item) => {
    const meta = item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
      ? item.metadata as Record<string, unknown>
      : {};
    return meta.directDraft === true;
  });

  if (!subject && !body) {
    if (existing) await prisma.outreachMessage.delete({ where: { id: existing.id } });
    return { draft: null as null | { id: string; subject: string; body: string; followUpSubject: string; followUpBody: string; updatedAt: Date } };
  }

  // A late auto-save that lands just after a successful send must not
  // resurrect the email that was just sent as a DRAFT. A caller retrying a
  // partially failed multi-address send explicitly opts back into saving.
  if (!input.allowAfterRecentSend) {
    const justSent = await prisma.outreachMessage.findFirst({
      where: {
        contactId: contact.id,
        status: "SENT",
        subject,
        body,
        sentAt: { gte: new Date(Date.now() - 5 * 60 * 1000) }
      },
      select: { id: true }
    });
    if (justSent) {
      // Only clear a draft that is itself the just-sent copy; never delete a
      // different draft the user has already started writing afterwards.
      if (existing && existing.subject.trim() === subject && existing.body.trim() === body) {
        await prisma.outreachMessage.delete({ where: { id: existing.id } });
        return { draft: null as null | { id: string; subject: string; body: string; followUpSubject: string; followUpBody: string; updatedAt: Date } };
      }
      return { draft: existing ?? null };
    }
  }

  if (existing && existing.subject.trim() === subject && existing.body.trim() === body) {
    const meta = existing.metadata as Record<string, unknown>;
    if ((meta.followUpSubject ?? "") === draftMetadata.followUpSubject && (meta.followUpBody ?? "") === draftMetadata.followUpBody) {
      return { draft: existing };
    }
  }

  const saved = existing
    ? await prisma.outreachMessage.update({
        where: { id: existing.id },
        data: { subject, body, metadata }
      })
    : await prisma.outreachMessage.create({
        data: { contactId: contact.id, subject, body, status: "DRAFT", metadata }
      });

  return { draft: saved };
}

export async function getFreshGmailCredentials(account: {
  id: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiry: Date | null;
  isActive?: boolean;
}): Promise<GmailCredentials> {
  if (account.isActive === false) {
    throw new Error("Your Gmail connection is disconnected. Please reconnect Gmail in Settings, then try again.");
  }
  if (account.tokenExpiry && account.tokenExpiry.getTime() < Date.now() + 60_000) {
    if (!account.refreshToken) {
      throw new Error("Gmail access expired. Reconnect Gmail in Settings.");
    }
    let tokens: Awaited<ReturnType<typeof refreshGmailToken>>;
    try {
      tokens = await refreshGmailToken(account.refreshToken);
    } catch (error) {
      if (isGmailReconnectRequired(error)) {
        // Google revoked this refresh token for good. Mark the account dead
        // so sweeps/campaigns stop retrying it and the UI prompts reconnect.
        await prisma.emailAccount.update({
          where: { id: account.id },
          data: { isActive: false }
        }).catch(() => undefined);
      }
      throw error;
    }
    await prisma.emailAccount.update({
      where: { id: account.id },
      data: {
        accessToken: tokens.accessToken,
        tokenExpiry: new Date(tokens.expiryDate)
      }
    });
    return {
      accessToken: tokens.accessToken,
      refreshToken: account.refreshToken,
      expiryDate: tokens.expiryDate
    };
  }

  return {
    accessToken: account.accessToken,
    refreshToken: account.refreshToken ?? "",
    expiryDate: account.tokenExpiry?.getTime()
  };
}

export async function sendOutreachEmail(input: {
  userId: string;
  leadId: string;
  contactId: string;
  subject: string;
  body: string;
  coverLetter?: string;
  followUpSubject?: string;
  followUpBody?: string;
  followUpDays?: number;
  /**
   * Send this one email to several of the person's saved addresses in a
   * single action. Each address gets its own message (with the resume)
   * and its own follow-up pinned to that address. Must be a subset of the
   * contact's saved addresses; omitted means just the primary address.
   */
  recipients?: string[];
}) {
  const contact = await prisma.contact.findFirst({
    where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId },
    include: {
      companyLead: { select: { name: true } },
      user: { include: { emailAccount: true, resume: true } }
    }
  });
  if (!contact) throw new Error("Contact not found for this company.");
  if (!contact.email) {
    throw new Error("This contact has no email yet. Find or add an email before sending.");
  }

  // Resolve who receives this send: the ticked saved addresses, or just the
  // primary. Anything not saved on this contact is rejected outright.
  const savedEmails = [...new Set(
    [contact.email, ...(contact.emails ?? [])]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.trim().toLowerCase())
  )];
  const requested = (input.recipients ?? [])
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const recipients = requested.length > 0 ? [...new Set(requested)] : [contact.email.trim().toLowerCase()];
  const unknownRecipient = recipients.find((email) => !savedEmails.includes(email));
  if (unknownRecipient) {
    throw new Error(`"${unknownRecipient}" isn't one of this person's saved email addresses. Tick the addresses shown on the left, then send again.`);
  }

  const account = contact.user.emailAccount;
  if (!account || !account.isActive) {
    throw new Error("Connect Gmail in Settings before sending outreach.");
  }

  const resume = contact.user.resume;
  const resumeAttachment = resume ? await readResumeAttachment(resume) : null;
  const profile = resume?.profile as ResumeProfile | undefined;
  const contactInfo = profile ? extractResumeContact(profile, resume?.chunks) : null;

  // Sent to a person, so it must read like a hand-typed email, not a tool
  // send: plain text only (no HTML part, no styled template), no generated
  // cover-letter PDF attachment, and no redundant Reply-To header. The
  // sender's own resume file is the only attachment — exactly what a
  // candidate would attach themselves. What the sender reviewed in the
  // composer is byte-for-byte what the recipient sees.
  const credentials = await getFreshGmailCredentials(account);
  const rendered = renderPlainTextEmail({
    body: input.body,
    signature: {
      name: profile?.fullName || contact.user.name,
      role: contactInfo?.currentRole || profile?.headline || profile?.roles?.[0] || null,
      email: contactInfo?.email || account.email,
      phone: contactInfo?.phone || null,
      links: contactInfo ? resumeSignatureLinks(contactInfo.links) : []
    }
  });
  type RecipientResult = {
    email: string;
    status: "SENT" | "FAILED" | "DUPLICATE";
    messageId: string | null;
    error?: string;
  };
  const recipientResults: RecipientResult[] = [];
  let firstMessage: Awaited<ReturnType<typeof prisma.outreachMessage.create>> | null = null;
  let firstFollowUp: Awaited<ReturnType<typeof scheduleFollowUpOnce>> = null;

  for (const recipient of recipients) {
    // Never send to an address that previously bounced.
    let allowedRecipient: string;
    try {
      allowedRecipient = await assertRecipientAllowed({
        userId: input.userId,
        email: recipient,
        contact
      });
    } catch (blockError) {
      recipientResults.push({
        email: recipient,
        status: "FAILED",
        messageId: null,
        error: blockError instanceof Error ? blockError.message : "This address cannot receive email."
      });
      continue;
    }

    // Double-click/retry guard, per address: the identical email already
    // sent to THIS address within 5 minutes is a duplicate, not a resend.
    // (Checked per recipient so sending copies to several of the person's
    // own addresses in one go never blocks itself.)
    const recent = await prisma.outreachMessage.findMany({
      where: {
        contactId: contact.id,
        status: "SENT",
        subject: input.subject.trim(),
        body: input.body.trim(),
        sentAt: { gte: new Date(Date.now() - 5 * 60 * 1000) }
      },
      select: { metadata: true },
      take: 10
    });
    if (recent.some((item) => messageRecipientEmail(item.metadata, contact.email) === allowedRecipient)) {
      recipientResults.push({
        email: allowedRecipient,
        status: "DUPLICATE",
        messageId: null,
        error: "This exact email was just sent to this address."
      });
      continue;
    }

    try {
      const result = await sendGmailMessage(credentials, {
        to: allowedRecipient,
        subject: input.subject,
        body: rendered.text,
        attachments: resumeAttachment ? [resumeAttachment] : undefined
      });

      const sentAt = new Date();
      const message = await prisma.outreachMessage.create({
        data: {
          contactId: contact.id,
          subject: input.subject,
          body: input.body,
          status: "SENT",
          messageId: result.messageId,
          threadId: result.threadId,
          sentAt,
          metadata: {
            direct: true,
            plainText: true,
            recipientEmail: allowedRecipient,
            ...(recipients.length > 1 ? { multiRecipient: true, recipientCount: recipients.length } : {}),
            resumeAttached: Boolean(resumeAttachment),
            resumeFileName: resumeAttachment?.filename ?? null,
            renderedBody: rendered.text
          } as unknown as Prisma.InputJsonValue
        }
      });

      let followUp = null;
      if (input.followUpBody?.trim()) {
        const days = Math.min(30, Math.max(1, input.followUpDays ?? 4));
        const scheduledFor = new Date(sentAt.getTime() + days * 24 * 60 * 60 * 1000);
        // Exactly one sanitized follow-up per message (unique in the DB);
        // returns null if the body is empty after cleaning or identical to
        // the original email. The follow-up worker sends it to this
        // message's pinned recipientEmail above.
        followUp = await scheduleFollowUpOnce({
          messageId: message.id,
          scheduledFor,
          subject: normalizeFollowUpSubject(input.followUpSubject, input.subject),
          body: input.followUpBody.trim(),
          originalBody: input.body
        });
      }

      if (!firstMessage) {
        firstMessage = message;
        firstFollowUp = followUp;
      }
      recipientResults.push({ email: allowedRecipient, status: "SENT", messageId: message.id });
    } catch (sendError) {
      // One bad address must not block the person's other addresses.
      recipientResults.push({
        email: recipient,
        status: "FAILED",
        messageId: null,
        error: sendError instanceof Error ? sendError.message : "Send failed."
      });
    }
  }

  if (!firstMessage) {
    const duplicate = recipientResults.find((item) => item.status === "DUPLICATE");
    const failed = recipientResults.find((item) => item.status === "FAILED");
    throw new Error(
      duplicate && !failed
        ? "This exact email was just sent to this person. Please wait a few minutes before sending it again."
        : failed?.error || "Could not send this email."
    );
  }

  // The send supersedes any auto-saved direct draft for this person —
  // delete it so reopening the composer never resurrects sent text.
  const leftoverDrafts = await prisma.outreachMessage.findMany({
    where: { contactId: contact.id, status: "DRAFT" },
    select: { id: true, metadata: true },
    take: 5
  });
  const staleDraftIds = leftoverDrafts
    .filter((item) => {
      const meta = item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
        ? item.metadata as Record<string, unknown>
        : {};
      return meta.directDraft === true;
    })
    .map((item) => item.id);
  if (staleDraftIds.length > 0) {
    await prisma.outreachMessage.deleteMany({ where: { id: { in: staleDraftIds } } });
  }

  await prisma.companyLead.updateMany({
    where: { id: input.leadId, userId: input.userId },
    data: { status: "CONTACTED" }
  });
  await bumpCacheVersion("leads", input.userId);
  void bumpCacheVersion("inbox-activity", input.userId);

  return { message: firstMessage, followUp: firstFollowUp, recipients: recipientResults };
}

export async function getCompanyOutreachDetail(userId: string, leadId: string) {
  // The lead lookup used to run first and block seven independent lookups
  // behind it (a full remote round-trip of dead time). Everything here only
  // depends on userId/leadId, so run all eight queries together and bail
  // afterwards if the lead does not belong to this user.
  const [lead, research, messages, emailAccount, apiKey, contactOutCredit, resume, premium] = await Promise.all([
    retryDbRead(() => prisma.companyLead.findFirst({
      where: { id: leadId, userId },
      include: {
        contacts: {
          orderBy: [
            { confidence: { sort: "desc", nulls: "last" } },
            { createdAt: "desc" }
          ]
        }
      }
    })),
    getResearchContext(userId, leadId),
    retryDbRead(() => prisma.outreachMessage.findMany({
      where: { contact: { userId, companyLeadId: leadId } },
      orderBy: { createdAt: "desc" },
      include: {
        contact: { select: { id: true, fullName: true, email: true } },
        followUps: { orderBy: { scheduledFor: "asc" } }
      }
    })),
    retryDbRead(() => prisma.emailAccount.findUnique({
      where: { userId },
      select: { email: true, isActive: true, tokenExpiry: true }
    })),
    getContactOutKey(userId),
    retryDbRead(() => prisma.apiCredit.findFirst({
      where: { userId, provider: "contactout", isActive: true },
      orderBy: { createdAt: "desc" },
      select: { metadata: true }
    })),
    retryDbRead(() => prisma.resume.findUnique({
      where: { userId },
      select: { fileName: true, filePath: true }
    })),
    hasPremiumAccess(userId)
  ]);
  if (!lead) return null;

  const contactOutMetadata =
    contactOutCredit?.metadata &&
    typeof contactOutCredit.metadata === "object" &&
    !Array.isArray(contactOutCredit.metadata)
      ? (contactOutCredit.metadata as Record<string, unknown>)
      : null;

  // Never send real email or phone data to a free account. The client hides
  // these fields anyway, but this is the server-side guarantee. Every contact
  // also carries its title-detected persona so the UI can show who the email
  // is being written for and let the user override it.
  const contacts = lead.contacts.map((contact) => ({
    ...(premium
      ? contact
      : {
          ...contact,
          email: null,
          emailVerified: false,
          emailSource: "locked",
          phoneNumber: null,
          confidence: null,
          sourceData: null,
          emailLocked: true
        }),
    recipientPersona: resolveRecipientPersona(contact.position, null)
  }));

  const safeMessages = premium
    ? messages
    : messages.map((message) => ({
        ...message,
        contact: { ...message.contact, email: null }
      }));

  return {
    lead,
    prompt: research.prompt,
    modelId: research.modelId,
    contacts,
    messages: safeMessages,
    emailAccount: emailAccount?.isActive ? { email: emailAccount.email, needsRefresh: Boolean(emailAccount.tokenExpiry && emailAccount.tokenExpiry.getTime() < Date.now()) } : null,
    premium,
    emailLocked: !premium,
    contactOutConfigured: Boolean(apiKey),
    contactOutSandbox: contactOutMetadata?.sandbox === true,
    resumeFileName: resume?.fileName ?? null,
    resumeHasOriginalFile: resume ? await hasReadableResumeFile(resume) : false
  };
}
