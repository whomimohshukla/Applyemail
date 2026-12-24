import type { ContactOutPerson } from "./contactout.service.js";
import type { ResumeProfile } from "./research.schemas.js";
import { domainCore, isDirectoryHost, registrableDomain } from "./website-verify.service.js";

/**
 * Pure people-discovery ranking, identity validation and query-building
 * helpers shared by the company discovery pipeline and QA tests.
 */

export type DiscoverySource = "web-search" | "contactout";

export type EvidenceSnippet = {
  url: string;
  title?: string;
  content?: string;
};

export type DiscoveryCandidate = {
  fullName: string;
  position: string;
  company?: string;
  companyDomain?: string | null;
  linkedinUrl: string | null;
  evidenceUrl: string;
  reason: string;
  location?: string;
  source?: DiscoverySource;
  /** Supplied to the identity/current-employment checks, never persisted. */
  evidenceContent?: string;
};

export type ExistingPerson = {
  fullName: string;
  linkedinUrl?: string | null;
};

export type DiscoveryTarget = {
  name: string;
  website: string | null;
  location?: string | null;
};

/**
 * Hosts that are profiles/directories/press rather than a company's own
 * website. Evidence on one of these can never be a sibling company by
 * domain alone — the employer name in the evidence decides.
 */
const PROFILE_OR_PRESS_HOSTS = new Set([
  "linkedin.com", "crunchbase.com", "wellfound.com", "wellfound.io",
  "facebook.com", "instagram.com", "x.com", "twitter.com", "glassdoor.com",
  "indeed.com", "zoominfo.com", "rocketreach.co", "theorg.com", "dealroom.co",
  "tracxn.com", "pitchbook.com", "owler.com", "g2.com", "capterra.com",
  "producthunt.com", "ycombinator.com", "angel.co", "builtin.com",
  "github.com", "gitlab.com", "medium.com", "substack.com", "wikipedia.org",
  "bloomberg.com", "forbes.com", "techcrunch.com", "venturebeat.com",
  "prnewswire.com", "businesswire.com", "yahoo.com", "f6s.com", "betalist.com",
  "apollo.io", "contactout.com"
]);

function isProfileOrPressHost(domain: string | null | undefined): boolean {
  return Boolean(domain && (PROFILE_OR_PRESS_HOSTS.has(domain) || isDirectoryHost(domain)));
}

/** The target company's own website domain, never a profile/directory host. */
export function targetCompanyDomain(website: string | null | undefined): string | null {
  const domain = registrableDomain(website);
  return domain && !isProfileOrPressHost(domain) ? domain : null;
}

const COMPANY_LEGAL_SUFFIXES = new Set([
  "ltd", "limited", "inc", "llc", "corp", "corporation", "gmbh", "pty", "bv", "nv",
  "sa", "sas", "srl", "oy", "ab", "plc", "llp", "lp", "co", "company"
]);

export function normalizeCompanyTokens(name: string): string[] {
  const tokens = name
    // Split concatenated brands before lowercasing: "AskVinny" and
    // "Ask Vinny" are the same company, while "AskVinny" is not "Vinny".
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => token !== "the");
  while (tokens.length > 1 && COMPANY_LEGAL_SUFFIXES.has(tokens[tokens.length - 1]!)) {
    tokens.pop();
  }
  return tokens;
}

