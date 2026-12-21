import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatOpenAI } from "@langchain/openai";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { env, getGeminiApiKey } from "../config/env.js";
import { modelIdSchema, resumeProfileSchema, type ResumeLinks, type ResumeProfile } from "./research.schemas.js";

const maximumResumeCharacters = 60_000;

type ModelOptions = {
  temperature?: number;
  maxRetries?: number;
  timeout?: number;
};

function createGeminiModel(model: string, options: ModelOptions = {}) {
  return new ChatGoogleGenerativeAI({
    model,
    apiKey: getGeminiApiKey(),
    temperature: options.temperature ?? 0,
    // Never let the SDK retry a quota-exhausted (429) request: Google sends a
    // Retry-After that can be hours long for daily free-tier quotas, which
    // made single AI actions appear to hang indefinitely. Fail fast instead
    // and let `invokeWithModelFallback` move to the next model immediately.
    // (This LangChain version has no `timeout` field for the Google model;
    // callers enforce per-attempt timeouts with a race.)
    maxRetries: options.maxRetries ?? 0
  });
}

const providerOptions = [
  {
    id: "openai/gpt-4.1-mini",
    label: "GPT-4.1 mini",
    provider: "OpenAI",
    configured: () => Boolean(env.OPENAI_API_KEY),
    model: (options: ModelOptions = {}) => new ChatOpenAI({
      model: "gpt-4.1-mini",
      apiKey: env.OPENAI_API_KEY,
      temperature: options.temperature ?? 0,
      maxRetries: options.maxRetries ?? 0,
      timeout: options.timeout ?? 30_000
    })
  },
  {
    id: "google/gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    provider: "Google",
    configured: () => Boolean(getGeminiApiKey()),
    model: (options: ModelOptions = {}) => createGeminiModel("gemini-2.5-flash", options)
  },
  {
    // Free-tier eligible on Google's Gemini API (rate-limited); the strongest
    // Flash-class model for research synthesis and email writing.
    id: "google/gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    provider: "Google",
    configured: () => Boolean(getGeminiApiKey()),
    model: (options: ModelOptions = {}) => createGeminiModel("gemini-3.8-flash", options)
  },
  {
    id: "google/gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    provider: "Google",
    configured: () => Boolean(getGeminiApiKey()),
    model: (options: ModelOptions = {}) => createGeminiModel("gemini-3.6-flash", options)
  },
  {
    id: "google/gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash-Lite",
    provider: "Google",
    configured: () => Boolean(getGeminiApiKey()),
    model: (options: ModelOptions = {}) => createGeminiModel("gemini-2.5-flash-lite", options)
  }
] as const;

export function getConfiguredModels() {
  return providerOptions
    .filter((provider) => provider.configured())
    .map(({ id, label, provider }) => ({ id, label, provider }));
}

/** Best free-tier Gemini model for writing (email drafts, polish, campaign copy). */
export const BEST_FREE_GEMINI_MODEL_ID = "google/gemini-3.8-flash";
const FREE_GEMINI_FALLBACK_MODEL_IDS = [
  BEST_FREE_GEMINI_MODEL_ID,
  // Prefer the fast, reliable 2.5 Flash before the other 3.x models, which
  // share the same overloaded free-tier capacity as 3.8 Flash.
  "google/gemini-2.5-flash",
  "google/gemini-3.6-flash",
  "google/gemini-2.5-flash-lite"
] as const;

/** Ordered list of configured free Gemini models for email generation. */
export function getBestFreeGeminiModelIds(): string[] {
  if (!getGeminiApiKey()) return [];
  return FREE_GEMINI_FALLBACK_MODEL_IDS.filter((id) => isModelConfigured(id));
}

/**
 * Returns the best configured free Gemini model for email generation, or
 * null when no Gemini key is configured so callers can fall back.
 */
export function getBestFreeGeminiModelId(): string | null {
  return getBestFreeGeminiModelIds()[0] ?? null;
}

// ---------------------------------------------------------------------------
// Model fallback chain
//
// Free-tier Gemini quotas are per model (currently as low as 20 requests/day
// for the newest Flash models), so a single exhausted model used to fail —
// or, with SDK retries enabled, hang — every AI action. This chain tries the
// requested model first, then every other configured model, and remembers
// quota-exhausted models for a cooldown so later requests skip the dead
// endpoint instead of paying a wasted round-trip every time.
// ---------------------------------------------------------------------------

