import { z } from "zod";
import { invokeWithModelFallback } from "./resume.service.js";
import {
  researchedCompaniesSchema,
  type CompanyEnrichment,
  type ResearchFilters,
  type ResearchedCompany,
  type ResumeProfile
} from "./research.schemas.js";
import { companyMatches, normalizeCompanyName } from "./company-identity.service.js";
import {
  domainNameMatchesCompany,
  domainsMentionedInText,
  registrableDomain,
  sanitizeSocialUrl,
  verifyCompanyWebsites
} from "./website-verify.service.js";
import {
  configuredSearchProviders,
  getWebSearchErrorMessage,
  isWebSearchConfigured,
  searchWeb,
  summarizeProviderTrace,
  WebSearchError,
  type ProviderAttempt,
  type WebSearchProvider,
  type WebSearchResult
} from "./web-search.service.js";

const modelResponseSchema = z.union([
  z.object({ companies: z.array(z.unknown()).max(30) }),
  z.array(z.unknown()).max(30).transform((companies) => ({ companies }))
]);

export type SearchEvidence = WebSearchResult;

/** Backwards-compatible aliases so older callers keep working. */
export const TavilySearchError = WebSearchError;
export type TavilySearchError = WebSearchError;
export function getTavilyErrorMessage(error: WebSearchError) {
  return getWebSearchErrorMessage(error);
}
export { isWebSearchConfigured };

export class ResearchSynthesisError extends Error {
  constructor(readonly category: "invalid_json" | "invalid_results") {
    super("The AI returned an invalid company research response.");
    this.name = "ResearchSynthesisError";
  }
}

export class ResearchResultsError extends Error {
  constructor(message = "Web search returned no results. Broaden the industries or locations and try again.") {
    super(message);
    this.name = "ResearchResultsError";
  }
}

export type ExcludedCompany = { name: string; website?: string | null };

export type ResearchStage =
  | "generating"
  | "searching"
  | "fallback"
  | "synthesizing"
  | "enriching"
  | "done";

export type ResearchProgressEvent =
  | { type: "stage"; stage: ResearchStage; message: string }
  | { type: "provider"; attempt: ProviderAttempt };

export function getResearchSynthesisErrorMessage(error: ResearchSynthesisError) {
  if (error.category === "invalid_json") {
    return "The selected AI model returned an unreadable response. Retry the search or choose another model.";
  }
  return "The selected AI model returned company results that did not match the required format. Retry the search or choose another model.";
}

/**
 * Single-query helper used by people-discovery. Routes through the failover
 * chain so it inherits TinyFish → Steel → Tavily resilience.
 */
export async function searchTavily(
  query: string,
  options: { limit?: number; page?: number; purpose?: string } = {}
): Promise<SearchEvidence[]> {
  const outcome = await searchWeb(query, {
    limit: options.limit ?? 8,
    purpose: options.purpose ?? "Find senior decision-makers and verified contact details so the user can send a personal outreach email.",
    ...(options.page ? { page: options.page } : {})
  });
  return outcome.results;
}