/** true = same company, false = a different company, null = candidate gave no company signal. */
export function companyNameMatch(targetName: string, candidateName: string | null | undefined): boolean | null {
  if (!candidateName?.trim()) return null;
  const target = normalizeCompanyTokens(targetName);
  const candidate = normalizeCompanyTokens(candidateName);
  if (target.length === 0 || candidate.length === 0) return false;
  const tJoined = target.join(" ");
  const cJoined = candidate.join(" ");
  if (tJoined === cJoined) return true;
  if (tJoined.replace(/ /g, "") === cJoined.replace(/ /g, "")) return true;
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

function mentionsDomain(text: string, domain: string): boolean {
  const escaped = domain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9-])${escaped}($|[^a-z0-9-])`, "i").test(text);
}

function evidenceMentionsSiblingDomain(text: string, targetDomain: string): boolean {
  const domains = text.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi) ?? [];
  const targetCore = domainCore(targetDomain);
  if (!targetCore) return false;
  for (const candidateDomain of domains) {
    const registrable = registrableDomain(candidateDomain);
    if (!registrable || registrable === targetDomain) continue;
    if (isProfileOrPressHost(registrable)) continue;
    if (domainCore(registrable) === targetCore) return true;
  }
  return false;
}

/**
 * Strict target-company identity:
 *  - evidence on the target company's own domain is the strongest signal and
 *    is accepted even when the model left the employer blank,
 *  - explicit company domain or employer name must not point at another
 *    company, including a same-brand sibling TLD,
 *  - directory/press evidence needs a matching employer name,
 *  - a different real website is only valid when the evidence text explicitly
 *    references the target domain.
 */
export function belongsToTargetCompany(
  target: DiscoveryTarget,
  candidate: {
    companyName?: string | null;
    companyDomainOrUrl?: string | null;
    evidenceUrl?: string | null;
    evidenceContent?: string | null;
  }
): boolean {
  const targetDomain = targetCompanyDomain(target.website);
  const explicitDomain = registrableDomain(candidate.companyDomainOrUrl);
  const explicitCompanyDomain = explicitDomain && !isProfileOrPressHost(explicitDomain) ? explicitDomain : null;
  const evidenceDomain = registrableDomain(candidate.evidenceUrl);
  const evidenceContent = candidate.evidenceContent ?? "";
  const nameMatch = companyNameMatch(target.name, candidate.companyName);

  if (targetDomain && evidenceDomain === targetDomain) return true;
  if (targetDomain && explicitCompanyDomain === targetDomain) return true;

  if (nameMatch === false) return false;

  if (targetDomain) {
    if (explicitCompanyDomain && explicitCompanyDomain !== targetDomain) return false;
    if (evidenceDomain && !isProfileOrPressHost(evidenceDomain)) {
      // Evidence on another real site: accept only when that page explicitly
      // names the target's domain (e.g. a press/profile article).
      return Boolean(evidenceContent && mentionsDomain(evidenceContent, targetDomain));
    }
    if (evidenceContent && evidenceMentionsSiblingDomain(evidenceContent, targetDomain)) {
      return false;
    }
  }

  // Directory/press evidence or unknown target website: the normalized
  // employer name is the remaining identity signal.
  return nameMatch === true;
}

export function isFormerRoleText(value: string | null | undefined): boolean {
  return /\b(former|formerly|previously|ex[- ](?:ceo|cto|coo|cfo|cmo|cio|founder|co[- ]?founder|employee|director|vp|head|manager|partner)|alumnus|alumni|board member|investor|advisor|departed)\b/i.test(
    value ?? ""
  );
}

function normalizePersonName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isPlaceholderName(name: string): boolean {
  const normalized = normalizePersonName(name);
  return (
    normalized.length < 2 ||
    normalized.length > 120 ||
    /^(unknown|n a|none|not stated|not found|team member|no name|anonymous)$/.test(normalized)
  );
}

/**
 * Reject a profile when the evidence sentence naming this person describes
 * a past/former/non-employee role rather than current employment.
 */
export function evidenceSaysFormerAtCompany(
  fullName: string,
  targetName: string,
  content: string | null | undefined
): boolean {
  if (!content?.trim()) return false;
  const name = normalizePersonName(fullName);
  if (!name) return false;
  const target = normalizePersonName(targetName);
  const targetTokenForm = normalizeCompanyTokens(targetName).join(" ");
  const referencesTarget = (value: string) => {
    const normalized = normalizePersonName(value);
    if (!normalized) return false;
    if (target && normalized.includes(target)) return true;
    return Boolean(targetTokenForm && normalized.includes(targetTokenForm));
  };
  const escapedTarget = targetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sentences = content
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+|\n+/)
    .filter(Boolean);
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    if (!normalizePersonName(lower).includes(name)) continue;
    const formerMatch = /\b(former|formerly|previously|ex[- ]|alumn(?:i|us|a))\b/i.exec(lower);
    const nonEmployee = /\b(board member|advisor|investor|departed)\b/i.test(lower) ||
      new RegExp(`\\bleft\\b[^.]{0,60}\\b${escapedTarget}\\b`, "i").test(lower);
    if (!formerMatch && !nonEmployee) continue;
    // If the sentence explicitly moves the person to the target company
    // after a past role/non-employee mention, it is current employment
    // ("Formerly at X, now CTO at Target" / "Now at Target, formerly X").
    const nowMatch = /\b(now|currently|current)\b/i.exec(lower);
    if (nowMatch) {
      const afterNow = lower.slice(nowMatch.index);
      if (targetName.trim() && referencesTarget(afterNow)) continue;
    }
    return true;
  }
  return false;
}

function linkedinProfileUrl(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
    if (!/^\/in\/[^/]+\/?$/i.test(url.pathname)) return null;
    url.search = "";
    url.hash = "";
    return url.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

function linkedinSlug(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/linkedin\.com\/in\/([^/?#]+)/i);
  return match?.[1]?.toLowerCase() ?? null;
}

/**
 * A LinkedIn URL is only kept when its slug actually appears in the supplied
 * evidence — stops the model from guessing a plausible profile URL.
 */
export function linkedinUrlSupported(
  value: string | null | undefined,
  evidenceList: EvidenceSnippet[]
): boolean {
  const url = linkedinProfileUrl(value);
  const slug = linkedinSlug(url);
  if (!url || !slug) return false;
  const needle = `/in/${slug}`;
  return evidenceList.some((entry) => {
    const haystack = `${entry.url}\n${entry.title ?? ""}\n${entry.content ?? ""}`.toLowerCase();
    return haystack.includes(needle) || (slug.length >= 4 && haystack.includes(slug));
  });
}

export function existingIdentitySet(existing: ExistingPerson[]): {
  names: Set<string>;
  linkedinSlugs: Set<string>;
  nameSlugs: Map<string, Set<string>>;
} {
  const names = new Set<string>();
  const linkedinSlugs = new Set<string>();
  const nameSlugs = new Map<string, Set<string>>();
  for (const person of existing) {
    const name = normalizePersonName(person.fullName);
    const slug = linkedinSlug(person.linkedinUrl);
    if (name) names.add(name);
    if (slug) linkedinSlugs.add(slug);
    if (name && slug) {
      const current = nameSlugs.get(name) ?? new Set<string>();
      current.add(slug);
      nameSlugs.set(name, current);
    }
  }
  return { names, linkedinSlugs, nameSlugs };
}

function isExistingCandidate(
  candidate: Pick<DiscoveryCandidate, "fullName" | "linkedinUrl">,
  identity: ReturnType<typeof existingIdentitySet>
): boolean {
  const slug = linkedinSlug(candidate.linkedinUrl);
  if (slug && identity.linkedinSlugs.has(slug)) return true;
  const name = normalizePersonName(candidate.fullName);
  if (!name || !identity.names.has(name)) return false;
  const knownSlugs = identity.nameSlugs.get(name);
  // Same name but a clearly different LinkedIn profile is a different person.
  if (slug && knownSlugs && knownSlugs.size > 0 && !knownSlugs.has(slug)) return false;
  return true;
}

function roleSeniorityScore(roleText: string): number {
  if (/\b(ceo|chief executive|president|managing director|managing partner)\b/i.test(roleText)) return 68;
  if (/\b(founder|co[- ]?founder|owner|co[- ]?owner)\b/i.test(roleText)) return 64;
  if (/\b(cto|cio|ciso|coo|cmo|cfo|cro|cpo|chief\b|vp\b|vice president|partner|evp|svp)\b/i.test(roleText)) return 48;
  if (/\b(people|talent|recruit|hiring|human resources|\bhr\b)\b/i.test(roleText)) return 42;
  if (/\b(head of|head,|director|general manager|principal)\b/i.test(roleText)) return 38;
  if (/\b(manager|lead|staff|architect)\b/i.test(roleText)) return 26;
  if (/\b(engineer|developer|designer|product|marketing|sales|operations|analyst|specialist)\b/i.test(roleText)) return 14;
  return 8;
}

function profileBackground(profile: ResumeProfile | null | undefined): string {
  if (!profile) return "";
  return [
    profile.headline,
    profile.currentRole ?? "",
    ...profile.roles,
    ...profile.skills,
    ...profile.industries
  ].filter(Boolean).join(" ").toLowerCase();
}

function profileRelevanceScore(roleText: string, profile: ResumeProfile | null | undefined): number {
  const background = profileBackground(profile);
  if (!background) {
    return /\b(founder|ceo|cto|coo|head|vp|director|manager|recruit|talent|people)\b/i.test(roleText) ? 12 : 0;
  }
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
    if (bucket.background.test(background) && bucket.role.test(roleText)) return 18;
  }
  return 0;
}

export function scoreDiscoveryCandidate(
  candidate: DiscoveryCandidate,
  target: DiscoveryTarget,
  profile: ResumeProfile | null | undefined
): number {
  const roleText = `${candidate.position} ${candidate.reason}`.toLowerCase();
  let score = roleSeniorityScore(roleText);
  score += profileRelevanceScore(roleText, profile);
  if (/\b(hiring|recruit|talent|people operations)\b/i.test(roleText)) score += 6;
  if (candidate.linkedinUrl) score += 4;
  if (candidate.source === "contactout") score += 4;
  if (candidate.company && companyNameMatch(target.name, candidate.company) === true) score += 3;
  const targetDomain = targetCompanyDomain(target.website);
  const evidenceDomain = registrableDomain(candidate.evidenceUrl);
  if (targetDomain && evidenceDomain === targetDomain) score += 12;
  else if (targetDomain && candidate.evidenceContent && mentionsDomain(candidate.evidenceContent, targetDomain)) score += 6;

  const targetLocation = target.location?.trim();
  const location = candidate.location?.trim();
  if (targetLocation && location) {
    const primaryPlace = targetLocation.toLowerCase().split(/[,|•/]/)[0]?.trim() ?? "";
    if (primaryPlace.length >= 3 && location.toLowerCase().includes(primaryPlace)) score += 4;
  }
  return Math.max(1, Math.min(100, score));
}

function richerCandidate(current: DiscoveryCandidate, incoming: DiscoveryCandidate, target: DiscoveryTarget): DiscoveryCandidate {
  const targetDomain = targetCompanyDomain(target.website);
  const merged: DiscoveryCandidate = { ...current };
  if (!merged.position && incoming.position) merged.position = incoming.position;
  if (incoming.position && merged.position && incoming.position.length > merged.position.length && incoming.source === "contactout") {
    merged.position = incoming.position;
  }
  if (!merged.company && incoming.company) merged.company = incoming.company;
  if (!merged.companyDomain && incoming.companyDomain) merged.companyDomain = incoming.companyDomain;
  if (!merged.linkedinUrl && incoming.linkedinUrl) merged.linkedinUrl = incoming.linkedinUrl;
  if (!merged.location && incoming.location) merged.location = incoming.location;
  if (!merged.reason || (incoming.reason && incoming.reason.length > merged.reason.length)) merged.reason = incoming.reason;
  if (!merged.source || (merged.source === "web-search" && incoming.source === "contactout")) {
    merged.source = incoming.source ?? merged.source;
  }
  const currentOnTarget = Boolean(targetDomain && registrableDomain(merged.evidenceUrl) === targetDomain);
  const incomingOnTarget = Boolean(targetDomain && registrableDomain(incoming.evidenceUrl) === targetDomain);
  if (incoming.evidenceUrl && !currentOnTarget && incomingOnTarget) merged.evidenceUrl = incoming.evidenceUrl;
  if (incoming.evidenceContent && (!merged.evidenceContent || incoming.evidenceContent.length > merged.evidenceContent.length)) {
    merged.evidenceContent = incoming.evidenceContent;
  }
  return merged;
}

export function rankDiscoveryCandidates(
  candidates: DiscoveryCandidate[],
  options: {
    target: DiscoveryTarget;
    profile: ResumeProfile | null;
    existing?: ExistingPerson[];
    excludeExisting?: boolean;
  }
): Array<DiscoveryCandidate & { score: number }> {
  const identity = existingIdentitySet(options.existing ?? []);
  const excludeExisting = options.excludeExisting ?? (options.existing?.length ?? 0) > 0;
  const cleaned: DiscoveryCandidate[] = [];
  for (const candidate of candidates) {
    const fullName = candidate.fullName.trim().replace(/\s+/g, " ");
    if (isPlaceholderName(fullName)) continue;
    const linkedinUrl = linkedinProfileUrl(candidate.linkedinUrl);
    let evidenceUrl = candidate.evidenceUrl;
    try {
      const parsed = new URL(evidenceUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      evidenceUrl = parsed.href;
    } catch {
      if (linkedinUrl) evidenceUrl = linkedinUrl;
      else continue;
    }
    const position = (candidate.position ?? "").trim().slice(0, 160);
    const reason = (candidate.reason ?? "").trim().slice(0, 500);
    if (isFormerRoleText(`${position} ${reason}`)) continue;
    if (evidenceSaysFormerAtCompany(fullName, options.target.name, candidate.evidenceContent)) continue;
    if (!belongsToTargetCompany(options.target, {
      companyName: candidate.company,
      companyDomainOrUrl: candidate.companyDomain,
      evidenceUrl,
      evidenceContent: candidate.evidenceContent
    })) continue;
    const normalized: DiscoveryCandidate = {
      ...candidate,
      fullName,
      position,
      reason,
      linkedinUrl,
      evidenceUrl,
      company: candidate.company?.trim() || undefined,
      location: candidate.location?.trim() || undefined
    };
    cleaned.push(normalized);
  }

  const merged: DiscoveryCandidate[] = [];
  for (const candidate of cleaned) {
    const existingIndex = merged.findIndex((current) => {
      const currentSlug = linkedinSlug(current.linkedinUrl);
      const candidateSlug = linkedinSlug(candidate.linkedinUrl);
      if (currentSlug && candidateSlug && currentSlug === candidateSlug) return true;
      if (currentSlug && candidateSlug && currentSlug !== candidateSlug) return false;
      if (normalizePersonName(current.fullName) !== normalizePersonName(candidate.fullName)) return false;
      return companyNameMatch(current.company ?? options.target.name, candidate.company ?? options.target.name) !== false;
    });
    if (existingIndex >= 0) {
      merged[existingIndex] = richerCandidate(merged[existingIndex]!, candidate, options.target);
    } else {
      merged.push(candidate);
    }
  }

  return merged
    .filter((candidate) => !(excludeExisting && isExistingCandidate(candidate, identity)))
    .map((candidate, index) => ({
      candidate,
      index,
      score: scoreDiscoveryCandidate(candidate, options.target, options.profile)
    }))
    .sort((a, b) =>
      b.score - a.score ||
      Number(Boolean(b.candidate.linkedinUrl)) - Number(Boolean(a.candidate.linkedinUrl)) ||
      a.index - b.index
    )
    .map(({ candidate, score }) => ({ ...candidate, score }));
}

export function profileRoleKeywords(profile: ResumeProfile | null | undefined): string[] {
  const text = `${profile?.headline ?? ""} ${(profile?.roles ?? []).join(" ")} ${(profile?.skills ?? []).slice(0, 12).join(" ")}`;
  const keywords: string[] = [];
  if (/engineer|developer|software|full[- ]?stack|frontend|backend|devops/i.test(text)) keywords.push("engineer", "engineering");
  if (/product/i.test(text)) keywords.push("product");
  if (/design|ux\b|ui\b/i.test(text)) keywords.push("design");
  if (/marketing|growth|brand|content|seo/i.test(text)) keywords.push("marketing", "growth");
  if (/sales|business development|partnership|account/i.test(text)) keywords.push("sales", "business development");
  if (/recruit|talent|people|human resources|\bhr\b/i.test(text)) keywords.push("recruiter", "talent", "people");
  if (/operations|supply|logistics/i.test(text)) keywords.push("operations");
  if (/finance|accounting|controller/i.test(text)) keywords.push("finance");
  if (/data|analytics|machine learning|\bml\b|\bai\b/i.test(text)) keywords.push("data", "analytics");
  return [...new Set(keywords)].slice(0, 5);
}

function websiteHost(website: string | null): string | null {
  if (!website?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    const host = url.hostname.replace(/^www\./i, "").replace(/\.$/, "").toLowerCase();
    const domain = registrableDomain(host);
    if (!domain || isProfileOrPressHost(domain)) return null;
    return host;
  } catch {
    return null;
  }
}

export function buildDiscoveryQueries(input: {
  companyName: string;
  website: string | null;
  industry: string | null;
  location: string | null;
  profile?: ResumeProfile | null;
}): string[] {
  const company = input.companyName.trim();
  const host = websiteHost(input.website);
  const domain = host ? registrableDomain(host) : null;
  const industry = input.industry?.trim() ?? "";
  const location = input.location?.trim() ?? "";
  const roleKeywords = profileRoleKeywords(input.profile);
  const roleFocus = "founder co-founder CEO CTO COO CFO CMO VP \"head of\" director manager";
  const peopleFocus = "recruiter recruiting talent \"people operations\" \"human resources\" hiring";
  const quotedKeywords = roleKeywords.map((word) => `"${word}"`).join(" OR ");
  const queries = [
    ...(host ? [
      `site:${host} (team OR "our team" OR leadership OR "meet the team" OR founders OR management OR people OR about)`,
      `site:${host} (founder OR CEO OR CTO OR COO OR "head of" OR director OR manager)`,
      `site:${host} (careers OR jobs OR hiring OR "open roles" OR "work with us" OR culture)`,
      ...(quotedKeywords ? [`site:${host} (${quotedKeywords})`] : []),
      ...(domain && domain !== host ? [`site:${domain} "${company}" (team OR leadership OR founders OR people OR about)`] : [])
    ] : []),
    `"${company}" (founder OR co-founder OR CEO OR CTO OR COO OR CFO OR "head of" OR VP) LinkedIn`,
    `site:linkedin.com/in "${company}" (${roleFocus})`,
    `site:linkedin.com/in "${company}" (${peopleFocus})`,
    ...(roleKeywords.length > 0
      ? [`"${company}" (${quotedKeywords}) (LinkedIn OR team OR about OR staff)`]
      : []),
    `"${company}" leadership team${location ? ` ${location}` : ""}`,
    `"${company}" ${industry} (team OR people OR about OR leadership)`,
    ...(roleKeywords.length > 0
      ? [`"${company}" (${quotedKeywords}) (${roleFocus})`]
      : []),
    `"${company}" ${location} (Crunchbase OR TheOrg OR Wellfound OR ZoomInfo OR Apollo) (founder OR CEO OR "head of" OR director OR manager)`.trim()
  ]
    .map((query) => query.replace(/\s+/g, " ").trim().slice(0, 300))
    .filter((query) => query.length > 2);
  return [...new Set(queries.map((query) => query.toLowerCase()))]
    .map((lower) => queries.find((query) => query.toLowerCase() === lower)!)
    .slice(0, 12);
}

export function contactOutPeopleToCandidates(
  people: ContactOutPerson[],
  target: DiscoveryTarget,
  options: {
    anchorDomain?: string | null;
    anchoredByCompanySearch?: boolean;
    sourceLabel?: string;
  } = {}
): DiscoveryCandidate[] {
  const candidates: DiscoveryCandidate[] = [];
  const anchorDomain = targetCompanyDomain(options.anchorDomain) ?? targetCompanyDomain(target.website);
  const fallbackEvidence = anchorDomain ? `https://${anchorDomain}/` : "https://www.contactout.com/";
  for (const person of people) {
    const fullName = (person.fullName ?? "").trim().replace(/\s+/g, " ");
    if (isPlaceholderName(fullName)) continue;
    const currentExperience = (person.experience ?? []).find((item) => item.current) ?? null;
    const position = (
      person.position ||
      person.headline ||
      person.details?.headline ||
      currentExperience?.title ||
      ""
    ).trim().slice(0, 160);
    const headline = (person.headline ?? person.details?.headline ?? "").trim();
    if (isFormerRoleText(`${position} ${headline}`)) continue;
    const companyName = (
      person.company ||
      person.details?.company?.name ||
      currentExperience?.company ||
      ""
    ).trim();
    const rawCompanyDomain = (
      person.companyDomain ||
      person.details?.company?.domain ||
      person.details?.company?.url ||
      currentExperience?.domain ||
      ""
    ).trim() || null;
    const companyDomain = targetCompanyDomain(rawCompanyDomain);
    const linkedinUrl = linkedinProfileUrl(person.linkedinUrl);
    const evidenceContent = [
      person.headline,
      person.details?.headline,
      person.details?.summary,
      person.details?.company?.overview
    ].filter(Boolean).join(" ").trim();
    const hasOwnCompanySignal = Boolean(companyName || companyDomain);
    // Only trust an otherwise blank company signal when the search itself was
    // anchored to the target domain (e.g. ContactOut domain search).
    const validationDomain = hasOwnCompanySignal
      ? companyDomain
      : options.anchoredByCompanySearch
        ? anchorDomain
        : null;
    if (!hasOwnCompanySignal && !options.anchoredByCompanySearch) continue;
    if (!belongsToTargetCompany(target, {
      companyName,
      companyDomainOrUrl: validationDomain,
      evidenceUrl: linkedinUrl,
      evidenceContent
    })) continue;
    candidates.push({
      fullName,
      position,
      company: companyName || undefined,
      companyDomain: companyDomain ?? validationDomain,
      linkedinUrl,
      evidenceUrl: linkedinUrl ?? fallbackEvidence,
      reason: `Found via ContactOut ${options.sourceLabel ?? "company search"}${position ? ` as ${position}` : ""}.`,
      location: (
        person.location ||
        person.details?.location ||
        currentExperience?.location ||
        ""
      ).trim() || undefined,
      source: "contactout",
      evidenceContent
    });
  }
  return candidates;
}
