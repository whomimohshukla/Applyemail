import { z } from "zod";
import { prisma } from "../config/database.js";
import type { Prisma } from "@prisma/client";
import { invokeWithModelFallback } from "./resume.service.js";
import { searchTavily, type SearchEvidence } from "./company-research.agent.js";
import { findOrCreateCompanyLead } from "./company-leads.service.js";
import { assertRecipientAllowed } from "./bounce.service.js";
import { NO_COMPANY_NAME, normalizeCompanyName } from "./company-identity.service.js";
import {
  chooseCompanyAnchorDomain,
  companyNameFromDomain,
  domainNameMatchesCompany,
  isDirectoryHost,
  registrableDomain,
  verifyCompanyWebsite
} from "./website-verify.service.js";
import { generateOutreachEmail, recipientFirstName, resolveEmailModelId, resolveOutreachModelId, resolveRecipientPersona } from "./outreach.service.js";

/**
 * Quick send: the user pastes the text of a job post, a LinkedIn post or a
 * thread that contains a real email address. We extract the person, the
 * company and the role deterministically where possible (emails always come
 * from the text, never from a model), enrich the company with live search
 * evidence, then feed the existing outreach pipeline so the email matches the
 * rest of the product exactly.
 */

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const LINKEDIN_PROFILE_PATTERN = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[^\s)<>"',]+/gi;
const URL_PATTERN = /https?:\/\/[^\s)<>"',]+/gi;

const extractionSchema = z.object({
  personName: z.string().trim().max(120).default(""),
  personPosition: z.string().trim().max(160).default(""),
  personLinkedinUrl: z.string().max(300).default(""),
  companyName: z.string().trim().max(160).default(""),
  companyWebsite: z.string().max(300).default(""),
  companyIndustry: z.string().trim().max(120).default(""),
  companyDescription: z.string().trim().max(1200).default(""),
  companyLocation: z.string().trim().max(160).default(""),
  hiringRole: z.string().trim().max(160).default(""),
  email: z.string().max(320).default(""),
  phone: z.string().max(40).default(""),
  postSummary: z.string().trim().max(600).default("")
});

const companyProfileSchema = z.object({
  industry: z.string().trim().max(120).default(""),
  description: z.string().trim().max(1200).default(""),
  location: z.string().trim().max(160).default(""),
  hiringRole: z.string().trim().max(160).default("")
});

type ExtractedPost = z.infer<typeof extractionSchema>;

export type QuickPostEvidence = {
  title: string;
  url: string;
  content: string;
};

export type QuickPostAnalysis = {
  person: {
    fullName: string;
    position: string;
    linkedinUrl: string;
  };
  emails: string[];
  primaryEmail: string;
  phone: string;
  company: {
    name: string;
    website: string;
    domain: string;
    industry: string;
    description: string;
    location: string;
  };
  hiringRole: string;
  postSummary: string;
  evidence: QuickPostEvidence[];
  warnings: string[];
  modelId: string;
};

export type QuickDraftInput = {
  userId: string;
  personName: string;
  personPosition?: string;
  personLinkedinUrl?: string;
  email: string;
  phone?: string;
  companyName: string;
  website?: string;
  domain?: string;
  industry?: string;
  description?: string;
  location?: string;
  hiringRole?: string;
  postSummary?: string;
  postText?: string;
  evidence?: QuickPostEvidence[];
  /** Optional persona override; auto-detected from the person's title when empty. */
  recipientType?: string;
  modelId?: string;
};

