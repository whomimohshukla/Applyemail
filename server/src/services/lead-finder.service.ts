import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { bumpCacheVersion } from "./cache.service.js";
import { findOrCreateCompanyLead } from "./company-leads.service.js";
import { searchTavily, type SearchEvidence } from "./company-research.agent.js";
import {
  getContactOutKey,
  saveDiscoveredContacts,
  type DiscoveredPerson
} from "./outreach.service.js";
import {
  resumeProfileSchema,
  type ResumeProfile
} from "./research.schemas.js";
import { invokeWithModelFallback } from "./resume.service.js";
import { hasPremiumAccess } from "./subscription.service.js";
import {
  companyNameFromDomain,
  domainNameMatchesCompany,
  fetchPublicPageSnapshot,
  isDirectoryHost,
  registrableDomain,
  verifyCompanyWebsite
} from "./website-verify.service.js";

/**
 * Lead Finder: paste any pointer to a company or person (LinkedIn URL,
 * company website, person name, company name), resolve the real company,
 * gather public evidence and rank the best-fit important person to contact.
 *
 * Everything is anchored to the company's domain (or given LinkedIn page)
 * so same-name companies on other domains are never mixed in.
 */

export class LeadFinderError extends Error {
  constructor(message: string, readonly status = 404) {
    super(message);
    this.name = "LeadFinderError";
  }
}

const DIRECTORY_HOSTS = new Set([
  "linkedin.com",
  "crunchbase.com",
  "wellfound.com",
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "glassdoor.com",
  "indeed.com",
  "zoominfo.com",
  "rocketreach.co",
  "theorg.com"
]);

function safeOrigin(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (!url.hostname.includes(".")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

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

function linkedinProfileUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
    if (!/^\/in\/[^/]+\/?$/i.test(url.pathname)) return null;
    const slug = url.pathname.split("/").filter(Boolean)[1];
    if (!slug) return null;
    return `https://www.linkedin.com/in/${slug.toLowerCase()}`;
  } catch {
    return null;
  }
}

function linkedinCompanyUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0]?.toLowerCase() !== "company" || !segments[1]) return null;
    return `https://www.linkedin.com/company/${segments[1].toLowerCase()}`;
  } catch {
    return null;
  }
}

function titleFromSlug(slug: string) {
  return slug
    .replace(/-\d+$/, "")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
    .trim();
}

type ParsedLeadInput =
  | { kind: "person-linkedin"; url: string; slug: string; nameGuess: string }
  | { kind: "company-linkedin"; url: string; slug: string; nameGuess: string }
  | { kind: "website"; url: string; domain: string; nameGuess: string }
  | { kind: "text"; text: string; nameGuess: string };

function parseLeadInput(raw: string): ParsedLeadInput {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2) {
    throw new LeadFinderError("Paste a LinkedIn URL, company website, person name, or company name.", 400);
  }
  if (trimmed.length > 500) {
    throw new LeadFinderError("That input is too long. Paste a single link or name (up to 500 characters).", 400);
  }

  const isSingleToken = !/\s/.test(trimmed);
  const looksLikeUrl = isSingleToken && /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[:/?#].*)?$/i.test(trimmed);

  if (looksLikeUrl) {
    let parsed: URL;
    try {
      parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      throw new LeadFinderError("That doesn't look like a valid URL. Check the link and try again.", 400);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new LeadFinderError("Only http(s) links can be searched.", 400);
    }
    const host = parsed.hostname.replace(/^www\./i, "").replace(/\.$/, "").toLowerCase();
    if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
      const segments = parsed.pathname.split("/").filter(Boolean);
      const first = segments[0]?.toLowerCase() ?? "";
      const slug = segments[1]?.toLowerCase() ?? "";
      if (first === "in" && slug) {
        return {
          kind: "person-linkedin",
          url: linkedinProfileUrl(parsed.href) ?? `https://www.linkedin.com/in/${slug}`,
          slug,
          nameGuess: titleFromSlug(slug)
        };
      }
      if (first === "company" && slug) {
        return {
          kind: "company-linkedin",
          url: linkedinCompanyUrl(parsed.href) ?? `https://www.linkedin.com/company/${slug}`,
          slug,
          nameGuess: titleFromSlug(slug)
        };
      }
      throw new LeadFinderError(
        "Paste a LinkedIn person profile (/in/…) or company page (/company/…) link.",
        400
      );
    }
    const domain = registrableDomain(host);
    if (!domain) {
      throw new LeadFinderError("That doesn't look like a valid website URL.", 400);
    }
    if (DIRECTORY_HOSTS.has(domain) || isDirectoryHost(domain)) {
      throw new LeadFinderError(
        "That looks like a directory link. Paste the company's own website or LinkedIn page.",
        400
      );
    }
    return {
      kind: "website",
      url: parsed.origin,
      domain,
      nameGuess: companyNameFromDomain(domain) || host
    };
  }

  const text = trimmed.slice(0, 200);
  return {
    kind: "text",
    text,
    nameGuess: text
  };
}

function addSnapshotEvidence(
  store: Map<string, SearchEvidence>,
  url: string,
  title: string,
  content: string
) {
  const cleanTitle = title.trim().slice(0, 300) || "Public page";
  const cleanContent = content.replace(/\s+/g, " ").trim().slice(0, 2_200);
  if (!cleanContent) return;
  store.set(evidenceKey(url), { title: cleanTitle, url, content: cleanContent });
}

function addSearchResults(store: Map<string, SearchEvidence>, results: SearchEvidence[]) {
  for (const result of results) {
    const url = result.url?.trim();
    if (!url || !safeOrigin(url)) continue;
    const key = evidenceKey(url);
    if (store.has(key)) continue;
    store.set(key, {
      title: (result.title || url).slice(0, 300),
      url,
      content: (result.content ?? "").slice(0, 1_800)
    });
  }
}

async function runSearchQueries(queries: string[]) {
  const unique = [...new Set(queries.map((query) => query.trim().slice(0, 300)).filter((query) => query.length > 2))]
    .slice(0, 6);
  if (unique.length === 0) return [];
  const settled = await Promise.allSettled(unique.map((query) => searchTavily(query)));
  const results: SearchEvidence[] = [];
  let lastError: unknown;
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      results.push(...outcome.value);
    } else {
      lastError = outcome.reason;
    }
  }
  if (results.length === 0 && lastError) throw lastError;
  return results;
}