const MODEL_FALLBACK_ORDER = [
  "google/gemini-2.5-flash",
  "google/gemini-3.8-flash",
  "google/gemini-3.6-flash",
  "google/gemini-2.5-flash-lite",
  "openai/gpt-4.1-mini"
] as const;

const RATE_LIMITED_MODEL_COOLDOWN_MS = 10 * 60_000;
const MODEL_CALL_TIMEOUT_MS = 30_000;
const rateLimitedModelCooldownUntil = new Map<string, number>();

/** Preferred model first, then the rest of the configured chain. */
export function getModelFallbackChain(preferredModelId: string): string[] {
  const configured = new Set<string>(getConfiguredModels().map((model) => model.id));
  const chain = [preferredModelId, ...MODEL_FALLBACK_ORDER].filter(
    (id, index, all) => all.indexOf(id) === index && configured.has(id)
  );
  return chain.length > 0 ? chain : [...configured];
}

function isModelCoolingDown(modelId: string): boolean {
  return (rateLimitedModelCooldownUntil.get(modelId) ?? 0) > Date.now();
}

/**
 * Run a chat-model call against the fallback chain. Each attempt is bounded
 * by a timeout and runs with SDK retries disabled, so a quota-exhausted or
 * overloaded model fails over to the next configured model in well under a
 * second instead of holding the request open.
 */