function uniqueStrings(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function extractEmails(text: string) {
  return uniqueStrings((text.match(EMAIL_PATTERN) ?? []).map((value) => value.toLowerCase()))
    .filter((value) => value.length <= 320);
}

function extractLinkedInProfiles(text: string) {
  return uniqueStrings((text.match(LINKEDIN_PROFILE_PATTERN) ?? []).map((value) => value.replace(/[.,;:]+$/, "")));
}

function extractUrls(text: string) {
  return uniqueStrings((text.match(URL_PATTERN) ?? []).map((value) => value.replace(/[.,;:]+$/, "")));
}

/**
 * True when the pasted text reads as a hiring post / job advert (role,
 * employment details, responsibilities, application instructions) rather
 * than an informal note. Deterministic so it works even when AI extraction
 * is unavailable, and drives the clean structured hiring email format.
 */
export function looksLikeHiringPost(text: string): boolean {
  const source = text.trim();
  if (source.length < 60) return false;
  let score = 0;
  let hasHiringSignal = false;
  if (/\b(job\s+(?:opportunity|opening|posting|alert|role)|job role|open\s+(?:role|position)|hiring|we(?:'re| are)\s+hiring|now hiring|vacancy)\b/i.test(source)) {
    score += 2;
    hasHiringSignal = true;
  }
  if (/\b(employment\s+type|job\s+type|full[- ]time|part[- ]time|contract)\b/i.test(source)) score += 1;
  if (/\b(ctc|lpa|salary|compensation|stipend)\b/i.test(source)) score += 1;
  if (/\b(key\s+responsibilities|responsibilities|what\s+you(?:'ll)?\s+do|what\s+they(?:'re| are)\s+looking\s+for|requirements|qualifications|preferred\s+(?:tech\s+)?stack|tech\s+stack|must[- ]have)\b/i.test(source)) score += 2;
  if (/\b(how\s+to\s+apply|apply\s+(?:now|directly|here|via|at|with)|send\s+(?:your\s+)?(?:updated\s+)?resume|share\s+(?:your\s+)?resume|email\s+(?:your\s+)?resume|dm\s+(?:your\s+)?resume)\b/i.test(source)) score += 1;
  if (/\b(?:experience\s*:?\s*\d|\d+\s*(?:\+|-|–|to)\s*\d*\s*years?|freshers?)\b/i.test(source)) score += 1;
  // Job-ad phrasing that does not always say "hiring" explicitly: a titled role
  // plus ownership / application language (e.g. "Founding Product Engineer …
  // You'll own features end to end … Send a short note to jobs@…").
  if (/\b(?:(?:founding|senior|staff|principal|lead|junior|associate)\s+)?(?:product|software|backend|back[- ]end|frontend|front[- ]end|full[- ]stack|data|machine learning|ml|ai|devops|infrastructure|platform|mobile|ios|android|site reliability|sre|security|qa|test|ui\/ux|design|growth|marketing|sales|operations|customer success)\s+(?:engineer|developer|designer|scientist|analyst|architect|manager|lead|intern|specialist|consultant)\b/i.test(source)) score += 2;
  if (/\byou(?:'ll| will)\s+(?:own|be responsible for|ship|build|design|develop|lead|manage)\b/i.test(source)) score += 1;
  if (/\bthis is a[n]?\s+(?:[\w-]+\s+){0,3}role\b/i.test(source)) score += 1;
  if (/\bsend\s+(?:a\s+)?(?:short\s+)?(?:note|email|intro|introduction|resume|cv|portfolio|application)\s+to\b/i.test(source)) score += 1;
  if (/\bno\s+(?:recruiters|agencies|staffing)\b/i.test(source)) score += 1;
  return hasHiringSignal || score >= 3;
}

function normalizePhone(value: string) {
  const trimmed = value.replace(/^tel:/i, "").trim();
  return /\+?\d[\d\s().-]{6,}\d/.test(trimmed) ? trimmed : "";
}

function phoneDigits(value: string) {
  return value.replace(/\D/g, "");
}

const PHONE_KEYWORD_PATTERN = /\b(whatsapp|phone|telephone|call|mobile|contact|reach|ping)\b/i;

/**
 * Read phone / WhatsApp numbers straight out of the pasted text, the same way
 * emails are read, so a number is found in whatever post the user pastes even
 * when the model misses it. Numbers are only ever taken from the text itself.
 *
 * Ranking: wa.me / tel: links first, then a number sitting next to
 * "WhatsApp", then next to phone/call/contact wording, then an explicit
 * international (+…) number, then any remaining plausible number. Amounts,
 * dates and short digit runs are skipped.
 */
export function extractPhones(text: string): string[] {
  const ranked: Array<{ value: string; digits: string; score: number; index: number }> = [];
  const seen = new Set<string>();

  const consider = (raw: string, index: number, score: number) => {
    const value = normalizePhone(raw);
    const allDigits = phoneDigits(value);
    const digits = allDigits.startsWith("00") ? allDigits.slice(2) : allDigits;
    if (!value || digits.length < 10 || digits.length > 15 || seen.has(digits)) return;
    seen.add(digits);
    ranked.push({ value, digits, score, index });
  };

  for (const match of text.matchAll(/wa\.me\/(\+?\d[\d-]*\d)/gi)) {
    consider(match[1]!, match.index ?? 0, 0);
  }
  for (const match of text.matchAll(/tel:(\+?[\d\s().-]{7,}\d)/gi)) {
    consider(match[1]!, match.index ?? 0, 0);
  }

  // Ignore digits that live inside email addresses or URLs.
  const cleaned = text
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, " ")
    .replace(/https?:\/\/[^\s)<>"',]+/gi, " ");

  const candidatePattern = /\+?\(?\d(?:[\s().-]*\d){6,14}/g;
  for (const match of cleaned.matchAll(candidatePattern)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const end = index + raw.length;
    // Part of a longer digit run (card number, long ID) — not a phone.
    if (/\d/.test(cleaned[end] ?? "")) continue;

    const before = cleaned.slice(Math.max(0, index - 12), index);
    const after = cleaned.slice(end, end + 18);
    if (/[₹$€]\s*$/.test(before) || /\brs\.?\s*$/i.test(before)) continue;
    if (/^\s*(lpa\b|per\s+(annum|year|month)|%|percent)/i.test(after)) continue;

    const context = `${cleaned.slice(Math.max(0, index - 48), index)} ${after}`;
    let score = 3;
    if (/\bwhatsapp\b/i.test(context)) score = 1;
    else if (PHONE_KEYWORD_PATTERN.test(context)) score = 2;
    else if (raw.trim().startsWith("+") || phoneDigits(raw).startsWith("00")) score = 2;

    consider(raw, index, score);
  }

  return ranked
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((item) => item.value);
}

function splitName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

function emailLocalPart(email: string) {
  const local = email.split("@")[0] ?? "";
  return local
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase())
    .trim();
}

function asEvidence(results: SearchEvidence[], limit = 6): QuickPostEvidence[] {
  return results.slice(0, limit).map((result) => ({
    title: result.title.slice(0, 300),
    url: result.url,
    content: result.content.slice(0, 1200)
  }));
}

function safeOrigin(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isSocialOrDirectory(url: string) {
  return isDirectoryHost(url) ||
    /(?:^|\.)(?:youtube\.com|youtu\.be|medium\.com|substack\.com|reddit\.com|tiktok\.com|pinterest\.com|threads\.net|bsky\.app|github\.com)$/i.test(
      registrableDomain(url) ?? ""
    );
}

/**
 * Choose a website we can actually defend: an explicitly pasted URL is
 * verified as-is, while search-result domains must also name-match the
 * company so a news article about the company never becomes its website.
 *
 * When `requiredDomain` is set (the recipient's email domain, or a domain the
 * post itself named), every candidate must live on that exact registrable
 * domain. Same-name companies on other TLDs are different companies, so no
 * fallback is allowed.
 */
async function chooseVerifiedWebsite(input: {
  companyName: string;
  explicitCandidates: string[];
  strictCandidates?: string[];
  searchResults: SearchEvidence[];
  requiredDomain?: string | null;
}): Promise<string | null> {
  const evidenceUrls = input.searchResults.map((result) => result.url);
  const seen = new Set<string>();
  const required = registrableDomain(input.requiredDomain ?? null);

  const tryCandidate = async (candidate: string, allowNameMismatch: boolean) => {
    const origin = safeOrigin(candidate);
    if (!origin) return null;
    const domain = registrableDomain(origin);
    if (!domain || seen.has(domain) || isSocialOrDirectory(domain)) return null;
    if (required && domain !== required) return null;
    seen.add(domain);
    if (!allowNameMismatch && !domainNameMatchesCompany(domain, input.companyName)) return null;
    return verifyCompanyWebsite(origin, evidenceUrls, input.companyName).catch(() => null);
  };

  for (const candidate of input.explicitCandidates.slice(0, 5)) {
    const verified = await tryCandidate(candidate, true);
    if (verified) return verified;
  }

  if (required) {
    // The anchor domain is authoritative even when no search result mentions
    // it; verify it directly instead of borrowing another company's site.
    return tryCandidate(`https://${required}`, true);
  }

  const strictCandidates = [
    ...(input.strictCandidates ?? []),
    ...input.searchResults
      .slice(0, 6)
      .map((result) => safeOrigin(result.url))
      .filter((value): value is string => Boolean(value))
  ];
  // More than one live domain whose name matches the company means the name
  // is ambiguous. Pick none rather than guessing the wrong same-name company.
  const nameMatchedDomains = new Set(
    strictCandidates
      .map((candidate) => registrableDomain(safeOrigin(candidate)))
      .filter((domain): domain is string => Boolean(domain))
      .filter((domain) => domainNameMatchesCompany(domain, input.companyName))
  );
  if (nameMatchedDomains.size > 1) return null;

  for (const candidate of strictCandidates) {
    const verified = await tryCandidate(candidate, false);
    if (verified) return verified;
  }

  return null;
}

async function searchCompany(name: string, hiringRole: string) {
  try {
    return await searchTavily(`${name} ${hiringRole ? `${hiringRole} ` : ""}company official website`);
  } catch {
    return [];
  }
}

/**
 * Search engines happily return generic job boards for a company name they
 * don't know. Only keep results that actually mention the company (or sit on
 * a domain that names it) so the writer never borrows another company's facts.
 */
function matchesCompanyEvidence(result: SearchEvidence, companyName: string) {
  const domain = registrableDomain(result.url);
  if (domain && domainNameMatchesCompany(domain, companyName)) return true;
  const nameKey = normalizeCompanyName(companyName);
  const tokens = nameKey.split("-").filter(Boolean);
  if (tokens.length === 0) return false;
  const haystack = `${result.title} ${result.content} ${result.url}`.toLowerCase();
  const compactName = nameKey.replace(/-/g, "");
  const compactHaystack = haystack.replace(/[^a-z0-9]/g, "");
  return tokens.every((token) => haystack.includes(token)) ||
    (compactName.length >= 5 && compactHaystack.includes(compactName));
}

function cleanEmail(value: string) {
  return value.trim().replace(/^mailto:/i, "").replace(/[.,;:)]+$/, "").toLowerCase();
}

function mergeExtraction(
  extracted: ExtractedPost,
  deterministic: {
    emails: string[];
    linkedinProfiles: string[];
    urls: string[];
    phones: string[];
  },
  postText: string
): ExtractedPost {
  const linkedin = extracted.personLinkedinUrl
    ? deterministic.linkedinProfiles.find((url) => url.toLowerCase() === extracted.personLinkedinUrl.toLowerCase()) ?? ""
    : deterministic.linkedinProfiles[0] ?? "";
  const extractedEmail = cleanEmail(extracted.email);
  const email = extractedEmail && deterministic.emails.includes(extractedEmail) ? extractedEmail : "";
  const extractedOrigin = safeOrigin(extracted.companyWebsite);
  const website = extractedOrigin
    ? deterministic.urls.find((url) => safeOrigin(url) === extractedOrigin) ?? ""
    : "";
  const extractedPhoneDigits = phoneDigits(extracted.phone);
  const aiPhone =
    extractedPhoneDigits.length >= 7 && phoneDigits(postText).includes(extractedPhoneDigits)
      ? normalizePhone(extracted.phone)
      : "";
  // Fall back to the number read directly from the text so a phone (or
  // WhatsApp) number in any pasted post is surfaced even if the model missed it.
  const phone = aiPhone || deterministic.phones[0] || "";
  return {
    ...extracted,
    personLinkedinUrl: linkedin,
    email,
    companyWebsite: website,
    phone
  };
}

export async function analyzePastedPost(input: {
  userId: string;
  postText: string;
  modelId?: string | null;
}): Promise<QuickPostAnalysis> {
  const text = input.postText.trim();
  if (text.length < 20) {
    throw new Error("Paste the post text first — at least a sentence or two.");
  }
  if (text.length > 20_000) {
    throw new Error("That text is too long. Paste up to 20,000 characters.");
  }

  const warnings: string[] = [];
  const deterministic = {
    emails: extractEmails(text),
    linkedinProfiles: extractLinkedInProfiles(text),
    urls: extractUrls(text),
    phones: extractPhones(text)
  };

  const modelId = await resolveOutreachModelId(input.userId, "", input.modelId ?? null);

  let extracted: ExtractedPost = extractionSchema.parse({});
  try {
    extracted = extractionSchema.parse(await invokeWithModelFallback(modelId, (model) =>
      model.withStructuredOutput(extractionSchema).invoke([
      "You extract contact and company details from a paste of a job post, LinkedIn post or email thread so a candidate can send one personal outreach email.",
      "Use ONLY facts stated in the post. Never invent a person, company, role, website, email or phone number. If something is not stated, return an empty string for it.",
      "The email address must be copied character-for-character from the post. Prefer a person's address over a generic careers/hello address when both appear, unless the post is clearly a job advert asking applicants to write to the generic address.",
      "phone is the person's phone or WhatsApp number copied exactly from the post, including the country code when stated; otherwise empty. Prefer a WhatsApp/mobile number over an office landline when both appear.",
      "personName is the person who wrote the post or the named hiring contact. If only a company account posted it with no individual name, return an empty string.",
      "personPosition is that person's title only if the post states it; otherwise empty.",
      "companyName is the company doing the hiring or the poster's employer — never a job board, social network, recruitment agency or AI tool mentioned in passing.",
      "hiringRole is the exact role being hired for, if the post advertises one; otherwise empty.",
      "companyDescription: only what the post itself says about what the company does. Do not add outside knowledge.",
      "postSummary: one sentence on why this post is relevant to a candidate reaching out (what they build, the role, or the ask).",
      "Return the JSON fields defined by the schema.",
      `POST TEXT:\n${text}`
    ].join("\n\n")), { writing: true }));
  } catch {
    warnings.push("AI extraction was unavailable, so we only used the details that could be read directly from the text.");
  }

  const merged = mergeExtraction(extracted, deterministic, text);
  const emails = uniqueStrings([
    ...(merged.email ? [merged.email.toLowerCase()] : []),
    ...deterministic.emails
  ]);
  const primaryEmail = emails[0] ?? "";
  if (!primaryEmail) {
    warnings.push("No email address was found in the text. Add the recipient's email below before writing.");
  }
  if (merged.phone && !merged.phone.trim().startsWith("+")) {
    const digits = phoneDigits(merged.phone);
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      warnings.push("A phone number was found in the post without a country code. WhatsApp will assume +91 for this 10-digit number — edit it if that doesn't fit.");
    }
  }

  // Company identity anchor, strongest signal first: a domain the post itself
  // names for this company, then the recipient's email domain, then the
  // website extracted from the post. Same-name companies on other TLDs are
  // different companies, so every later step is pinned to this exact domain.
  const extractedName = merged.companyName.trim();
  const anchorDomain = chooseCompanyAnchorDomain({
    companyName: extractedName,
    email: primaryEmail,
    text,
    explicitWebsite: merged.companyWebsite
  });
  const companyName = extractedName || (anchorDomain ? companyNameFromDomain(anchorDomain) : "");
  if (!companyName) {
    warnings.push("The post doesn't name a company, so the email will focus on the role and your resume.");
  }

  const rawSearchResults = companyName ? await searchCompany(companyName, merged.hiringRole) : [];
  const searchResults = companyName
    ? rawSearchResults.filter((result) =>
        anchorDomain
          // Same-name companies on other TLDs are different companies:
          // only evidence from this exact domain may shape the email.
          ? registrableDomain(result.url) === anchorDomain
          : matchesCompanyEvidence(result, companyName)
      )
    : [];
  if (companyName && searchResults.length === 0) {
    warnings.push(
      anchorDomain
        ? `No outside facts were found on ${anchorDomain}, so the email will rely on the post's own details.`
        : rawSearchResults.length > 0
          ? "Live search didn't return anything specific to this company, so the email will rely on the post's own details."
          : "Live company lookup was unavailable. Add a short description below so the email stays specific."
    );
  }

  const website = await chooseVerifiedWebsite({
    companyName,
    explicitCandidates: [
      ...(anchorDomain ? [`https://${anchorDomain}`] : []),
      merged.companyWebsite
    ],
    strictCandidates: deterministic.urls,
    searchResults,
    requiredDomain: anchorDomain
  });
  if (companyName && !website) {
    warnings.push("No verified company website was found, so the draft will rely on the post's own details.");
  }

  // Outside facts are only allowed when they belong to the verified company:
  // anchor-domain evidence, or pages on the selected website. With no verified
  // domain, a same-name company's search results must not shape the email.
  const scopedSearchResults = companyName
    ? anchorDomain
      ? searchResults
      : website
        ? searchResults.filter((result) => registrableDomain(result.url) === registrableDomain(website))
        : []
    : [];

  let profile = companyProfileSchema.parse({
    industry: merged.companyIndustry,
    description: merged.companyDescription,
    location: merged.companyLocation,
    hiringRole: merged.hiringRole
  });
  if (companyName && scopedSearchResults.length > 0) {
    try {
      const synthesized = await invokeWithModelFallback(modelId, (model) =>
        model.withStructuredOutput(companyProfileSchema).invoke([
        "You summarise a company for a candidate writing one personal cold email. Use ONLY the search evidence below; never add facts, funding, headcount, customers or news that the evidence does not state.",
        anchorDomain ? `This company is ${anchorDomain}. Never describe a same-name company on another domain.` : "",
        "description: 1-2 plain sentences on what the company builds and who it serves. industry: a short label (for example 'property technology', 'healthcare software'). location: headquarters or primary market only if stated. hiringRole: the specific open role if the post or evidence names one, otherwise empty.",
        "If the evidence does not support a field, return an empty string for it.",
        `Company: ${companyName}`,
        `Role the candidate is replying about: ${merged.hiringRole || "not stated"}`,
        `Post text:\n${text.slice(0, 4_000)}`,
        `Search evidence:\n${scopedSearchResults.map((result, index) => `${index + 1}. ${result.title} (${result.url})\n${result.content.slice(0, 900)}`).join("\n\n")}`
      ].join("\n\n")), { writing: true });
      profile = companyProfileSchema.parse({
        industry: synthesized.industry || profile.industry,
        description: synthesized.description || profile.description,
        location: synthesized.location || profile.location,
        hiringRole: synthesized.hiringRole || profile.hiringRole
      });
    } catch {
      // The evidence is still passed to the writer; a synthesis failure only
      // means the fallback fields from the post are used.
    }
  }

  return {
    person: {
      fullName: merged.personName,
      position: merged.personPosition,
      linkedinUrl: merged.personLinkedinUrl
    },
    emails,
    primaryEmail,
    phone: merged.phone,
    company: {
      name: companyName,
      website: website ?? "",
      domain: anchorDomain ?? "",
      industry: profile.industry,
      description: profile.description,
      location: profile.location
    },
    hiringRole: profile.hiringRole,
    postSummary: merged.postSummary,
    evidence: asEvidence(scopedSearchResults),
    warnings: uniqueStrings(warnings),
    modelId
  };
}

/**
 * Persist the (possibly user-edited) analysis as the user's company + contact,
 * then run the same email writer used by organic research leads.
 */
export async function createQuickOutreachDraft(input: QuickDraftInput) {
  const email = input.email.trim().toLowerCase();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) {
    throw new Error("Add a valid recipient email address.");
  }
  await assertRecipientAllowed({ userId: input.userId, email });
  const anchorDomain = chooseCompanyAnchorDomain({
    companyName: input.companyName,
    email,
    text: input.postText,
    explicitWebsite: input.website || (input.domain ? `https://${input.domain}` : "")
  });
  const companyName = input.companyName.trim()
    || (anchorDomain ? companyNameFromDomain(anchorDomain) : "")
    || NO_COMPANY_NAME;

  const evidence = (input.evidence ?? [])
    .filter((item) => item.url && item.title)
    // Evidence about a same-name company on another TLD must never leak into
    // this email (taurgo.com facts in a note to someone at taurgo.in).
    .filter((item) => !anchorDomain || registrableDomain(item.url) === anchorDomain)
    .slice(0, 8)
    .map((item) => ({
      title: item.title.slice(0, 300),
      url: item.url,
      content: item.content.slice(0, 1200)
    }));

  // The recipient's email domain is authoritative. A client-supplied website
  // on a different domain is discarded instead of being sent to the writer.
  const websiteCandidate = anchorDomain ? `https://${anchorDomain}` : input.website?.trim() || null;
  const verifiedWebsite = await verifyCompanyWebsite(
    websiteCandidate,
    evidence.map((item) => item.url),
    companyName
  ).catch(() => null);

  // A generic mailbox word (contact@/careers@/hr@) is not a person's name:
  // label the contact "Hiring team" so greetings stay a plain "Hello,".
  const localPartName = emailLocalPart(email);
  const personName = input.personName.trim()
    || (recipientFirstName(localPartName) ? localPartName : "Hiring team");
  const { firstName, lastName } = splitName(personName);
  const roleLine = input.hiringRole?.trim() || "";
  const summary = input.postSummary?.trim() || "";

  const { lead } = await prisma.$transaction((transaction) =>
    findOrCreateCompanyLead(transaction, input.userId, {
      name: companyName,
      website: verifiedWebsite,
      identityWebsite: anchorDomain ? `https://${anchorDomain}` : null,
      description: input.description?.trim() || null,
      industry: input.industry?.trim() || null,
      location: input.location?.trim() || null,
      fitReason: roleLine
        ? `Replying to a post about the ${roleLine} role${summary ? `: ${summary}` : "."}`
        : summary || "Reached out after seeing their post.",
      score: 100,
      evidence: evidence.length > 0 ? (evidence as unknown as Prisma.InputJsonValue) : undefined
    }),
  { maxWait: 10000, timeout: 30000 });

  const existing = await prisma.contact.findFirst({ where: { userId: input.userId, email } });
  const existingSourceData =
    existing?.sourceData && typeof existing.sourceData === "object" && !Array.isArray(existing.sourceData)
      ? existing.sourceData as Record<string, unknown>
      : {};
  const hasNewName = Boolean(input.personName.trim());

  const contactData = {
    companyLeadId: lead.id,
    firstName: hasNewName ? firstName : existing?.firstName || firstName,
    lastName: hasNewName ? lastName : existing?.lastName || lastName,
    fullName: hasNewName ? personName : existing?.fullName || personName,
    email,
    emails: uniqueStrings([...(existing?.emails ?? []), email]),
    emailVerified: true,
    emailSource: "pasted-post",
    position: input.personPosition?.trim() || existing?.position || roleLine || null,
    linkedinUrl: input.personLinkedinUrl?.trim() || existing?.linkedinUrl || null,
    phoneNumber: input.phone?.trim() || existing?.phoneNumber || null,
    confidence: 100,
    sourceProvider: "manual",
    apiCreditsUsed: 0,
    sourceData: {
      ...existingSourceData,
      reason: summary || (companyName === NO_COMPANY_NAME ? "Saw their post." : `Saw their post about ${companyName}.`),
      foundVia: "pasted-post",
      companyDomain: anchorDomain || null,
      hiringRole: roleLine || null,
      postExcerpt: input.postText?.trim().slice(0, 2_000) ?? null
    } as unknown as Prisma.InputJsonValue
  };

  const contact = existing
    ? await prisma.contact.update({ where: { id: existing.id }, data: contactData })
    : await prisma.contact.create({ data: { userId: input.userId, ...contactData } });

  const modelId = await resolveEmailModelId(input.userId, lead.id, input.modelId ?? null);
  const hiringPost = looksLikeHiringPost(input.postText ?? "");
  const intent = [
    hiringPost
      ? "This is a HIRING POST. Write a clean, short, structured application reply in plain text: an opening naming the exact role and company from the post, a `Why I fit:` section with 3-4 concise resume-backed bullets mapped to the post's requirements, a `Relevant stack:` line listing only technologies that appear in both the post and the candidate's resume, and one low-pressure next step. No emojis, no markdown, exact links only in the signature."
      : "Write a SHORT, human, one-to-one reply to the post below — a real note from the candidate to the person who posted it, not a cover letter or a template.",
    "Use the post's own details (role, problem, stack, domain) in the opening, then prove fit with 1-2 concrete results from the candidate's resume that match its strongest requirement. Drop irrelevant resume experience. Do not mention remote work unless the post itself raises it.",
    anchorDomain
      ? `Company identity: the recipient's address is on ${anchorDomain}, so this company's domain is ${anchorDomain}. Never mention, link or imply any other domain for them — a same-name company on a different domain or TLD is a different company.`
      : "",
    roleLine ? `The post is about the ${roleLine} role.` : "",
    summary ? `Post gist: ${summary}` : "",
    input.postText?.trim() ? `Original post (use only its stated facts):\n${input.postText.trim().slice(0, 2_500)}` : ""
  ].filter(Boolean).join("\n");

  const recipientPersona = resolveRecipientPersona(contact.position, input.recipientType);
  const draft = await generateOutreachEmail({
    userId: input.userId,
    leadId: lead.id,
    contactId: contact.id,
    modelId,
    intent,
    sourceNote: input.postText?.trim().slice(0, 3_000) || undefined,
    recipientType: input.recipientType || undefined,
    style: hiringPost ? "quick-hiring" : "quick"
  });

  return {
    leadId: lead.id,
    contactId: contact.id,
    company: {
      id: lead.id,
      name: lead.name,
      website: lead.website,
      industry: lead.industry,
      description: lead.description,
      location: lead.location
    },
    contact: {
      id: contact.id,
      fullName: contact.fullName,
      position: contact.position,
      email: contact.email,
      linkedinUrl: contact.linkedinUrl,
      phoneNumber: contact.phoneNumber,
      recipientPersona
    },
    draft,
    modelId
  };
}