function sanitizeSearchQuery(query: string, profile: ResumeProfile) {
  let safeQuery = query
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, " ")
    .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, " ");
  if (profile.fullName.trim()) {
    safeQuery = safeQuery.replace(new RegExp(profile.fullName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ");
  }
  safeQuery = safeQuery.replace(/\s+/g, " ").trim();
  if (safeQuery.length < 4) {
    throw new Error("The generated search query did not contain enough non-sensitive search terms.");
  }
  return safeQuery.slice(0, 200);
}

function dedupeQueries(queries: string[], limit: number) {
  return [...new Set(queries.map((query) => query.toLowerCase()))]
    .map((query) => queries.find((candidate) => candidate.toLowerCase() === query)!)
    .slice(0, limit);
}

// Search APIs default to the US. When the user names a country (or a city we
// recognize) we pass its ISO code so results are localized to their market.
const COUNTRY_HINTS: Record<string, string> = {
  "united states": "US", usa: "US", "new york": "US", "san francisco": "US", "bay area": "US",
  seattle: "US", austin: "US", boston: "US", "los angeles": "US", chicago: "US", denver: "US", miami: "US",
  "united kingdom": "GB", uk: "GB", england: "GB", london: "GB", manchester: "GB", edinburgh: "GB",
  germany: "DE", deutschland: "DE", berlin: "DE", munich: "DE", "münchen": "DE", hamburg: "DE", cologne: "DE", frankfurt: "DE",
  france: "FR", paris: "FR", netherlands: "NL", amsterdam: "NL", spain: "ES", madrid: "ES", barcelona: "ES",
  italy: "IT", milan: "IT", rome: "IT", sweden: "SE", stockholm: "SE", norway: "NO", oslo: "NO",
  denmark: "DK", copenhagen: "DK", finland: "FI", helsinki: "FI", ireland: "IE", dublin: "IE",
  poland: "PL", warsaw: "PL", portugal: "PT", lisbon: "PT", switzerland: "CH", zurich: "CH", geneva: "CH",
  austria: "AT", vienna: "AT", belgium: "BE", brussels: "BE", "czech republic": "CZ", czechia: "CZ", prague: "CZ",
  estonia: "EE", tallinn: "EE", lithuania: "LT", vilnius: "LT", ukraine: "UA", kyiv: "UA", kiev: "UA",
  israel: "IL", "tel aviv": "IL", india: "IN", bangalore: "IN", bengaluru: "IN", mumbai: "IN", delhi: "IN", hyderabad: "IN",
  "united arab emirates": "AE", uae: "AE", dubai: "AE", singapore: "SG", canada: "CA", toronto: "CA", vancouver: "CA", montreal: "CA",
  australia: "AU", sydney: "AU", melbourne: "AU", "new zealand": "NZ", auckland: "NZ", japan: "JP", tokyo: "JP",
  "south korea": "KR", seoul: "KR", china: "CN", beijing: "CN", shanghai: "CN", brazil: "BR", "são paulo": "BR", "sao paulo": "BR",
  mexico: "MX", "mexico city": "MX", argentina: "AR", "buenos aires": "AR", "south africa": "ZA", "cape town": "ZA", johannesburg: "ZA",
  nigeria: "NG", lagos: "NG", kenya: "KE", nairobi: "KE", turkey: "TR", istanbul: "TR", greece: "GR", athens: "GR",
  romania: "RO", bucharest: "RO", hungary: "HU", budapest: "HU", bulgaria: "BG", sofia: "BG"
};

const COUNTRY_CODES = new Set(Object.values(COUNTRY_HINTS));

function countryCodeFromText(value: string) {
  const trimmed = value.trim();
  if (/^[a-z]{2}$/i.test(trimmed)) {
    const code = trimmed.toUpperCase();
    if (COUNTRY_CODES.has(code)) return code;
  }
  return inferSearchLocation(trimmed);
}

/**
 * Pull country intent out of free text such as "US startups".
 * Only uppercase two-letter codes are treated as countries so the English
 * pronoun "us" or the preposition "in" never becomes USA or India.
 */
function inferCountriesFromPrompt(prompt: string) {
  const codes = new Set<string>();
  for (const token of prompt.match(/\b[A-Z]{2}\b/g) ?? []) {
    if (COUNTRY_CODES.has(token)) codes.add(token);
  }
  const text = prompt.toLowerCase();
  for (const [hint, code] of Object.entries(COUNTRY_HINTS)) {
    if (new RegExp(`(^|[^a-z])${hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i").test(text)) {
      codes.add(code);
    }
  }
  return [...codes];
}

function inferSearchLocation(...values: Array<string | string[] | undefined>) {
  const haystack = values
    .flat()
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ")
    .toLowerCase();
  if (!haystack) return undefined;
  for (const [hint, code] of Object.entries(COUNTRY_HINTS)) {
    if (new RegExp(`(^|[^a-z])${hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i").test(haystack)) {
      return code;
    }
  }
  return undefined;
}

/**
 * "US" must match "San Francisco, CA" and "United States", not only the
 * literal string. Compare country codes inferred from both sides first, then
 * fall back to a direct substring either way.
 */
function locationMatches(companyLocation: string, filterLocation: string) {
  const company = companyLocation.trim().toLowerCase();
  const wanted = filterLocation.trim().toLowerCase();
  if (!wanted) return true;
  if (!company) return false;
  if (company.includes(wanted) || wanted.includes(company)) return true;
  const companyCode = countryCodeFromText(company);
  const wantedCode = countryCodeFromText(wanted);
  return Boolean(companyCode && wantedCode && companyCode === wantedCode);
}

/** Run async work in small batches instead of firing every query at once. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

function buildSearchQueries(input: {
  profile: ResumeProfile;
  prompt: string;
  filters: ResearchFilters;
  exclude?: ExcludedCompany[];
  variant?: number;
  seed?: number;
}) {
  const industries = input.filters.industries.length > 0
    ? input.filters.industries
    : input.profile.industries.slice(0, 3);
  const locations = input.filters.locations.length > 0
    ? input.filters.locations
    : input.profile.location ? [input.profile.location] : [];
  const skills = input.profile.skills.slice(0, 5);
  const industryFocus = industries.length > 0 ? industries.join(" ") : "software technology";
  const locationFocus = locations.slice(0, 2).join(" ");
  const skillFocus = skills.join(" ");
  const alreadySeen = (input.exclude ?? []).slice(0, 3).map((company) => company.name).join(" ");
  // Keep the user's intent at the front of the query without letting a long
  // prompt push the industry, location and skills out of the search window.
  const promptFocus = input.prompt.replace(/\s+/g, " ").trim().slice(0, 140);
  const variant = input.variant ?? 0;
  const offset = (input.seed ?? 0) + variant * 3;

  // Every run rotates through a different slice of this pool. The same prompt
  // therefore explores new angles (and new result pages) instead of returning
  // the same companies forever.
  const rolePool = [
    `${promptFocus} ${industryFocus} ${locationFocus} ${skillFocus} companies`,
    `${industryFocus} ${skillFocus} product startups ${locationFocus}`,
    `${industryFocus} startups hiring ${skillFocus} ${locationFocus}`,
    `${industryFocus} early stage companies ${skillFocus} remote ${locationFocus}`
  ];
  const directoryPool = [
    `site:wellfound.com/company ${industryFocus} ${locationFocus}`,
    `site:ycombinator.com/companies ${industryFocus} ${locationFocus}`,
    `site:linkedin.com/company ${industryFocus} ${locationFocus}`,
    `site:producthunt.com ${industryFocus} ${locationFocus}`,
    `site:crunchbase.com/organization ${industryFocus} ${locationFocus}`
  ];
  const fundingPool = [
    `${industryFocus} startup raises seed series A ${locationFocus} site:techcrunch.com`,
    `${industryFocus} startup funding round investors ${locationFocus}`,
    `${industryFocus} funded startup ${locationFocus} crunchbase`,
    `${industryFocus} venture backed companies ${locationFocus} 2026`,
    `site:finsmes.com ${industryFocus} ${locationFocus} seed`,
    `site:finsmes.com ${industryFocus} raises`,
    `${industryFocus} startup raised seed ${locationFocus} 2026`
  ];
  const socialPool = [
    `site:x.com ${industryFocus} startup founder ${locationFocus}`,
    `site:twitter.com ${industryFocus} startup founder ${locationFocus}`,
    `site:linkedin.com/posts ${industryFocus} founder hiring ${locationFocus}`,
    `${industryFocus} founder interview ${locationFocus} startup`
  ];
  const hiringPool = [
    `site:jobs.ashbyhq.com ${skillFocus} ${locationFocus}`,
    `site:boards.greenhouse.io ${skillFocus} ${locationFocus}`,
    `site:jobs.lever.co ${skillFocus} ${locationFocus}`,
    `${industryFocus} careers full stack engineer remote ${locationFocus}`,
    `site:wellfound.com/jobs ${skillFocus} ${locationFocus}`
  ];

  const pick = (pool: string[], count: number) =>
    Array.from({ length: Math.min(count, pool.length) }, (_, index) => pool[(offset + index) % pool.length]!);

  const queries = [
    // The prompt-grounded query always leads; the rest rotate per run.
    rolePool[0]!,
    ...pick(rolePool.slice(1), 1),
    ...pick(directoryPool, 2),
    ...pick(fundingPool, 2),
    ...pick(socialPool, 1),
    ...pick(hiringPool, alreadySeen ? 0 : 1),
    ...(alreadySeen ? [`${industryFocus} companies like ${alreadySeen} but different ${locationFocus}`] : [])
  ];

  return dedupeQueries(
    queries.map((query) => sanitizeSearchQuery(query, input.profile)),
    8
  );
}

function extractModelText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => {
    if (typeof part === "string") return [part];
    if (typeof part === "object" && part !== null && "text" in part && typeof part.text === "string") {
      return [part.text];
    }
    return [];
  }).join("\n");
}

function parseJsonResponse(content: string) {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    throw new ResearchSynthesisError("invalid_json");
  }
  try {
    return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as unknown;
  } catch {
    throw new ResearchSynthesisError("invalid_json");
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Models often return numbers as strings or omit display-only fields.
 * Coerce the common cases so one sloppy field does not silently discard an
 * otherwise valid company.
 */
function coerceCandidate(raw: unknown): unknown {
  const record = asRecord(raw);
  if (!record) return raw;
  const out: Record<string, unknown> = { ...record };

  if (typeof out.website === "string" && out.website.trim() && !/^https?:\/\//i.test(out.website.trim())) {
    out.website = `https://${out.website.trim()}`;
  }
  if (typeof out.industry !== "string") out.industry = "";
  if (typeof out.location !== "string") out.location = "";

  if (typeof out.score === "string") {
    const parsed = Number(out.score.replace(/[^\d.]/g, ""));
    if (Number.isFinite(parsed)) out.score = Math.max(0, Math.min(100, Math.round(parsed)));
  }

  if (out.teamSize === "" || /^unknown$/i.test(String(out.teamSize ?? ""))) {
    out.teamSize = null;
  } else if (typeof out.teamSize === "string") {
    const parsed = Number(out.teamSize.replace(/[^\d]/g, ""));
    out.teamSize = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  if (typeof out.remoteFriendly === "string") {
    const value = out.remoteFriendly.toLowerCase();
    out.remoteFriendly = /^(true|yes|remote)$/.test(value)
      ? true
      : /^(false|no|onsite|office)$/.test(value)
        ? false
        : null;
  }

  if (out.evidence && !Array.isArray(out.evidence)) out.evidence = [out.evidence];

  if (typeof out.description !== "string" || !out.description.trim()) {
    out.description = "No verified description available.";
  }
  if (typeof out.fitReason !== "string" || !out.fitReason.trim()) {
    out.fitReason = "The company's work appears relevant to the skills and roles in your resume.";
  }

  return out;
}

function evidenceUrlKey(value: string) {
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|ref|source)$/i.test(key)) url.searchParams.delete(key);
  }
  if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}

function sameCompanyName(
  left: Pick<ResearchedCompany, "name">,
  right: { name: string }
) {
  const leftName = normalizeCompanyName(left.name);
  return Boolean(leftName) && leftName === normalizeCompanyName(right.name);
}

/**
 * Same-name companies on different known domains are different businesses
 * (taurgo.in vs taurgo.com). Only fall back to a name match when at least one
 * side has no known domain.
 */
function sameResearchCompany(
  left: Pick<ResearchedCompany, "name" | "website">,
  right: { name: string; website?: string | null }
) {
  const leftDomain = registrableDomain(left.website ?? null);
  const rightDomain = registrableDomain(right.website ?? null);
  if (leftDomain && rightDomain) return leftDomain === rightDomain;
  return companyMatches(left, right) || sameCompanyName(left, right);
}

function isExcludedCompany(company: Pick<ResearchedCompany, "name" | "website">, exclude: ExcludedCompany[]) {
  // Match on domain, and on normalised name only when a domain is unknown, so
  // a same-name company on a different domain is not silently hidden.
  return exclude.some((seen) => sameResearchCompany(company, seen));
}

/**
 * Deterministic quality guard for research results. The prompt already asks
 * for real product companies, but models occasionally slip in recruitment
 * agencies, outsourcing shops, job boards, directories or listicle pages.
 * Those are never useful outreach targets, and a filled card with a fake
 * "company" is worse than a shorter shortlist. Keep this conservative:
 * reject only when the name/description makes the category explicit.
 */
const HARD_EXCLUDE_COMPANY_TEXT = new RegExp(
  [
    "job\\s*board", "job\\s*(listing|listings|search|site)", "recruit(ment|ing)?\\s+(agency|firm|company|platform|service)",
    "staffing\\s+(agency|firm|company|service)", "talent\\s+(agency|acquisition\\s+firm)",
    "headhunt(ing|er)", "outsourc(ing|ed)\\s+(company|firm|services|partner)",
    "it\\s+(services|consulting|consultancy)\\s+(company|firm)",
    "software\\s+(development|outsourcing)\\s+(agency|company|firm)",
    "digital\\s+(marketing|design|web)?\\s*agency", "web\\s+design\\s+agency", "marketing\\s+agency",
    "holding\\s+company", "shell\\s+company",
    "top\\s+\\d+\\s+.*companies", "best\\s+.*companies\\s+to\\s+work", "companies\\s+to\\s+watch",
    "directory\\s+of\\s+.*companies", "list\\s+of\\s+.*companies", "startup\\s+directory"
  ].join("|"),
  "i"
);

export function isLowQualityCompany(company: Pick<ResearchedCompany, "name" | "description" | "industry">): boolean {
  const name = company.name.trim();
  const description = company.description.trim();
  if (!name || !/[a-z0-9]/i.test(name)) return true;
  if (/^company$/i.test(name)) return true;
  if (/is a company you could work with/i.test(description)) return true;
  if (/no verified (company )?description/i.test(description)) return true;
  const combined = `${name} ${description} ${company.industry}`;
  if (HARD_EXCLUDE_COMPANY_TEXT.test(combined)) return true;
  // A name that is explicitly a jobs/careers/recruiting brand is only kept
  // when the description does not confirm that it is the product category.
  if (/\b(jobs?|careers?|recruit(ing|ment)?|staffing|hiring)\b/i.test(name) &&
    /\b(job board|job listings?|job search|recruit(ing|ment)?|staffing|hiring platform|careers site|placement)\b/i.test(description)) {
    return true;
  }
  return false;
}

function emptyEnrichment(): CompanyEnrichment {
  return {
    logoUrl: null,
    fundingStage: null,
    fundingTotal: null,
    investors: [],
    ycBatch: null,
    ycUrl: null,
    wellfoundUrl: null,
    linkedinUrl: null,
    twitterUrl: null,
    crunchbaseUrl: null,
    careersUrl: null,
    jobBoardUrls: [],
    founders: [],
    foundedYear: null,
    technologies: [],
    hiringSignals: null,
    matchReasons: []
  };
}

/** Merge model-provided enrichment with safe defaults. */
export function normalizeEnrichment(raw: Partial<CompanyEnrichment> | undefined | null): CompanyEnrichment {
  const base = emptyEnrichment();
  if (!raw) return base;
  return {
    logoUrl: raw.logoUrl ?? base.logoUrl,
    fundingStage: raw.fundingStage ?? base.fundingStage,
    fundingTotal: raw.fundingTotal ?? base.fundingTotal,
    investors: raw.investors ?? base.investors,
    ycBatch: raw.ycBatch ?? base.ycBatch,
    ycUrl: raw.ycUrl ?? base.ycUrl,
    wellfoundUrl: raw.wellfoundUrl ?? base.wellfoundUrl,
    linkedinUrl: raw.linkedinUrl ?? base.linkedinUrl,
    twitterUrl: raw.twitterUrl ?? base.twitterUrl,
    crunchbaseUrl: raw.crunchbaseUrl ?? base.crunchbaseUrl,
    careersUrl: raw.careersUrl ?? base.careersUrl,
    jobBoardUrls: raw.jobBoardUrls ?? base.jobBoardUrls,
    founders: raw.founders ?? base.founders,
    foundedYear: raw.foundedYear ?? base.foundedYear,
    technologies: raw.technologies ?? base.technologies,
    hiringSignals: raw.hiringSignals ?? base.hiringSignals,
    matchReasons: raw.matchReasons ?? base.matchReasons
  };
}

export async function researchCompanies(input: {
  profile: ResumeProfile;
  prompt: string;
  filters: ResearchFilters;
  modelId: string;
  excludeCompanies?: ExcludedCompany[];
  onEvent?: (event: ResearchProgressEvent) => void;
}) {
  if (!isWebSearchConfigured()) {
    throw new WebSearchError("not_configured");
  }

  const emit = (event: ResearchProgressEvent) => {
    try {
      input.onEvent?.(event);
    } catch {
      // Never let a progress listener break the run.
    }
  };
  const emitStage = (stage: ResearchStage, message: string) => emit({ type: "stage", stage, message });

  const excluded = input.excludeCompanies ?? [];
  // The prompt often names a country ("US startups") without the user setting
  // the location filter. Treat that as a hard location constraint too.
  const promptCountries = input.filters.locations.length === 0
    ? inferCountriesFromPrompt(input.prompt)
    : [];
  const effectiveFilters: ResearchFilters = promptCountries.length > 0
    ? { ...input.filters, locations: promptCountries }
    : input.filters;
  const searchLocation = inferSearchLocation(effectiveFilters.locations, input.profile.location);
  // Rotate query angles per run so the same brief explores new ground.
  const runSeed = Math.floor(Math.random() * 997);
  // Ask for a buffer so companies already seen can be dropped while still
  // filling the requested result count with genuinely new matches.
  const requestedCount = Math.min(30, Math.max(effectiveFilters.resultLimit + 8, 12));

  const attempts: ProviderAttempt[] = [];
  const providersUsed = new Set<WebSearchProvider>();
  const providerFailures = new Map<WebSearchProvider, number>();
  let lastSearchError: WebSearchError | null = null;

  // If a provider fails twice in one run, stop sending it more work so the
  // remaining queries fail over quickly instead of waiting on the same outage.
  function providersForSearch() {
    const configured = configuredSearchProviders();
    const healthy = configured.filter((provider) => (providerFailures.get(provider) ?? 0) < 2);
    return healthy.length > 0 ? healthy : configured;
  }

  function recordProviderAttempts(list: ProviderAttempt[]) {
    for (const attempt of list) {
      if (attempt.ok) {
        providerFailures.set(attempt.provider, 0);
        continue;
      }
      const previous = providerFailures.get(attempt.provider) ?? 0;
      const failures = previous +
        (attempt.error === "network_error" || attempt.error === "provider_unavailable" ? 2 : 1);
      providerFailures.set(attempt.provider, failures);
      console.warn(`[research] ${attempt.provider} failed (${attempt.error ?? "unknown"}) after ${attempt.durationMs}ms.`);
      if (previous < 2 && failures >= 2) {
        emitStage("fallback", `${attempt.provider} is struggling — prioritizing the other live-search providers for the rest of this run…`);
      }
    }
  }

  async function collectEvidence(variant: number) {
    const queries = buildSearchQueries({ ...input, filters: effectiveFilters, exclude: excluded, variant, seed: runSeed });
    emitStage("searching", variant === 0
      ? `Searching live sources with ${queries.length} targeted queries…`
      : "Re-searching from fresh angles to avoid companies you already saw…");

    // Keep provider load bounded: eight browser searches at once is what made
    // every provider time out together in earlier runs.
    const searchResults = await mapWithConcurrency(queries, 4, async (query) => {
      try {
        const outcome = await searchWeb(query, {
          limit: 8,
          purpose: input.prompt,
          location: searchLocation,
          language: "en",
          page: variant,
          providers: providersForSearch()
        });
        for (const attempt of outcome.attempts) {
          attempts.push(attempt);
          emit({ type: "provider", attempt });
          if (attempt.ok) providersUsed.add(attempt.provider);
        }
        if (outcome.cached && outcome.provider) {
          providersUsed.add(outcome.provider);
          emitStage("fallback", "Live search is unavailable right now — reusing a recent cached result for this query…");
        }
        recordProviderAttempts(outcome.attempts);
        return outcome.results;
      } catch (error) {
        if (error instanceof WebSearchError) {
          lastSearchError = error;
          for (const attempt of error.attempts) {
            attempts.push(attempt);
            emit({ type: "provider", attempt });
          }
          recordProviderAttempts(error.attempts);
          if (error.attempts.some((attempt) => attempt.error === "invalid_api_key")) {
            emitStage("fallback", "A provider key was rejected — switching to the next live-search provider…");
          } else {
            emitStage("fallback", "Primary provider struggled — failing over to the backup provider…");
          }
        }
        return [] as SearchEvidence[];
      }
    });

    const evidenceByUrl = new Map<string, SearchEvidence>();
    for (const resultSet of searchResults) {
      for (const result of resultSet) evidenceByUrl.set(evidenceUrlKey(result.url), result);
    }
    return evidenceByUrl;
  }

  emitStage("generating", "Preparing the research brief from your resume and filters…");

  const evidenceByUrl = await collectEvidence(0);
  if (evidenceByUrl.size === 0) {
    if (lastSearchError) throw lastSearchError;
    throw new ResearchResultsError();
  }

  const profileContext = {
    headline: input.profile.headline,
    summary: input.profile.summary,
    skills: input.profile.skills,
    roles: input.profile.roles,
    industries: input.profile.industries,
    achievements: input.profile.achievements,
    projects: input.profile.projects,
    location: input.profile.location,
    yearsExperience: input.profile.yearsExperience
  };

  async function synthesize(
    evidence: Map<string, SearchEvidence>,
    alreadySeen: ExcludedCompany[],
    breadth = false
  ) {
    emitStage(
      "synthesizing",
      breadth
        ? "Extracting every remaining company from the live evidence…"
        : "Extracting company, funding, founder and hiring details from live evidence…"
    );
    // Evidence is snippets, not whole pages. Keep enough of each result to
    // identify a company and trim the total so a wide search does not drown
    // the model in duplicate boilerplate.
    const MAX_EVIDENCE = breadth ? 120 : 48;
    const MAX_EVIDENCE_CHARS = breadth ? 800 : 900;
    const searchEvidence = [...evidence.values()]
      .slice(0, MAX_EVIDENCE)
      .map(({ title, url, content }) => ({ title, url, content: content.slice(0, MAX_EVIDENCE_CHARS) }));
    const seenNames = alreadySeen.slice(0, 150).map((company) => company.name);
    const fullPromptParts = [
      "You are ApplyEmail's evidence-first deep company research analyst.",
      "You are researching real companies for a person who may apply or contact them directly, including when no job is advertised.",
      "Use only the supplied live web search results. Do not invent company names, domains, facts, team sizes, funding, investors, founders, hiring status, or technologies. If a fact is not supported by the evidence, return null (or an empty array) for it.",
      "QUALITY BAR — this is a shortlist, not a link dump: return only companies a thoughtful person would actually want to work at or contact. A smaller list of strong, real product companies beats a long list of weak matches. Return at least 8 distinct companies when the evidence supports them, up to the requested count.",
      "ONLY INCLUDE a company when the evidence shows (a) it is a real operating business, (b) what product or service it builds, and (c) an official website or a credible independent profile. Prefer its official site plus a credible independent source (funding coverage, YC/Wellfound profile, company LinkedIn, or a specific job posting).",
      "EXCLUDE these — they are not employers the candidate should cold-email: recruitment/staffing/talent agencies, outsourcing or dev shops, IT services/consultancies, web/design/marketing agencies, holding companies and shell entities, job boards, directories and listicle/“top companies” pages, media/blogs/newsletters, course/coaching/bootcamp businesses, and crypto/DAO projects with no real product or team. Also exclude companies whose only presence is a profile page or a single directory mention.",
      "DIVERSITY: return distinct companies, not ten variations of the same business, subsidiary, product line or rebrand. Never return the same company twice under different names, domains or descriptions.",
      "For `website`, return the company's OFFICIAL homepage copied from the supplied results (a result URL on the company's own domain). NEVER invent or guess a domain, and never put a directory/profile URL (LinkedIn company page, Crunchbase, Wellfound, Dealroom, YC company page, job-board posting) in `website`. The system verifies every website live (DNS + HTTP) and drops unverified ones — a guessed domain will simply be removed, so only return domains the evidence proves.",
      "When evidence supports it, extract: official company logo URL, funding stage and total raised, named investors, YC batch and YC profile link, Wellfound profile, LinkedIn company page, Twitter/X profile, Crunchbase profile, founded year, technologies stated in the evidence, careers page, remote job-board links, named founders with roles and LinkedIn URLs, and any hiring signal (a specific open role or a careers page that lists roles).",
      "Do not infer funding, YC membership, founder names, or hiring from absence of evidence. Leave those fields null/empty instead. Never fabricate a logo URL or social profile.",
      "Do not require a published job opening for a company to qualify. Hiring evidence helps the user decide whether to apply or make a direct approach; it must not exclude an otherwise relevant company.",
      "Treat only the structured filters below as hard constraints. The written request describes priorities and relevance; do not turn preferences into extra hard filters. Unknown team size is allowed and must not exclude a company: only reject when a known team size exceeds the maximum.",
      "Write `description` as 1-2 concrete sentences: what the company builds, who it serves and (only if evidenced) what makes it distinctive. Never use filler such as 'is a company you could work with' or 'is a leading provider'.",
      "Score fit HONESTLY from the provided resume profile: 85-100 only for an unusually direct match (same domain, stack and seniority), 65-84 for a strong plausible match, 45-64 for a stretch, below 45 for a weak match you should usually omit. Do not inflate scores. Provide 2-4 short matchReasons that each cite a concrete overlap between the company's product/engineering work and a specific resume skill, role or achievement.",
      seenNames.length > 0
        ? `The user has ALREADY SEEN these companies in earlier searches: ${JSON.stringify(seenNames)}. Prefer companies NOT in this list, but duplicates are filtered automatically afterwards: do NOT return an empty companies array just because some evidence is about them. Always return every distinct company the evidence supports.`
        : "This is the user's first search, so any verified company is fine.",
      `Return only valid JSON with this exact shape: ${JSON.stringify({
        companies: [{
          name: "Company name",
          website: "https://company.example",
          description: "What the company builds",
          industry: "Industry",
          location: "Location or empty string",
          teamSize: "integer or null",
          remoteFriendly: "boolean or null",
          fitReason: "Specific evidence-based fit",
          score: "integer from 0 to 100",
          enrichment: {
            logoUrl: "https://… or null",
            fundingStage: "Pre-seed | Seed | Series A | … or null",
            fundingTotal: "e.g. $12M or null",
            investors: ["Named investor"],
            ycBatch: "e.g. W23 or null",
            ycUrl: "https://www.ycombinator.com/companies/… or null",
            wellfoundUrl: "https://wellfound.com/company/… or null",
            linkedinUrl: "https://www.linkedin.com/company/… or null",
            twitterUrl: "https://x.com/… or null",
            crunchbaseUrl: "https://www.crunchbase.com/organization/… or null",
            careersUrl: "https://company.example/careers or null",
            jobBoardUrls: ["https://…"],
            founders: [{ name: "Founder name", role: "CEO", linkedinUrl: "https://… or null" }],
            foundedYear: "integer or null",
            technologies: ["Technology named in the evidence"],
            hiringSignals: "One sentence describing a specific hiring signal, or null",
            matchReasons: ["Concrete overlap with the candidate's resume"]
          },
          evidence: [{ title: "Source title", url: "Exact supplied URL", content: "Supporting excerpt" }]
        }]
      })}`,
      `User's research request:\n${input.prompt}`,
      `Hard filters:\n${JSON.stringify(effectiveFilters)}`,
      `Resume profile:\n${JSON.stringify(profileContext)}`,
      `Search results:\n${JSON.stringify(searchEvidence)}`,
      `Return up to ${requestedCount} distinct companies. Do not stop after one or two companies if other strong companies are supported by the evidence. Prefer a complete, trustworthy shortlist over padding: it is fine to return fewer when the evidence does not support more. Rank the strongest fits first.`
    ];

    // Breadth pass: all the filtering and validation below is shared, but the
    // task is deliberately easier so the model lists companies it skipped
    // while trying to fill every enrichment field.
    const breadthPromptParts = [
      "You extract real product companies from live web search results. This is a breadth pass: list every distinct company the evidence supports, even if funding, team size or founders are unknown — but only when it is a real business a candidate could work at.",
      "Use only the supplied results. Do not invent company names, domains or facts. Leave unknown details null or empty.",
      "SKIP recruitment/staffing/talent agencies, outsourcing and dev shops, IT services/consultancies, design/marketing agencies, holding companies, job boards, directories and listicle pages, media/blogs, course/coaching businesses, and crypto/DAO projects with no real product.",
      "Include a company when the evidence shows it exists and what it builds. A credible profile or job board is enough when the official site is not in the results.",
      "For `website`, copy the official homepage only from the supplied results (a URL on the company's own domain). Never guess a domain and never use a directory/profile URL as the website — guesses are verified live and dropped.",
      "Write `description` as 1-2 concrete sentences about what the company builds and who it serves; never use filler like 'is a company you could work with'. Score fit honestly from the resume (85+ only for a direct match; omit weak matches below 45). Write 1-3 short match reasons citing specific resume overlap.",
      seenNames.length > 0
        ? `Do not return these already-known companies: ${JSON.stringify(seenNames)}.`
        : "",
      `Return only valid JSON with this exact shape: ${JSON.stringify({
        companies: [{
          name: "Company name",
          website: "https://company.example",
          description: "What the company builds",
          industry: "Industry",
          location: "Location or empty string",
          teamSize: "integer or null",
          remoteFriendly: "boolean or null",
          fitReason: "Specific resume-grounded fit",
          score: "integer from 0 to 100",
          enrichment: {},
          evidence: [{ title: "Source title", url: "Exact supplied URL", content: "Supporting excerpt" }]
        }]
      })}`,
      `User's research request:\n${input.prompt}`,
      `Hard filters:\n${JSON.stringify(effectiveFilters)}`,
      `Resume profile:\n${JSON.stringify({
        headline: profileContext.headline,
        skills: profileContext.skills.slice(0, 12),
        roles: profileContext.roles,
        industries: profileContext.industries
      })}`,
      `Search results:\n${JSON.stringify(searchEvidence)}`,
      `Return at least ${requestedCount} distinct companies when the evidence supports them.`
    ].filter(Boolean);
    const promptParts = breadth ? breadthPromptParts : fullPromptParts;

    let parsedCompanies: unknown[] | null = null;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const prompt = attempt === 0
        ? promptParts.join("\n\n")
        : `${promptParts.join("\n\n")}\n\nYour previous reply could not be parsed. Return ONLY one valid JSON object with no markdown, no code fences, no commentary, and no trailing text.`;
      try {
        const response = await invokeWithModelFallback(input.modelId, (model) => model.invoke(prompt));
        const rawResults = modelResponseSchema.safeParse(parseJsonResponse(extractModelText(response.content)));
        if (rawResults.success) {
          parsedCompanies = rawResults.data.companies;
          break;
        }
        lastError = new ResearchSynthesisError("invalid_json");
      } catch (error) {
        lastError = error;
      }
    }
    if (parsedCompanies === null) {
      throw lastError instanceof ResearchSynthesisError
        ? lastError
        : new ResearchSynthesisError("invalid_json");
    }

    const candidates = parsedCompanies.flatMap((candidate) => {
      const record = asRecord(candidate) ?? {};
      const prepared = breadth
        ? coerceCandidate({
            ...record,
            score: typeof record.score === "number" ? record.score : 50,
            fitReason: typeof record.fitReason === "string" && record.fitReason.trim()
              ? record.fitReason
              : "Matched from the live search results for your request.",
            teamSize: record.teamSize ?? null,
            remoteFriendly: record.remoteFriendly ?? null
          })
        : coerceCandidate(candidate);
      const parsed = researchedCompaniesSchema.shape.companies.element.safeParse(prepared);
      return parsed.success ? [parsed.data] : [];
    });
    if (parsedCompanies.length > 0 && candidates.length === 0) {
      console.warn("Company research candidates were all rejected by the result schema.", {
        returned: parsedCompanies.length,
        first: JSON.stringify(parsedCompanies[0]).slice(0, 500)
      });
      throw new ResearchSynthesisError("invalid_results");
    }

    const counters = {
      returned: parsedCompanies.length,
      rejectedBySchema: parsedCompanies.length - candidates.length,
      candidates: candidates.length,
      alreadySeen: 0,
      lowQuality: 0,
      weakFit: 0,
      noVerifiedEvidence: 0,
      teamSizeFilter: 0,
      remoteFilter: 0,
      industryFilter: 0,
      locationFilter: 0
    };
    const allowedEvidence = candidates.map((company) => {
      if (isExcludedCompany(company, alreadySeen)) {
        counters.alreadySeen += 1;
        return null;
      }
      if (isLowQualityCompany(company)) {
        counters.lowQuality += 1;
        return null;
      }
      // A genuinely weak fit is worse than a shorter shortlist: the model is
      // told to omit below 45, so a score this low means it slipped through.
      // Keep the threshold conservative (a stretch is still useful).
      if (company.score < 40) {
        counters.weakFit += 1;
        return null;
      }
      const companyEvidence = company.evidence.flatMap((source) => {
        const found = evidence.get(evidenceUrlKey(source.url));
        return found ? [{ title: found.title, url: found.url, content: found.content }] : [];
      });
      if (companyEvidence.length === 0) {
        counters.noVerifiedEvidence += 1;
        return null;
      }
      if (effectiveFilters.maxTeamSize !== null &&
        company.teamSize !== null && company.teamSize > effectiveFilters.maxTeamSize) {
        counters.teamSizeFilter += 1;
        return null;
      }
      if (effectiveFilters.remoteFriendly && company.remoteFriendly !== true) {
        counters.remoteFilter += 1;
        return null;
      }
      if (effectiveFilters.industries.length > 0 && !effectiveFilters.industries.some((industry) =>
        `${company.industry} ${company.description}`.toLowerCase().includes(industry.toLowerCase())
      )) {
        counters.industryFilter += 1;
        return null;
      }
      if (effectiveFilters.locations.length > 0 && !effectiveFilters.locations.some((location) =>
        locationMatches(company.location, location)
      )) {
        counters.locationFilter += 1;
        return null;
      }
      return {
        ...company,
        enrichment: normalizeEnrichment(company.enrichment),
        evidence: companyEvidence
      };
    }).filter((company): company is NonNullable<typeof company> => company !== null);

    const uniqueCompanies: typeof allowedEvidence = [];
    for (const company of allowedEvidence) {
      const duplicateIndex = uniqueCompanies.findIndex((existing) =>
        sameResearchCompany(company, existing)
      );
      if (duplicateIndex === -1) {
        uniqueCompanies.push(company);
      } else if (company.score > uniqueCompanies[duplicateIndex]!.score) {
        uniqueCompanies[duplicateIndex] = company;
      }
    }
    console.info("Company research result validation.", {
      searchSources: evidence.size,
      ...counters,
      passedFilters: allowedEvidence.length,
      uniqueMatches: uniqueCompanies.length
    });
    return uniqueCompanies;
  }

  let companies = await synthesize(
    evidenceByUrl,
    excluded.map(({ name, website }) => ({ name, website }))
  );
  const allEvidence = new Map(evidenceByUrl);

  // If the first pass was dominated by already-seen companies, search from
  // fresh angles and later result pages, then merge in whatever genuinely new
  // companies the extra evidence supports. Two refresh passes because one is
  // often not enough after a long history of searches.
  for (let variant = 1; variant <= 2 && companies.length < effectiveFilters.resultLimit; variant += 1) {
    try {
      const extraEvidence = await collectEvidence(variant);
      if (extraEvidence.size === 0) continue;
      for (const [key, value] of extraEvidence) allEvidence.set(key, value);
      const retried = await synthesize(extraEvidence, [
        ...excluded.map(({ name, website }) => ({ name, website })),
        ...companies.map(({ name, website }) => ({ name, website }))
      ]);
      for (const company of retried) {
        if (!companies.some((existing) =>
          sameResearchCompany(company, existing)
        )) {
          companies.push(company);
        }
      }
    } catch (error) {
      // The refresh pass is a bonus. Keep whatever fresh companies the earlier
      // passes found instead of failing the whole search.
      console.warn(`Company research refresh pass ${variant} failed; keeping current results.`, error);
    }
  }

  // Expansion passes: the model tends to stop after a few companies even when
  // the evidence covers more. Ask again for additional ones (only the current
  // shortlist is passed as "seen", not the user's whole history) and merge.
  for (let extraPass = 0; extraPass < 2 && companies.length < effectiveFilters.resultLimit && allEvidence.size > 0; extraPass += 1) {
    try {
      const more = await synthesize(
        allEvidence,
        companies.map(({ name, website }) => ({ name, website }))
      );
      let added = 0;
      for (const company of more) {
        if (isExcludedCompany(company, excluded)) continue;
        if (companies.some((existing) =>
          sameResearchCompany(company, existing)
        )) continue;
        companies.push(company);
        added += 1;
      }
      if (added === 0) break;
    } catch (error) {
      console.warn("Company research expansion pass failed.", error);
      break;
    }
  }

  // Breadth pass: fill the remaining slots with real companies the detailed
  // passes skipped because their enrichment was incomplete.
  if (companies.length < effectiveFilters.resultLimit && allEvidence.size > 0) {
    try {
      const breadth = await synthesize(
        allEvidence,
        [...excluded, ...companies].map(({ name, website }) => ({ name, website })),
        true
      );
      for (const company of breadth) {
        if (companies.some((existing) =>
          sameResearchCompany(company, existing)
        )) continue;
        companies.push(company);
      }
    } catch (error) {
      console.warn("Company research breadth pass failed.", error);
    }
  }

  emitStage("enriching", "Calculating resume match scores and assembling company cards…");
  companies = companies.filter((company) => !isExcludedCompany(company, excluded) && !isLowQualityCompany(company));
  companies.sort((left, right) => right.score - left.score);

  if (companies.length === 0 && excluded.length > 0) {
    throw new ResearchResultsError(
      "Every company this search found has already appeared in your earlier searches. Try a broader prompt, a different industry or location, or search again later for fresh results."
    );
  }

  // Website verification (real-or-nothing): every company website is
  // proven live (DNS + HTTP, no directory hosts, no cross-domain
  // redirects) or corroborated by the search evidence before it can be
  // shown. Unverified websites become "" — never a wrong link. Social /
  // careers enrichment URLs are likewise host-checked.
  const evidenceUrls = [...allEvidence.values()].map((e) => e.url);
  // When the user's prompt names a domain (an email address, a URL, or a bare
  // hostname such as "taurgo.in"), pin the matching company to that exact
  // domain. Otherwise a same-name company on another TLD can win verification
  // and every downstream email inherits the wrong company.
  const promptDomains = domainsMentionedInText(input.prompt);
  const websiteCandidates = companies.map((company) => {
    const anchor = promptDomains.find((domain) => domainNameMatchesCompany(domain, company.name));
    const companyDomain = registrableDomain(company.website);
    // Pin only when the model gave no website or already named this exact
    // domain. A known sibling domain (taurgo.com) stays separate instead of
    // being relabelled as taurgo.in — two domains, two companies.
    if (anchor && (!companyDomain || companyDomain === anchor)) {
      return { website: `https://${anchor}`, name: company.name };
    }
    return { website: company.website, name: company.name };
  });
  const verifiedWebsites = await verifyCompanyWebsites(websiteCandidates, evidenceUrls);
  companies = companies.map((company, index) => {
    const website = verifiedWebsites[index] ?? "";
    const enrichment = company.enrichment;
    if (!enrichment) return { ...company, website };
    const websiteDomain = registrableDomain(website);
    return {
      ...company,
      website,
      enrichment: {
        ...enrichment,
        linkedinUrl: sanitizeSocialUrl(enrichment.linkedinUrl, ["linkedin.com"]),
        twitterUrl: sanitizeSocialUrl(enrichment.twitterUrl, ["x.com", "twitter.com"]),
        crunchbaseUrl: sanitizeSocialUrl(enrichment.crunchbaseUrl, ["crunchbase.com"]),
        ycUrl: sanitizeSocialUrl(enrichment.ycUrl, ["ycombinator.com"]),
        wellfoundUrl: sanitizeSocialUrl(enrichment.wellfoundUrl, ["wellfound.com"]),
        careersUrl: websiteDomain && registrableDomain(enrichment.careersUrl) === websiteDomain
          ? sanitizeSocialUrl(enrichment.careersUrl, [websiteDomain])
          : null,
        jobBoardUrls: (enrichment.jobBoardUrls ?? []).flatMap((url) => {
          const clean = sanitizeSocialUrl(url, [
            "linkedin.com", "wellfound.com", "greenhouse.io", "lever.co", "workable.com",
            "ashbyhq.com", "smartrecruiters.com", "jobvite.com", "workday.com", "icims.com",
            ...(websiteDomain ? [websiteDomain] : [])
          ]);
          return clean ? [clean] : [];
        }),
      }
    };
  });

  emitStage("done", "Research complete.");

  return {
    companies: companies.slice(0, effectiveFilters.resultLimit),
    providersUsed: [...providersUsed],
    providerTrace: summarizeProviderTrace(attempts),
    attempts: attempts.length
  };
}

export type ResearchCompaniesResult = Awaited<ReturnType<typeof researchCompanies>>;
