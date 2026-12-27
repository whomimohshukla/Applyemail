import { isDirectoryHost } from "../../services/website-verify.service.js";

/**
 * Privacy Sanitizer Agent
 * -----------------------
 * Every public string and URL passes through this module before it reaches a
 * PublicCompany / PublicCompanySignal / PublicCompanySource row. It removes
 * emails, phone numbers, embedded links and private/internal hostnames, and
 * caps lengths so public cards stay clean and predictable.
 *
 * This is defense-in-depth: the Publisher ALSO never selects user ids, emails,
 * prompts, resumes, contacts, fit reasons, scores or outreach content.
 */

const TRACKING_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
  "fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "ref", "ref_src",
  "source", "trk", "tracking", "igshid", "s"
]);

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…"
};

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, decimal: string) => {
      const code = Number.parseInt(decimal, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? match);
}

export function stripHtml(value: string): string {
  return decodeHtmlEntities(
    value
      .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(?:p|div|li|tr|td|th|h[1-6])>/gi, " ")
      // Inline tags (strong, em, span, a…) must not insert a space before
      // punctuation that sat right after the closing tag.
      .replace(/<[^>]+>/g, "")
  );
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host === "::1" || host === "0.0.0.0") return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") ||
      host.endsWith(".lan") || host.endsWith(".home.arpa")) return true;
  if (host === "metadata" || host === "instance-data" || host === "metadata.google.internal") return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split(".").map(Number) as [number, number, number, number];
    if (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) return true;
  }
  if (host.includes(":") && (/^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("ff"))) return true;
  return false;
}

export function sanitizePublicUrl(
  raw: string | null | undefined,
  options: { rejectDirectory?: boolean; maxLength?: number } = {}
): string | null {
  const value = raw?.trim();
  if (!value || value.length > 2048) return null;
  let url: URL;
  try {
    url = /^[a-z][a-z0-9+.-]*:/i.test(value)
      ? new URL(value)
      : new URL(`https://${value}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname.includes(".") || isPrivateHost(url.hostname)) return null;
  if (options.rejectDirectory && isDirectoryHost(url.hostname)) return null;

  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith("utm_")) {
      url.searchParams.delete(key);
    }
  }
  // Keep the URL tidy without destroying meaningful paths or query strings.
  const serialized = url.toString();
  const maxLength = options.maxLength ?? 1000;
  return serialized.length <= maxLength ? serialized : null;
}

export function sanitizePublicText(
  raw: string | null | undefined,
  options: { maxLength?: number; stripLinks?: boolean } = {}
): string | null {
  if (!raw) return null;
  const maxLength = options.maxLength ?? 600;
  let text = stripHtml(String(raw));
  // Remove email addresses before phone numbers (an email can look numeric).
  text = text.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, " ");
  if (options.stripLinks !== false) {
    text = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ");
    text = text.replace(/\bmailto:\S+/gi, " ");
  }
  // Phone-like sequences: require at least 10 digits so years, funding
  // amounts ("$4M"), team sizes and short numbers survive intact.
  text = text.replace(/(?<![\w$])(?:\+?\d[\d\s().-]{7,}\d)(?![\w%])/g, (match) => {
    const digits = match.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 16 ? " " : match;
  });
  // Strip obvious social handles and contact labels that may precede a name.
  text = text
    .replace(/\b(?:contact|email|call|phone|whatsapp|telegram)\s*:\s*/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:|/-]+|[\s,;:|/-]+$/g, "")
    .trim();
  if (!text) return null;
  if (text.length > maxLength) {
    const cut = text.slice(0, maxLength - 1);
    const lastSpace = cut.lastIndexOf(" ");
    text = `${cut.slice(0, lastSpace > maxLength * 0.6 ? lastSpace : cut.length).trim()}…`;
  }
  return text || null;
}

export function sanitizeCompanyName(raw: string | null | undefined): string | null {
  const cleaned = sanitizePublicText(raw, { maxLength: 120 })
    // Company names should never contain hashtags or repeated punctuation.
    ?.replace(/\s+/g, " ")
    .trim();
  if (!cleaned || !/[a-z0-9]/i.test(cleaned)) return null;
  return cleaned;
}

export function slugifyPublicCompany(name: string, domain?: string | null): string {
  const fromName = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (fromName) return fromName;
  const fromDomain = domain?.split(".")[0]?.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (fromDomain || "company").slice(0, 64);
}