function selectEvidenceForModel(
  store: Map<string, SearchEvidence>,
  options: { domain?: string | null; priorityUrls?: Array<string | null | undefined>; limit?: number }
) {
  const priority = new Set(
    (options.priorityUrls ?? [])
      .filter((url): url is string => Boolean(url))
      .map((url) => evidenceKey(url))
  );
  const scored = [...store.values()].map((result, index) => {
    const domain = registrableDomain(result.url);
    let score = 0;
    if (options.domain && domain === options.domain) score += 120;
    if (priority.has(evidenceKey(result.url))) score += 90;
    if (domain === "linkedin.com") score += 30;
    if (/linkedin\.com\/in\//i.test(result.url)) score += 10;
    if (options.domain && (result.title.includes(options.domain) || result.content.includes(options.domain))) score += 20;
    return { result, domain, score, index };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  // Keep a balanced evidence set: a handful of official-site pages, several
  // LinkedIn person profiles, the company page, and other corroborating
  // sources. Without per-bucket caps, site: queries on large company domains
  // can fill every slot and hide the LinkedIn profiles holding real names.
  const limit = options.limit ?? 12;
  const quotas = { company: 4, liPerson: 5, liCompany: 2, other: 4 };
  const counts = { company: 0, liPerson: 0, liCompany: 0, other: 0 };
  const picked: typeof scored = [];
  const skipped: typeof scored = [];
  const bucketOf = (entry: (typeof scored)[number]) => {
    if (options.domain && entry.domain === options.domain) return "company" as const;
    if (entry.domain === "linkedin.com" && /\/in\//i.test(entry.result.url)) return "liPerson" as const;
    if (entry.domain === "linkedin.com" && /\/company\//i.test(entry.result.url)) return "liCompany" as const;
    return "other" as const;
  };
  for (const entry of scored) {
    if (picked.length >= limit) break;
    const bucket = bucketOf(entry);
    if (priority.has(evidenceKey(entry.result.url))) {
      picked.push(entry);
      counts[bucket] += 1;
    } else if (counts[bucket] < quotas[bucket]) {
      picked.push(entry);
      counts[bucket] += 1;
    } else {
      skipped.push(entry);
    }
  }
  for (const entry of skipped) {
    if (picked.length >= limit) break;
    picked.push(entry);
  }
  picked.sort((a, b) => b.score - a.score || a.index - b.index);
  return picked.map(({ result }) => ({
    title: result.title.slice(0, 250),
    url: result.url,
    content: result.content.slice(0, 1_350)
  }));
}

function formatEvidenceForPrompt(evidence: Array<{ title: string; url: string; content: string }>) {
  return evidence
    .map((item, index) => `[${index + 1}] ${item.title}\nURL: ${item.url}\n${item.content}`)
    .join("\n\n");
}

const modelPersonSchema = z.object({
  fullName: z.string().trim().max(120).default(""),
  position: z.string().trim().max(160).default(""),
  company: z.string().trim().max(160).default(""),
  linkedinUrl: z.string().trim().max(400).default(""),
  location: z.string().trim().max(160).default(""),
  evidenceUrl: z.string().trim().max(600).default(""),
  reason: z.string().trim().max(500).default("")
});

const modelCompanySchema = z.object({
  name: z.string().trim().max(160).default(""),
  website: z.string().trim().max(400).default(""),
  linkedinUrl: z.string().trim().max(400).default(""),
  industry: z.string().trim().max(120).default(""),
  description: z.string().trim().max(1_200).default(""),
  location: z.string().trim().max(160).default(""),
  teamSize: z.number().int().min(1).max(1_000_000).nullable().default(null)
});

const modelPersonExtrasSchema = z.object({
  fullName: z.string().trim().max(120).default(""),
  position: z.string().trim().max(160).default(""),
  companyName: z.string().trim().max(160).default(""),
  linkedinUrl: z.string().trim().max(400).default(""),
  location: z.string().trim().max(160).default(""),
  evidenceUrl: z.string().trim().max(600).default(""),
  summary: z.string().trim().max(600).default("")
});

const stageOneSchema = z.object({
  entityType: z.enum(["person", "company"]).default("company"),
  person: modelPersonExtrasSchema.default({
    fullName: "",
    position: "",
    companyName: "",
    linkedinUrl: "",
    location: "",
    evidenceUrl: "",
    summary: ""
  }),
  company: modelCompanySchema.default({
    name: "",
    website: "",
    linkedinUrl: "",
    industry: "",
    description: "",
    location: "",
    teamSize: null
  }),
  people: z.array(modelPersonSchema).max(12).default([])
});

const stageTwoSchema = z.object({
  people: z.array(modelPersonSchema).max(12).default([])
});

type StageOne = z.infer<typeof stageOneSchema>;
type ModelPerson = z.infer<typeof modelPersonSchema>;

export type LeadFinderPerson = {
  fullName: string;
  position: string;
  company: string;
  linkedinUrl: string | null;
  location: string;
  evidenceUrl: string;
  reason: string;
  fitScore: number;
  fitLabel: string;
  isBestMatch: boolean;
  isTarget: boolean;
};

export type LeadFinderCompany = {
  name: string;
  website: string | null;
  domain: string | null;
  linkedinUrl: string | null;
  industry: string;
  description: string;
  location: string;
  teamSize: number | null;
  evidence: Array<{ title: string; url: string; content: string }>;
};

export type LeadFinderResult = {
  query: string;
  inputType: "person" | "company";
  company: LeadFinderCompany;
  people: LeadFinderPerson[];
  warnings: string[];
  modelId: string;
  premium: boolean;
};

function normalizeCompanyTokens(name: string) {
  const suffixes = new Set([
    "ltd", "limited", "inc", "llc", "corp", "corporation", "gmbh", "pty", "bv", "nv",
    "sa", "sas", "srl", "oy", "ab", "plc", "llp", "lp", "co", "company"
  ]);
  const tokens = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => token !== "the");
  while (tokens.length > 1 && suffixes.has(tokens[tokens.length - 1]!)) tokens.pop();
  return tokens;
}

function companyNameMatch(targetName: string, candidateName: string | null | undefined): boolean | null {
  if (!candidateName?.trim()) return null;
  const target = normalizeCompanyTokens(targetName);
  const candidate = normalizeCompanyTokens(candidateName);
  if (target.length === 0 || candidate.length === 0) return false;
  const tJoined = target.join(" ");
  const cJoined = candidate.join(" ");
  if (tJoined === cJoined) return true;
  const minTokens = Math.min(target.length, candidate.length);
  if (
    tJoined.length >= 4 && cJoined.length >= 4 &&
    (tJoined.includes(cJoined) || cJoined.includes(tJoined)) &&
    minTokens >= 2
  ) {
    return true;
  }
  const targetSet = new Set(target);
  const candidateSet = new Set(candidate);
  const intersection = [...candidateSet].filter((token) => targetSet.has(token)).length;
  const union = new Set([...target, ...candidate]).size;
  return union > 0 && intersection / union >= 0.6;
}

function normalizePersonName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").replace(/\s+/g, " ").trim();
}

function samePersonName(a: string, b: string): boolean {
  const normalize = (value: string) =>
    normalizePersonName(value).split(" ").filter((token) => token.length > 1 || token === "");
  const ta = normalize(a);
  const tb = normalize(b);
  if (ta.length === 0 || tb.length === 0) return false;
  if (ta[ta.length - 1] !== tb[tb.length - 1]) return false;
  return ta[0] === tb[0] || ta[0]?.[0] === tb[0]?.[0];
}

/** Reject a same-name sibling domain (e.g. acme.com when target is acme.in). */
function evidenceMentionsSiblingDomain(text: string, targetDomain: string) {
  const domains = text.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi) ?? [];
  const targetCore = registrableDomain(targetDomain)?.split(".")[0] ?? "";
  if (!targetCore) return false;
  for (const candidate of domains) {
    const registrable = registrableDomain(candidate);
    if (!registrable || registrable === targetDomain) continue;
    if (DIRECTORY_HOSTS.has(registrable)) continue;
    const core = registrable.split(".")[0] ?? "";
    if (core && core === targetCore) return true;
  }
  return false;
}

function personBelongsToResolvedCompany(
  company: { name: string; website: string | null },
  person: { companyName: string; evidenceUrl: string },
  evidenceContent: string
) {
  const targetDomain = registrableDomain(company.website);
  const evidenceDomain = registrableDomain(person.evidenceUrl);
  const evidenceIsDirectory = evidenceDomain ? isDirectoryHost(evidenceDomain) : false;

  if (targetDomain && evidenceDomain) {
    if (evidenceDomain === targetDomain) return true;
    // A same-name sibling domain (e.g. acme.in when target is acme.com) is a
    // different company even when a third-party page mentions the person.
    const targetCore = targetDomain.split(".")[0];
    const evidenceCore = evidenceDomain.split(".")[0];
    if (!evidenceIsDirectory && targetCore && evidenceCore === targetCore) return false;
  }
  if (targetDomain && evidenceContent && evidenceMentionsSiblingDomain(evidenceContent, targetDomain)) {
    return false;
  }
  const nameMatch = companyNameMatch(company.name, person.companyName);
  return nameMatch === true;
}

function linkedinUrlSupported(url: string, store: Map<string, SearchEvidence>) {
  const slug = url.split("/in/")[1]?.replace(/\/+$/, "").toLowerCase();
  if (!slug) return false;
  for (const result of store.values()) {
    const haystack = `${result.url}\n${result.title}\n${result.content}`.toLowerCase();
    if (haystack.includes(slug)) return true;
  }
  return false;
}

function findEvidenceUrlForPerson(
  store: Map<string, SearchEvidence>,
  fullName: string,
  linkedinUrl: string | null,
  companyName: string
) {
  const entries = [...store.values()];
  if (linkedinUrl) {
    const exact = entries.find((entry) => linkedinProfileUrl(entry.url) === linkedinUrl);
    if (exact) return exact.url;
  }
  const name = normalizePersonName(fullName);
  if (!name) return null;
  const linkedinMatch = entries.find((entry) => {
    if (!/linkedin\.com\/in\//i.test(entry.url)) return false;
    return `${entry.title} ${entry.content}`.toLowerCase().includes(name);
  });
  if (linkedinMatch) return linkedinMatch.url;
  const companyMatch = entries.find((entry) => {
    const haystack = `${entry.title} ${entry.content}`.toLowerCase();
    if (!haystack.includes(name)) return false;
    return !companyName || haystack.includes(companyName.toLowerCase());
  });
  return companyMatch?.url ?? null;
}

type RawPerson = {
  fullName: string;
  position: string;
  company: string;
  linkedinUrl: string | null;
  location: string;
  evidenceUrl: string;
  reason: string;
  isTarget: boolean;
};

function sanitizePerson(
  person: ModelPerson,
  store: Map<string, SearchEvidence>,
  company: { name: string; website: string | null },
  options: { requireEvidence?: boolean } = {}
): RawPerson | null {
  const fullName = person.fullName.trim().replace(/\s+/g, " ");
  if (fullName.length < 2 || fullName.length > 120) return null;
  if (/^(unknown|n a|none|not (?:stated|found)|team member)$/i.test(fullName)) return null;
  const evidenceUrl = person.evidenceUrl.trim();
  const evidence = store.get(evidenceKey(evidenceUrl));
  if (!evidence) return null;

  let linkedinUrl = linkedinProfileUrl(person.linkedinUrl);
  if (linkedinUrl && !linkedinUrlSupported(linkedinUrl, store)) {
    linkedinUrl = null;
  }

  const evidenceDomain = registrableDomain(evidence.url);
  const targetDomain = registrableDomain(company.website);
  const evidenceOnCompanySite = Boolean(targetDomain && evidenceDomain === targetDomain);
  const companyName = person.company.trim() || (evidenceOnCompanySite ? company.name : "");
  if (!personBelongsToResolvedCompany(
    company,
    { companyName, evidenceUrl: evidence.url },
    `${evidence.title} ${evidence.content}`
  )) {
    return null;
  }

  const reason = person.reason.trim().slice(0, 500);
  // Never surface departed founders or non-employee profiles as current
  // outreach targets; the model sometimes reads a historical LinkedIn role
  // snippet as if it were current.
  if (/\b(former|previously|ex[- ](?:ceo|cto|coo|cfo|cmo|cio|founder|co[- ]?founder|employee)|alumnus|alumni|board member|investor|advisor)\b/i.test(
    `${person.position} ${reason}`
  )) {
    return null;
  }
  return {
    fullName,
    position: person.position.trim().slice(0, 160),
    company: evidenceOnCompanySite ? company.name : companyName || company.name,
    linkedinUrl,
    location: person.location.trim().slice(0, 160),
    evidenceUrl: evidence.url,
    reason,
    isTarget: false
  };
}

function profileBackground(profile: ResumeProfile | null) {
  if (!profile) return "";
  return [
    profile.headline,
    ...profile.roles,
    ...profile.skills,
    ...profile.industries
  ].filter(Boolean).join(" ").toLowerCase();
}

function scorePerson(
  person: RawPerson,
  profile: ResumeProfile | null,
  companyWebsite: string | null
): number {
  const roleText = `${person.position} ${person.reason}`.toLowerCase();
  let seniority = 12;
  if (/\b(ceo|chief executive|president|managing director|managing partner)\b/i.test(roleText)) {
    seniority = 68;
  } else if (/\b(founder|co[- ]?founder|owner|co[- ]?owner)\b/i.test(roleText)) {
    seniority = 64;
  } else if (/\b(cto|cio|ciso|coo|cmo|cfo|chief\b|vp\b|vice president|partner)\b/i.test(roleText)) {
    seniority = 46;
  } else if (/\b(people|talent|recruit|hiring|human resources|hr\b)\b/i.test(roleText)) {
    seniority = 38;
  } else if (/\b(head of|head,|director|general manager|principal)\b/i.test(roleText)) {
    seniority = 36;
  } else if (/\b(manager|lead|staff|architect)\b/i.test(roleText)) {
    seniority = 25;
  } else if (/\b(engineer|developer|designer|product|marketing|sales|operations|analyst|specialist)\b/i.test(roleText)) {
    seniority = 13;
  }

  const background = profileBackground(profile);
  let relevance = 0;
  if (background) {
    const buckets: Array<{ background: RegExp; role: RegExp }> = [
      { background: /engineer|developer|software|full[- ]?stack|frontend|backend|devops|cloud|data|machine learning|\bml\b|\bai\b/i, role: /engineer|engineering|cto|technology|technical|developer|architect|data|\bai\b|product/i },
      { background: /product manager|product owner|product design|product strategy|\bproduct\b/i, role: /product/i },
      { background: /design|ux\b|ui\b|user experience|user interface/i, role: /design|ux\b|ui\b/i },
      { background: /marketing|growth|brand|content|seo|demand/i, role: /marketing|growth|brand|content/i },
      { background: /sales|business development|partnership|account executive/i, role: /sales|business|partnership|revenue|account|commercial/i },
      { background: /recruit|talent|people|human resources|\bhr\b/i, role: /recruit|talent|people|human resources|\bhr\b/i },
      { background: /operations|supply chain|logistics/i, role: /operations|supply|logistics/i },
      { background: /finance|accounting|controller/i, role: /finance|accounting|controller|cfo/i }
    ];
    for (const bucket of buckets) {
      if (bucket.background.test(background) && bucket.role.test(roleText)) {
        relevance = 18;
        break;
      }
    }
  } else if (/\b(founder|ceo|cto|coo|head|vp|director|manager|recruit|talent|people)\b/i.test(roleText)) {
    // Without a resume, favor decision-makers and hiring contacts.
    relevance = 12;
  }

  const companyDomain = registrableDomain(companyWebsite);
  const evidenceDomain = registrableDomain(person.evidenceUrl);
  const evidenceBonus = companyDomain && evidenceDomain === companyDomain ? 6 : 0;

  return Math.max(1, Math.min(98, seniority + relevance + evidenceBonus));
}

function fitLabelFor(score: number, isTarget: boolean, isBestMatch: boolean) {
  if (isTarget) return "Your search";
  if (isBestMatch) return "Best fit";
  if (score >= 68) return "Strong target";
  if (score >= 52) return "Good target";
  return "Possible target";
}

async function resolveVerifiedWebsite(input: {
  pinnedOrigin?: string | null;
  pinnedDomain?: string | null;
  explicitWebsite?: string | null;
  companyName: string;
  evidence: SearchEvidence[];
}): Promise<string | null> {
  const evidenceUrls = input.evidence.map((item) => item.url);
  const evidenceDomains = new Set(
    evidenceUrls.map((url) => registrableDomain(url)).filter((domain): domain is string => Boolean(domain))
  );

  if (input.pinnedOrigin) {
    const pinnedOrigin = safeOrigin(input.pinnedOrigin);
    const pinnedDomain = input.pinnedDomain ?? registrableDomain(pinnedOrigin);
    if (pinnedOrigin && pinnedDomain && !isDirectoryHost(pinnedDomain)) {
      const verified = await verifyCompanyWebsite(pinnedOrigin, evidenceUrls, input.companyName).catch(() => null);
      return verified ?? pinnedOrigin;
    }
  }

  const explicitOrigin = safeOrigin(input.explicitWebsite);
  if (explicitOrigin) {
    const explicitDomain = registrableDomain(explicitOrigin);
    if (
      explicitDomain &&
      !isDirectoryHost(explicitDomain) &&
      (domainNameMatchesCompany(explicitDomain, input.companyName) || evidenceDomains.has(explicitDomain))
    ) {
      const verified = await verifyCompanyWebsite(explicitOrigin, evidenceUrls, input.companyName).catch(() => null);
      if (verified) return verified;
    }
  }

  const nameMatched = new Map<string, string>();
  for (const result of input.evidence) {
    const origin = safeOrigin(result.url);
    const domain = registrableDomain(origin);
    if (!origin || !domain || isDirectoryHost(domain)) continue;
    if (!domainNameMatchesCompany(domain, input.companyName)) continue;
    if (!nameMatched.has(domain)) nameMatched.set(domain, origin);
  }
  // More than one live domain whose name matches means the name is ambiguous:
  // pick none rather than guessing a same-name company.
  if (nameMatched.size === 1) {
    const [domain, origin] = [...nameMatched.entries()][0]!;
    const verified = await verifyCompanyWebsite(origin, evidenceUrls, input.companyName).catch(() => null);
    if (verified) return verified;
    // Even if the site is temporarily unreachable, a unique name-matched
    // domain corroborated by evidence is still the right identity anchor.
    if (evidenceDomains.has(domain)) return origin;
  }
  return null;
}

export function validateLeadFinderQuery(query: string) {
  parseLeadInput(query);
}

export async function findLead(input: {
  userId: string;
  query: string;
  modelId: string;
}): Promise<LeadFinderResult> {
  const parsed = parseLeadInput(input.query);
  const query = input.query.trim().replace(/\s+/g, " ");

  const [resume, premium] = await Promise.all([
    prisma.resume.findUnique({ where: { userId: input.userId }, select: { profile: true } }),
    hasPremiumAccess(input.userId)
  ]);
  const parsedProfile = resume ? resumeProfileSchema.safeParse(resume.profile) : null;
  const profile = parsedProfile?.success ? parsedProfile.data : null;

  const store = new Map<string, SearchEvidence>();
  const warnings: string[] = [];
  let snapshotPromise: ReturnType<typeof fetchPublicPageSnapshot> | null = null;
  let initialQueries: string[] = [];

  if (parsed.kind === "website") {
    snapshotPromise = fetchPublicPageSnapshot(parsed.url);
    initialQueries = [
      `site:${parsed.domain} about company team`,
      `"${parsed.nameGuess}" "${parsed.domain}"`,
      `site:linkedin.com/company "${parsed.nameGuess}"`,
      `"${parsed.nameGuess}" founder CEO CTO LinkedIn`,
      `site:linkedin.com/in "${parsed.nameGuess}" (founder OR CEO OR CTO OR VP OR head OR director OR manager OR recruiter OR talent)`
    ];
  } else if (parsed.kind === "company-linkedin") {
    addSnapshotEvidence(
      store,
      parsed.url,
      "LinkedIn company page (pasted by user)",
      `The user pasted this LinkedIn company URL: ${parsed.url}. Company slug: ${parsed.slug}.`
    );
    initialQueries = [
      `site:linkedin.com/company/${parsed.slug}`,
      `"${parsed.nameGuess}" LinkedIn company`,
      `"${parsed.nameGuess}" official website`,
      `"${parsed.nameGuess}" (founder OR co-founder OR CEO OR CTO)`,
      `site:linkedin.com/in "${parsed.nameGuess}" (founder OR CEO OR CTO OR VP OR head OR director)`
    ];
  } else if (parsed.kind === "person-linkedin") {
    addSnapshotEvidence(
      store,
      parsed.url,
      "LinkedIn profile (pasted by user)",
      `The user pasted this LinkedIn profile URL: ${parsed.url}. Name hint from profile slug: ${parsed.nameGuess}.`
    );
    initialQueries = [
      `"${parsed.nameGuess}" LinkedIn`,
      `site:linkedin.com/in/${parsed.slug}`,
      `"${parsed.nameGuess}" (founder OR CEO OR CTO OR engineer OR manager OR director OR recruiter)`,
      `"${parsed.nameGuess}" company`,
      `"${parsed.nameGuess}" LinkedIn company website`
    ];
  } else {
    initialQueries = [
      `"${parsed.text}" LinkedIn`,
      `"${parsed.text}" official website OR company`,
      `"${parsed.text}" (founder OR CEO OR CTO OR co-founder OR director OR head)`,
      `site:linkedin.com/in "${parsed.text}"`,
      `site:linkedin.com/company "${parsed.text}"`
    ];
  }

  const [searchOutcome, snapshotOutcome] = await Promise.allSettled([
    runSearchQueries(initialQueries),
    snapshotPromise ?? Promise.resolve(null)
  ]);
  if (searchOutcome.status === "rejected") throw searchOutcome.reason;
  addSearchResults(store, searchOutcome.value);

  if (snapshotOutcome.status === "fulfilled" && snapshotOutcome.value) {
    const snapshot = snapshotOutcome.value;
    addSnapshotEvidence(
      store,
      snapshot.url,
      snapshot.title || `${parsed.kind === "website" ? parsed.domain : parsed.nameGuess} homepage`,
      [snapshot.title, snapshot.description, snapshot.text].filter(Boolean).join("\n")
    );
  }

  if (store.size === 0) {
    throw new LeadFinderError(
      "No public information was found for that input. Check the link or try a company name.",
      404
    );
  }

  const pinnedDomain = parsed.kind === "website" ? parsed.domain : null;
  const stageOneEvidence = selectEvidenceForModel(store, {
    domain: pinnedDomain,
    priorityUrls: [
      parsed.kind === "person-linkedin" || parsed.kind === "company-linkedin" ? parsed.url : null,
      parsed.kind === "website" ? parsed.url : null
    ],
    limit: 12
  });

  const stageOne = stageOneSchema.parse(await invokeWithModelFallback(input.modelId, (model) =>
    model.withStructuredOutput(stageOneSchema).invoke([
    "You resolve ONE real company and its key people from public web evidence for a job-seeker's outreach tool.",
    "Use ONLY facts stated in the supplied evidence. Never invent names, roles, domains, LinkedIn URLs, descriptions, locations, or headcount. If a field is not supported, return an empty string (or null for teamSize).",
    "entityType: return 'person' when the user's input is a specific individual (a LinkedIn /in/ profile URL or a person's name); otherwise return 'company'.",
    "STRICT IDENTITY: companies sharing a name on different domains are DIFFERENT companies. If the input is a website/domain, that exact domain is the company. If the input is a LinkedIn company URL, that exact LinkedIn company page is the company. If the input is a person, use that person's employer.",
    "company.website must be the company's own official homepage origin (for example https://acme.com) — never linkedin.com, a directory, a job board, a news article, or a social profile.",
    "company.linkedinUrl must be a linkedin.com/company/<slug> page copied from the evidence, otherwise empty.",
    "person is filled only when the input is a specific person: person.fullName, person.position, person.companyName, person.location, person.linkedinUrl (real linkedin.com/in/<slug> copied from evidence), person.evidenceUrl (copied exactly from supplied evidence URLs), person.summary (one short sentence).",
    "people[] lists up to 10 named people clearly connected to THIS company in the evidence. Prefer CURRENT founders, CEOs, CTOs, VPs, heads of engineering/product/people, hiring managers, and talent/recruiting leads. Skip people who clearly work at another company and generic pages with no person's name.",
    `CURRENT EMPLOYMENT ONLY: include a person only if the evidence indicates they work at this company now (${new Date().getFullYear()}). Exclude former employees, departed or ex-founders, alumni, investors, board members, and advisors. If a role has an end date in the past, or the profile says previously / former / ex- / now at another company, exclude that person. Never describe a past role as current.`,
    "For every person, set company to their employer as stated in the evidence, copy evidenceUrl EXACTLY from the supplied evidence URLs, and write reason as one short factual sentence (max 25 words) explaining why they are a useful first contact based only on their role and the evidence.",
    "LinkedIn URLs must be copied from the evidence, otherwise return an empty string. Never output email addresses or phone numbers.",
    `User input: ${query}`,
    `Detected input kind: ${parsed.kind}`,
    `Name hint from input: ${parsed.nameGuess}`,
    pinnedDomain ? `Pinned company domain (authoritative): ${pinnedDomain}` : "",
    `Candidate background for relevance only: ${JSON.stringify(profile ? {
      headline: profile.headline,
      roles: profile.roles,
      skills: profile.skills.slice(0, 10),
      industries: profile.industries.slice(0, 5)
    } : null)}`,
    `Evidence:\n${formatEvidenceForPrompt(stageOneEvidence)}`
  ].filter(Boolean).join("\n\n"))));

  const isPersonInput =
    parsed.kind === "person-linkedin" ||
    (parsed.kind === "text" && stageOne.entityType === "person");

  // Resolve the company identity. A person's employer is authoritative when
  // the user explicitly searched for a person.
  let companyName = (
    isPersonInput
      ? stageOne.person.companyName.trim() || stageOne.company.name.trim()
      : stageOne.company.name.trim()
  ) || (parsed.kind !== "text" ? parsed.nameGuess : parsed.text);
  let resolvedWebsite = await resolveVerifiedWebsite({
    pinnedOrigin: parsed.kind === "website" ? parsed.url : null,
    pinnedDomain: parsed.kind === "website" ? parsed.domain : null,
    explicitWebsite: stageOne.company.website,
    companyName,
    evidence: [...store.values()]
  });

  if (!resolvedWebsite && companyName) {
    let extraResults: SearchEvidence[] = [];
    try {
      extraResults = await runSearchQueries([`"${companyName}" official website`]);
      addSearchResults(store, extraResults);
    } catch {
      // The initial evidence is still usable without this extra query.
    }
    resolvedWebsite = await resolveVerifiedWebsite({
      pinnedDomain: parsed.kind === "website" ? parsed.domain : null,
      explicitWebsite: stageOne.company.website,
      companyName,
      evidence: [...store.values()]
    });
  }

  if (!companyName && resolvedWebsite) {
    companyName = companyNameFromDomain(registrableDomain(resolvedWebsite) ?? "") || parsed.nameGuess;
  }
  if (!companyName) {
    throw new LeadFinderError(
      "We couldn't identify a real company from that input. Check the link or try a company name.",
      404
    );
  }
  const resolvedDomain =
    (parsed.kind === "website" ? parsed.domain : null) ??
    registrableDomain(resolvedWebsite) ??
    registrableDomain(stageOne.company.website);

  // Once the website is resolved, fetch its homepage snapshot (for non-URL
  // inputs) so the people ranker also sees the company's own team/product copy.
  if (resolvedWebsite && parsed.kind !== "website") {
    const snapshot = await fetchPublicPageSnapshot(resolvedWebsite).catch(() => null);
    if (snapshot) {
      addSnapshotEvidence(
        store,
        snapshot.url,
        snapshot.title || `${companyName} homepage`,
        [snapshot.title, snapshot.description, snapshot.text].filter(Boolean).join("\n")
      );
      if (!stageOne.company.description.trim() && snapshot.description) {
        stageOne.company.description = snapshot.description;
      }
    }
  }

  const companyLinkedinUrl =
    parsed.kind === "company-linkedin"
      ? parsed.url
      : (() => {
          const candidate = linkedinCompanyUrl(stageOne.company.linkedinUrl);
          if (!candidate) return null;
          return store.has(evidenceKey(candidate)) ||
            [...store.values()].some((entry) => entry.content.includes(candidate) || entry.url === candidate)
            ? candidate
            : null;
        })();

  const companyInfo: LeadFinderCompany = {
    name: companyName.slice(0, 160),
    website: resolvedWebsite,
    domain: resolvedWebsite ? registrableDomain(resolvedWebsite) : resolvedDomain,
    linkedinUrl: companyLinkedinUrl,
    industry: stageOne.company.industry.trim().slice(0, 120),
    description: stageOne.company.description.trim().slice(0, 1_200),
    location: stageOne.company.location.trim().slice(0, 160),
    teamSize: stageOne.company.teamSize ?? null,
    evidence: []
  };

  // Target person supplied by the user (via profile URL or name).
  let targetPerson: RawPerson | null = null;
  if (isPersonInput) {
    const fullName = stageOne.person.fullName.trim().replace(/\s+/g, " ") ||
      (parsed.kind === "person-linkedin" ? parsed.nameGuess : parsed.kind === "text" ? parsed.text : "");
    const linkedinUrl =
      parsed.kind === "person-linkedin"
        ? parsed.url
        : (() => {
            const candidate = linkedinProfileUrl(stageOne.person.linkedinUrl);
            return candidate && linkedinUrlSupported(candidate, store) ? candidate : null;
          })();
    let evidenceUrl = store.has(evidenceKey(stageOne.person.evidenceUrl))
      ? evidenceKey(stageOne.person.evidenceUrl)
      : null;
    if (!evidenceUrl && parsed.kind === "person-linkedin") {
      evidenceUrl = evidenceKey(parsed.url);
    }
    if (!evidenceUrl) {
      const foundUrl = findEvidenceUrlForPerson(store, fullName, linkedinUrl, companyName);
      if (foundUrl) evidenceUrl = evidenceKey(foundUrl);
    }
    if (evidenceUrl && fullName.length >= 2) {
      const evidenceRecord = store.get(evidenceUrl) ?? {
        title: "LinkedIn profile",
        url: evidenceUrl,
        content: ""
      };
      targetPerson = {
        fullName,
        position: stageOne.person.position.trim().slice(0, 160),
        company: stageOne.person.companyName.trim() || companyInfo.name,
        linkedinUrl,
        location: stageOne.person.location.trim().slice(0, 160),
        evidenceUrl: evidenceRecord.url,
        reason: stageOne.person.summary.trim().slice(0, 500),
        isTarget: true
      };
    }
  }

  // Second pass: find colleagues / decision-makers at the resolved company.
  const peopleQueries = [
    ...(resolvedDomain ? [`site:${resolvedDomain} team OR leadership OR people OR about`] : []),
    `site:linkedin.com/in "${companyName}" (founder OR co-founder OR CEO OR CTO OR COO OR VP OR head OR director OR manager OR recruiter OR talent)`,
    `"${companyName}" ${resolvedDomain ?? ""} founder CEO CTO leadership`.trim(),
    ...(resolvedDomain
      ? [`"${companyName}" "${resolvedDomain}" team leaders founders`]
      : [])
  ];
  try {
    const extra = await runSearchQueries(peopleQueries);
    addSearchResults(store, extra);
  } catch {
    // Initial evidence (including the company site and pasted profile) is
    // still enough to return a useful result.
  }

  let stageTwoPeople: ModelPerson[] = [];
  const stageTwoEvidence = selectEvidenceForModel(store, {
    domain: resolvedDomain ?? null,
    priorityUrls: [
      resolvedWebsite,
      parsed.kind === "person-linkedin" ? parsed.url : null,
      parsed.kind === "company-linkedin" ? parsed.url : null
    ],
    limit: 14
  });
  try {
    const stageTwo = stageTwoSchema.parse(await invokeWithModelFallback(input.modelId, (model) =>
      model.withStructuredOutput(stageTwoSchema).invoke([
      "You identify real senior people at ONE specific company using only the supplied public evidence.",
      "Use ONLY facts stated in the supplied evidence. Never invent names, roles, LinkedIn URLs, locations, or employers. If not supported by the evidence, omit the person or return an empty string.",
      "STRICT IDENTITY: many unrelated companies share the same or similar names on different domains. A person belongs to this company only when the evidence clearly connects them to THIS company (a page on the company's own domain, or evidence naming this company as their employer). If evidence could belong to a same-name company, EXCLUDE the person.",
      "Prefer CURRENT founders, CEOs, CTOs, COOs, VPs, heads of engineering/product/people, hiring managers, and talent/recruiting leads. Rank the strongest outreach targets first; skip junior or unrelated people.",
      `CURRENT EMPLOYMENT ONLY: include a person only if the evidence indicates they work at this company now (${new Date().getFullYear()}). Exclude former employees, departed or ex-founders, alumni, investors, board members, and advisors. If a role has an end date in the past, or the profile says previously / former / ex- / now at another company, exclude that person. Never describe a past role as current.`,
      "For every person, set company to their employer exactly as the evidence states it (or leave empty when the evidence is on the company's own domain), copy evidenceUrl EXACTLY from the supplied evidence URLs, and write reason as one short factual sentence (max 25 words) on why they are a useful first contact based only on their role and evidence.",
      "LinkedIn URLs must be real linkedin.com/in/<slug> profile URLs copied from the evidence, otherwise return an empty string. Never output email addresses or phone numbers.",
      `User input: ${query}`,
      `Resolved company: ${JSON.stringify(companyInfo)}`,
      targetPerson ? `Target person the user asked about: ${JSON.stringify(targetPerson)}` : "",
      `Candidate background for relevance only: ${JSON.stringify(profile ? {
        headline: profile.headline,
        roles: profile.roles,
        skills: profile.skills.slice(0, 10),
        industries: profile.industries.slice(0, 5)
      } : null)}`,
      `Evidence:\n${formatEvidenceForPrompt(stageTwoEvidence)}`,
      "Return up to 8 named people connected to THIS company, including the target person if the evidence supports them."
    ].filter(Boolean).join("\n\n"))));
    stageTwoPeople = stageTwo.people;
  } catch {
    warnings.push("We couldn't run the full people ranking pass, so only people already visible in the first results are shown.");
  }

  const rawCandidates: RawPerson[] = [];
  const modelPeople = [...stageOne.people, ...stageTwoPeople];
  const companyForValidation = { name: companyInfo.name, website: companyInfo.website };
  let rejectedByCompanyCheck = 0;
  for (const person of modelPeople) {
    const sanitized = sanitizePerson(person, store, companyForValidation);
    if (!sanitized) {
      if (person.fullName.trim().length >= 2) rejectedByCompanyCheck += 1;
      continue;
    }
    rawCandidates.push(sanitized);
  }

  if (targetPerson) {
    rawCandidates.unshift(targetPerson);
  } else if (isPersonInput && !targetPerson) {
    warnings.push("We couldn't verify the requested person's public profile, so these are the closest people we could confirm at their company.");
  }

  const deduped: RawPerson[] = [];
  for (const candidate of rawCandidates) {
    const existing = deduped.find((person) => {
      if (candidate.linkedinUrl && person.linkedinUrl && candidate.linkedinUrl === person.linkedinUrl) return true;
      return samePersonName(candidate.fullName, person.fullName) &&
        (!candidate.company || !person.company || companyNameMatch(candidate.company, person.company) !== false);
    });
    if (!existing) {
      deduped.push({ ...candidate });
      continue;
    }
    // Merge richer fields and keep explicit-target priority.
    existing.isTarget = existing.isTarget || candidate.isTarget;
    if (!existing.position && candidate.position) existing.position = candidate.position;
    if (!existing.location && candidate.location) existing.location = candidate.location;
    if (!existing.linkedinUrl && candidate.linkedinUrl) existing.linkedinUrl = candidate.linkedinUrl;
    if (!existing.reason && candidate.reason) existing.reason = candidate.reason;
    if (!existing.company && candidate.company) existing.company = candidate.company;
  }

  if (deduped.length === 0 && rejectedByCompanyCheck > 0) {
    warnings.push("Some search results could not be confidently tied to this exact company and were skipped.");
  }

  const scored = deduped
    .map((person) => {
      const fitScore = person.isTarget ? 100 : scorePerson(person, profile, companyInfo.website);
      return { person, fitScore };
    })
    .sort((a, b) => {
      if (a.person.isTarget !== b.person.isTarget) return a.person.isTarget ? -1 : 1;
      return b.fitScore - a.fitScore ||
        a.person.fullName.localeCompare(b.person.fullName);
    })
    .slice(0, 6);

  const people: LeadFinderPerson[] = scored.map(({ person, fitScore }, index) => {
    const isBestMatch = index === 0;
    const reason = person.reason ||
      (person.isTarget
        ? "The person you searched for."
        : person.position
          ? `${person.position} at ${companyInfo.name}.`
          : `Named contact at ${companyInfo.name}.`);
    return {
      fullName: person.fullName,
      position: person.position || (person.isTarget ? "Role not listed" : "Team member"),
      company: person.company || companyInfo.name,
      linkedinUrl: person.linkedinUrl,
      location: person.location,
      evidenceUrl: person.evidenceUrl,
      reason,
      fitScore,
      fitLabel: fitLabelFor(fitScore, person.isTarget, isBestMatch),
      isBestMatch,
      isTarget: person.isTarget
    };
  });

  if (people.length === 0) {
    warnings.push(
      "No named decision-makers could be verified from public sources for this company. Try pasting a person's LinkedIn profile URL, or open the company website team page."
    );
  }

  companyInfo.evidence = selectEvidenceForModel(store, {
    domain: companyInfo.domain,
    priorityUrls: [companyInfo.website, companyInfo.linkedinUrl],
    limit: 6
  });

  return {
    query,
    inputType: isPersonInput ? "person" : "company",
    company: companyInfo,
    people,
    warnings: [...new Set(warnings)],
    modelId: input.modelId,
    premium
  };
}

const savePersonSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  position: z.string().trim().max(160).optional().default(""),
  company: z.string().trim().max(160).optional().default(""),
  linkedinUrl: z.string().trim().max(400).nullable().optional(),
  location: z.string().trim().max(160).optional().default(""),
  evidenceUrl: z.string().trim().url().max(600),
  reason: z.string().trim().max(600).optional().default(""),
  fitScore: z.number().int().min(1).max(100).optional()
});

const saveCompanySchema = z.object({
  name: z.string().trim().min(1).max(160),
  website: z.string().trim().max(400).nullable().optional(),
  domain: z.string().trim().max(200).nullable().optional(),
  linkedinUrl: z.string().trim().max(400).nullable().optional(),
  industry: z.string().trim().max(120).optional().default(""),
  description: z.string().trim().max(1_600).optional().default(""),
  location: z.string().trim().max(160).optional().default(""),
  teamSize: z.number().int().min(1).max(1_000_000).nullable().optional(),
  evidence: z.array(z.object({
    title: z.string().trim().min(1).max(300),
    url: z.string().trim().url().max(600),
    content: z.string().trim().max(2_400).default("")
  })).max(8).optional().default([])
});

export const leadFinderSaveSchema = z.object({
  query: z.string().trim().max(500).optional().default(""),
  company: saveCompanySchema,
  people: z.array(savePersonSchema).min(1).max(8)
});

export type LeadFinderSaveInput = z.infer<typeof leadFinderSaveSchema>;

export async function saveLeadFinderPeople(userId: string, input: LeadFinderSaveInput) {
  const premium = await hasPremiumAccess(userId);
  const warnings: string[] = [];

  let website = safeOrigin(input.company.website);
  if (website) {
    const domain = registrableDomain(website);
    if (!domain || isDirectoryHost(domain)) website = null;
  }
  const rawDomain = (website ? registrableDomain(website) : null) ??
    registrableDomain(input.company.domain ?? null);
  // A profile/directory host is never a company's own domain identity.
  const domain = rawDomain && !isDirectoryHost(rawDomain) ? rawDomain : null;
  const companyName = input.company.name.trim();
  if (!companyName) {
    throw new LeadFinderError("Company name is required.", 400);
  }

  const validationCompany = {
    name: companyName,
    website: website ?? (domain ? `https://${domain}` : null)
  };

  const validPeople: DiscoveredPerson[] = [];
  const seen = new Set<string>();
  for (const person of input.people) {
    const linkedinUrl = linkedinProfileUrl(person.linkedinUrl);
    if (!personBelongsToResolvedCompany(
      validationCompany,
      { companyName: person.company || companyName, evidenceUrl: person.evidenceUrl },
      ""
    )) {
      continue;
    }
    const key = linkedinUrl ?? `${normalizePersonName(person.fullName)}|${person.evidenceUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    validPeople.push({
      fullName: person.fullName,
      position: person.position || "",
      company: person.company || companyName,
      linkedinUrl,
      evidenceUrl: person.evidenceUrl,
      reason: person.reason || "Found and verified with Lead Finder.",
      location: person.location || ""
    });
  }

  if (validPeople.length === 0) {
    throw new LeadFinderError(
      "None of the selected people could be matched to this exact company. Run the search again and retry.",
      400
    );
  }

  const evidence = input.company.evidence.slice(0, 8);
  const { lead } = await prisma.$transaction((transaction) =>
    findOrCreateCompanyLead(transaction, userId, {
      name: companyName,
      website,
      identityWebsite: domain ? `https://${domain}` : null,
      description: input.company.description?.trim() || null,
      industry: input.company.industry?.trim() || null,
      location: input.company.location?.trim() || null,
      teamSize: input.company.teamSize ?? null,
      fitReason: input.query?.trim()
        ? `Found via Lead Finder from: ${input.query.trim().slice(0, 140)}`
        : "Found via Lead Finder.",
      score: input.people[0]?.fitScore ?? null,
      evidence: evidence.length > 0 ? (evidence as unknown as Prisma.InputJsonValue) : undefined
    }),
  { maxWait: 10000, timeout: 30000 });

  const apiKey = premium ? await getContactOutKey(userId) : null;
  const saved = await saveDiscoveredContacts({
    userId,
    leadId: lead.id,
    companyName,
    website: website ?? (domain ? `https://${domain}` : null),
    people: validPeople,
    apiKey
  });

  // Refresh list/detail caches after saving the company and its contacts.
  await bumpCacheVersion("leads", userId);
  await bumpCacheVersion(`lead-detail:${lead.id}`, userId);

  const savedContacts = saved.contacts.map((contact) => {
    const source = contact.sourceData && typeof contact.sourceData === "object"
      ? contact.sourceData as Record<string, unknown>
      : {};
    return {
      id: contact.id,
      fullName: contact.fullName,
      position: contact.position ?? "",
      linkedinUrl: contact.linkedinUrl,
      email: premium ? contact.email : null,
      emails: premium ? contact.emails : [],
      phoneNumber: premium ? contact.phoneNumber : null,
      emailVerified: premium ? contact.emailVerified : false,
      location: typeof source.location === "string" ? source.location : null
    };
  });

  return {
    leadId: lead.id,
    company: {
      id: lead.id,
      name: lead.name,
      website: lead.website,
      industry: lead.industry,
      description: lead.description,
      location: lead.location
    },
    contacts: savedContacts,
    emailsFound: premium ? saved.emailsFound : 0,
    warnings: [...new Set([...warnings, ...saved.warnings])]
  };
}