export async function invokeWithModelFallback<T>(
  preferredModelId: string,
  run: (model: BaseChatModel) => Promise<T>,
  options: { writing?: boolean; timeoutMs?: number } = {}
): Promise<T> {
  const chain = getModelFallbackChain(preferredModelId);
  const ready = chain.filter((id) => !isModelCoolingDown(id));
  const order = ready.length > 0 ? ready : chain;
  const timeoutMs = options.timeoutMs ?? MODEL_CALL_TIMEOUT_MS;
  let lastError: unknown;
  for (const modelId of order) {
    try {
      const model = options.writing
        ? getWritingChatModel(modelId, { maxRetries: 0, timeout: timeoutMs })
        : getConfiguredModel(modelId);
      const call = run(model);
      // The abandoned request must not surface as an unhandled rejection
      // when the timeout wins the race.
      call.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${modelId} timed out after ${timeoutMs}ms.`)),
          timeoutMs
        );
      });
      try {
        return await Promise.race([call, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (error) {
      lastError = error;
      const category = getModelErrorCategory(error);
      if (category === "rate_limited") {
        rateLimitedModelCooldownUntil.set(modelId, Date.now() + RATE_LIMITED_MODEL_COOLDOWN_MS);
        continue;
      }
      // A rejected request (400) fails identically on every model; retrying
      // it elsewhere would only burn quota.
      if (category === "request_rejected") throw error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("No configured AI model could complete this request.");
}

export function isModelConfigured(modelId: string) {
  return getConfiguredModels().some((model) => model.id === modelId);
}

export function getConfiguredModel(modelId: string) {
  const parsedModelId = modelIdSchema.safeParse(modelId);
  if (!parsedModelId.success) {
    throw new Error("Select a supported OpenAI or Gemini model.");
  }
  const provider = providerOptions.find((option) => option.id === parsedModelId.data);
  if (!provider?.configured()) {
    throw new Error(`The API key for ${provider?.provider ?? "the selected AI model"} is not configured in server/.env.`);
  }
  return provider.model();
}

/**
 * Slightly warmer model used for outreach copy. Research stays deterministic
 * (temperature 0), while writing gets enough variation that two drafts for the
 * same person are never copy-pasted boilerplate.
 */
export function getWritingChatModel(
  modelId: string,
  options: { maxRetries?: number; timeout?: number } = {}
): BaseChatModel {
  const parsedModelId = modelIdSchema.safeParse(modelId);
  if (!parsedModelId.success) {
    throw new Error("Select a supported OpenAI or Gemini model.");
  }
  const provider = providerOptions.find((option) => option.id === parsedModelId.data);
  if (!provider?.configured()) {
    throw new Error(`The API key for ${provider?.provider ?? "the selected AI model"} is not configured in server/.env.`);
  }
  return provider.model({ temperature: 0.7, ...options });
}

export function getModelReadiness() {
  const models = getConfiguredModels();
  return {
    models,
    aiConfigured: models.length > 0,
    searchConfigured: Boolean(env.TAVILY_API_KEY)
  };
}

export function assertAiConfigured() {
  if (getConfiguredModels().length === 0) {
    throw new Error("No AI model is configured. Add OPENAI_API_KEY or GEMINI_API_KEY to server/.env.");
  }
}

export type AnchoredLink = { text: string; url: string };

export type ExtractedResumeContact = {
  email: string;
  phone: string;
  currentRole: string;
  links: ResumeLinks;
};

const emptyResumeLinks: ResumeLinks = { portfolio: "", github: "", linkedin: "", website: "", twitter: "", facebook: "", instagram: "", youtube: "", blog: "", medium: "", devto: "", dribbble: "", behance: "", codepen: "", stackoverflow: "", kaggle: "", leetcode: "" };

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(Number(dec)));
}

function normalizeHttpUrl(raw: string): string | null {
  const trimmed = decodeHtmlEntities(raw).trim().replace(/[),.;]+$/, "");
  if (!trimmed) return null;
  try {
    const url = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`https://${trimmed.replace(/^\/+/, "")}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) return null;
    return url.href;
  } catch {
    return null;
  }
}

function pathSegments(url: string): string[] {
  try {
    return new URL(url).pathname.split("/").filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Classify hyperlink anchors (PDF annotations / DOCX hyperlinks) into the
 * candidate's own contact details. Scoring prefers profile-level URLs
 * (github.com/<user>, linkedin.com/in/<slug>, a Portfolio anchor) over
 * project/repo/live-demo links deeper in the document, so e.g. a GitHub
 * repo link in a project bullet never overwrites the profile GitHub URL.
 */
export function extractLinksFromAnchors(anchors: AnchoredLink[]): {
  email: string;
  phone: string;
  links: ResumeLinks;
} {
  const best = new Map<keyof ResumeLinks, { url: string; score: number }>();
  let email = "";
  let phone = "";
  const consider = (key: keyof ResumeLinks, url: string, score: number) => {
    const current = best.get(key);
    if (!current || score > current.score) best.set(key, { url, score });
  };

  anchors.forEach((anchor, index) => {
    const rawUrl = decodeHtmlEntities(anchor.url).trim();
    const text = decodeHtmlEntities(anchor.text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const lowerText = text.toLowerCase();
    const tieBreak = -index * 0.01;

    if (/^mailto:/i.test(rawUrl)) {
      if (!email) email = decodeURIComponent(rawUrl.slice("mailto:".length).split("?")[0] ?? "").trim();
      return;
    }
    if (/^tel:/i.test(rawUrl)) {
      if (!phone) phone = decodeURIComponent(rawUrl.slice("tel:".length)).trim();
      return;
    }

    const url = normalizeHttpUrl(rawUrl);
    if (!url) return;
    let hostname = "";
    try { hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return; }
    const segments = pathSegments(url);
    const labelBonus = (label: string) => (lowerText.includes(label) ? 25 : 0);

    if (hostname === "linkedin.com" || hostname.endsWith(".linkedin.com")) {
      if (segments[0]?.toLowerCase() === "in" && segments.length >= 2) {
        consider("linkedin", url, 100 + labelBonus("linkedin") + tieBreak);
      }
      return;
    }
    if (hostname === "github.com") {
      consider("github", url, (segments.length === 1 ? 100 : 20) + labelBonus("github") + tieBreak);
      return;
    }
    // Every other profile a resume may link — classified by host so no
    // link type is silently dropped (labels boost the score).
    const socialHost: Array<[RegExp, keyof ResumeLinks, string]> = [
      [/^(twitter\.com|x\.com)$/, "twitter", "twitter"],
      [/^facebook\.com$/, "facebook", "facebook"],
      [/^instagram\.com$/, "instagram", "instagram"],
      [/^(youtube\.com|youtu\.be)$/, "youtube", "youtube"],
      [/^(medium\.com|.*\.medium\.com)$/, "medium", "medium"],
      [/^dev\.to$/, "devto", "dev"],
      [/^dribbble\.com$/, "dribbble", "dribbble"],
      [/^behance\.net$/, "behance", "behance"],
      [/^codepen\.io$/, "codepen", "codepen"],
      [/^stackoverflow\.com$/, "stackoverflow", "stack overflow"],
      [/^kaggle\.com$/, "kaggle", "kaggle"],
      [/^leetcode\.com$/, "leetcode", "leetcode"]
    ];
    const social = socialHost.find(([pattern]) => pattern.test(hostname));
    if (social) {
      consider(social[1], url, 100 + labelBonus(social[2]) + tieBreak);
      return;
    }
    if (/(^|\.)tiktok\.com$/.test(hostname)) return;

    const isPortfolioHost = /\.(vercel\.app|netlify\.app|github\.io|web\.app|pages\.dev)$/.test(hostname);
    const shallow = segments.length <= 1;
    if (lowerText.includes("portfolio")) {
      consider("portfolio", url, 100 + (shallow ? 20 : 0) + tieBreak);
    } else if (lowerText.includes("blog") || lowerText.includes("writing")) {
      consider("blog", url, 90 + tieBreak);
    } else if (lowerText.includes("website") || lowerText === "site" || lowerText.includes("resume") || lowerText === "cv") {
      consider("website", url, 80 + tieBreak);
    } else if (isPortfolioHost && shallow) {
      consider("portfolio", url, 60 + tieBreak);
    } else if (shallow) {
      consider("website", url, 30 + tieBreak);
    }
  });

  const links: ResumeLinks = { ...emptyResumeLinks };
  for (const [key, candidate] of best) {
    links[key] = candidate.url.replace(/\/$/, "");
  }
  return { email, phone, links };
}

function extractCurrentRoleFromText(text: string): string {
  const lines = text.split("\n");
  const roleLike = /engineer|developer|manager|designer|architect|consultant|analyst|scientist|lead|founder|intern|administrator|coordinator|specialist|director|marketer|recruiter/i;
  const clean = (line: string) => line.replace(/^[-•\u2022\s]+/, "").replace(/\s{2,}/g, " ").trim();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!/\b(present|current)\b/i.test(line) || !/\b(19|20)\d{2}\b/.test(line)) continue;
    const sameLine = clean(
      line.replace(/\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)?\s*(19|20)\d{2}\s*[-–—]\s*(present|current).*$/i, "")
    );
    if (sameLine && roleLike.test(sameLine) && sameLine.split(/\s+/).length <= 8) return sameLine;
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const candidate = clean(lines[j] ?? "");
      if (candidate && candidate.length <= 80 && roleLike.test(candidate)) return candidate;
    }
  }
  return "";
}

/**
 * Deterministic contact extraction from resume text (+ hyperlink anchors
 * when available): email, phone, profile-level links and current role.
 * This is the source of truth merged over the AI-extracted profile,
 * because plain-text extraction loses hyperlink targets (a resume header
 * often reads just "Portfolio | LinkedIn | GitHub" with no visible URLs).
 */
export function extractContactFromText(text: string, anchors: AnchoredLink[] = []): ExtractedResumeContact {
  const allAnchors: AnchoredLink[] = [...anchors];
  for (const match of text.matchAll(/\[([^\]]+)\]\((https?:[^)\s]+|mailto:[^)\s]+|tel:[^)\s]+)\)/gi)) {
    allAnchors.push({ text: match[1] ?? "", url: match[2] ?? "" });
  }
  const fromAnchors = extractLinksFromAnchors(allAnchors);
  const links: ResumeLinks = { ...fromAnchors.links };

  const explicitPattern = /(?:https?:\/\/|www\.)[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s<>()"']*)?/gi;
  const hostPattern = /\b(?:www\.)?(?:linkedin\.com\/in\/[A-Za-z0-9_%.-]+|github\.com\/[A-Za-z0-9_.-]+)\b/gi;
  const portfolioPattern = /\b[a-z0-9][a-z0-9.-]*\.(?:vercel\.app|netlify\.app|github\.io|web\.app|pages\.dev)\b(?:\/[^\s<>()"']*)?/gi;
  const visible = extractLinksFromAnchors([
    ...(text.match(explicitPattern) ?? []).map((url) => ({ text: "", url })),
    ...(text.match(hostPattern) ?? []).map((url) => ({ text: "", url })),
    ...(text.match(portfolioPattern) ?? []).map((url) => ({ text: "", url })),
  ]);
  for (const key of Object.keys(links) as Array<keyof ResumeLinks>) {
    if (!links[key] && visible.links[key]) links[key] = visible.links[key];
  }

  let email = fromAnchors.email;
  if (!email) {
    email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? "";
  }

  let phone = fromAnchors.phone;
  if (!phone) {
    const labelled = text.match(/(?:mobile|phone|tel(?:ephone)?|whatsapp)\s*[:\-]?\s*(\+?\d[\d\s().-]{6,}\d)/i)?.[1];
    const bare = text.match(/\+\d{1,3}(?:[\s.-]\d{2,5}){2,4}/)?.[0];
    const candidate = (labelled || bare || "").trim();
    const digits = candidate.replace(/\D/g, "");
    if (digits.length >= 7 && digits.length <= 15) phone = candidate;
  }

  return {
    email,
    phone,
    currentRole: extractCurrentRoleFromText(text),
    links
  };
}

export function mergeExtractedResumeContact(
  profile: ResumeProfile,
  extracted: ExtractedResumeContact
): ResumeProfile {
  const links: ResumeLinks = { ...emptyResumeLinks, ...(profile.links ?? {}) };
  for (const key of Object.keys(links) as Array<keyof ResumeLinks>) {
    const fromResume = extracted.links[key]?.trim();
    if (fromResume) links[key] = fromResume;
    else if (links[key]) {
      const normalized = normalizeHttpUrl(links[key]!);
      links[key] = normalized ? normalized.replace(/\/$/, "") : links[key]!;
    }
  }
  const currentRole = extracted.currentRole || profile.currentRole || profile.roles?.[0] || "";
  return resumeProfileSchema.parse({
    ...profile,
    headline: profile.headline?.trim() ? profile.headline : currentRole,
    currentRole,
    email: extracted.email || profile.email || "",
    phone: extracted.phone || profile.phone || "",
    links
  });
}

export async function extractResumeDocument(
  buffer: Buffer,
  mimeType: string
): Promise<{ text: string; contact: ExtractedResumeContact }> {
  let parsedText: string;
  let anchors: AnchoredLink[] = [];
  if (mimeType === "application/pdf") {
    const parser = new PDFParse({ data: buffer });
    try {
      const info = await parser.getInfo({ parsePageInfo: true });
      anchors = (info.pages ?? []).flatMap((page) => page.links ?? []);
      parsedText = (await parser.getText({ parseHyperlinks: true })).text;
    } catch (error) {
      throw new Error("The resume file could not be read. Check that it is a valid PDF or DOCX.", { cause: error });
    } finally {
      await parser.destroy();
    }
  } else {
    try {
      parsedText = (await mammoth.extractRawText({ buffer })).value;
      const html = (await mammoth.convertToHtml({ buffer })).value;
      anchors = [...html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((match) => ({
        url: decodeHtmlEntities(match[1] ?? ""),
        text: decodeHtmlEntities((match[2] ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
      }));
    } catch (error) {
      throw new Error("The resume file could not be read. Check that it is a valid PDF or DOCX.", { cause: error });
    }
  }
  const text = parsedText.replace(/\u0000/g, "").replace(/\r\n/g, "\n").trim();
  if (text.length < 80) {
    throw new Error("We could not find enough readable text in that resume file.");
  }
  const contact = extractContactFromText(text, anchors);
  const contactLines = [
    contact.email ? `Email: ${contact.email}` : "",
    contact.phone ? `Phone: ${contact.phone}` : "",
    contact.links.github ? `GitHub: ${contact.links.github}` : "",
    contact.links.linkedin ? `LinkedIn: ${contact.links.linkedin}` : "",
    contact.links.portfolio ? `Portfolio: ${contact.links.portfolio}` : "",
    contact.links.website ? `Website: ${contact.links.website}` : "",
    contact.currentRole ? `Current role: ${contact.currentRole}` : "",
  ].filter(Boolean);
  const textWithBlock = contactLines.length > 0
    ? `${text}\n\n[Contact details + links extracted from this resume]\n${contactLines.join("\n")}`
    : text;
  return { text: textWithBlock.slice(0, maximumResumeCharacters), contact };
}

export async function extractResumeText(buffer: Buffer, mimeType: string) {
  return (await extractResumeDocument(buffer, mimeType)).text;
}

export async function analyzeResume(text: string, modelId: string): Promise<ResumeProfile> {
  assertAiConfigured();
  const profile = await invokeWithModelFallback(modelId, (model) =>
    model.withStructuredOutput(resumeProfileSchema).invoke(
    [
      "Extract a professional profile from this resume.",
      "Use only information stated in the resume. Do not infer missing facts.",
      "Use empty strings and arrays when information is absent. Use null for unknown yearsExperience.",
      "Keep the summary concise and preserve skill and role names.",
      "Put the candidate's most recent/current role first in roles, and set headline to that current role title when the resume states one (otherwise a concise professional headline). Set currentRole to the exact title of the current/most recent job from the experience headings.",
      "Extract a few concrete projects and measurable achievements when they are stated; do not invent metrics.",
      "Extract the candidate's portfolio, personal website, GitHub and LinkedIn URLs into links when they appear in the resume (including the [Contact details + links extracted from this resume] block and markdown-style [text](url) links). Use an empty string when a link is absent. Profile-level URLs only (github.com/<user>, linkedin.com/in/<slug>) — never project/repo URLs.",
      "Put the candidate's own email address in `email` and phone number in `phone` exactly as printed in the resume header/contact line (or the extracted contact block). Do not repeat email/phone anywhere else in the profile.",
      `RESUME TEXT:\n${text.slice(0, maximumResumeCharacters)}`
    ].join("\n\n")
    )
  );
  return resumeProfileSchema.parse(profile);
}

export function getResearchChatModel(modelId: string): BaseChatModel {
  return getConfiguredModel(modelId);
}

export function getModelErrorCategory(error: unknown) {
  const message = getErrorSignals(error).join(" ");
  if (/API_KEY_INVALID|api key not valid|invalid api key|incorrect api key|unauthorized/i.test(message)) {
    return "invalid_api_key";
  }
  if (/429|rate.?limit|quota exceeded|resource_exhausted/i.test(message)) {
    return "rate_limited";
  }
  if (/403|permission.?denied|forbidden|not authorized/i.test(message)) {
    return "permission_denied";
  }
  if (/404|model.*not found|not found.*model|unsupported model/i.test(message)) {
    return "model_unavailable";
  }
  if (/400|bad request|invalid.argument|invalid request/i.test(message)) {
    return "request_rejected";
  }
  if (/timeout|timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(message)) {
    return "network_error";
  }
  return "provider_error";
}

function getErrorSignals(error: unknown, depth = 0, seen = new Set<object>()): string[] {
  if (depth > 4 || error === null || error === undefined) return [];
  if (typeof error !== "object") return [String(error)];
  if (seen.has(error)) return [];
  seen.add(error);

  const record = error as Record<string, unknown>;
  const signals: string[] = [];
  for (const key of ["name", "message", "code", "status", "statusText", "reason"]) {
    const value = record[key];
    if (typeof value === "string" || typeof value === "number") signals.push(String(value));
  }
  if (record.cause) signals.push(...getErrorSignals(record.cause, depth + 1, seen));
  if (Array.isArray(record.errorDetails)) {
    for (const detail of record.errorDetails) {
      signals.push(...getErrorSignals(detail, depth + 1, seen));
    }
  }
  return signals;
}

export function getModelErrorMessage(error: unknown, modelId: string) {
  const category = getModelErrorCategory(error);
  const keyName = modelId.startsWith("google/") ? "GEMINI_API_KEY" : "OPENAI_API_KEY";

  if (category === "invalid_api_key") {
    return `The selected AI provider rejected ${keyName}. Replace it in server/.env with a valid key, then restart the API.`;
  }
  if (category === "rate_limited") {
    return "Every configured AI model is currently out of quota (Gemini free-tier limits are per model per day). Wait for the daily quota to reset, switch model if another is offered in the dropdown, or add a paid OPENAI_API_KEY / billing on the Gemini project.";
  }
  if (category === "permission_denied") {
    return `The AI provider denied access to the selected model. Check ${keyName}, enable the provider API for this project, and confirm the model is available to your account.`;
  }
  if (category === "model_unavailable") {
    return "The selected AI model was not found or is unavailable to this account. Check the model selection and provider access.";
  }
  if (category === "request_rejected") {
    return `The AI provider rejected this request. Check that ${keyName} is valid, the selected model is available to your account, and the request fits the provider's limits.`;
  }
  if (category === "network_error") {
    return "ApplyEmail could not reach the AI provider. Check your internet connection and provider status, then try again.";
  }
  return "The selected AI provider could not complete this request. Check the API key, account access, and model availability.";
}

export function draftResearchPrompt(profile: ResumeProfile) {
  const experience = profile.headline || profile.roles.slice(0, 3).join(", ") || "an experienced professional";
  const skills = profile.skills.slice(0, 8).join(", ");
  const industries = profile.industries.slice(0, 4).join(", ");
  const market = industries
    ? `${industries} companies, plus adjacent industries only where the fit is clear`
    : "companies whose product and engineering work genuinely matches my experience";
  return [
    `Find 10-15 real early-stage or growing product companies where my experience as ${experience} could make a practical impact.`,
    `Focus on ${market}.`,
    skills ? `I do my best work with ${skills}, so prioritize teams that build with them.` : "",
    "Prefer small, hands-on product teams with a real engineering culture; skip agencies, consultancies, outsourcing shops and job boards."
  ].filter(Boolean).join(" ");
}
