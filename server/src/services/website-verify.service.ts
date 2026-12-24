import dns from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Official-website verification for researched companies.
 *
 * A website is only shown to the user after it proves itself real:
 * 1. It parses as http(s) and is NOT a directory/profile host
 *    (LinkedIn, Crunchbase, Dealroom, Wellfound, … are profiles ABOUT a
 *    company, never its website).
 * 2. Its hostname actually resolves in DNS (kills invented domains).
 * 3. A live HTTP fetch succeeds (2xx/3xx) without redirecting to a
 *    different registrable domain (kills parked/sold/typo domains).
 *    Bot-block responses (401/403/429) and TLS/fetch failures are only
 *    accepted when the same domain appears in the search evidence —
 *    i.e. a real search result independently corroborates the domain.
 *
 * Anything that fails is dropped (null / "") rather than shown wrong:
 * no website is always better than a wrong website.
 */

const DIRECTORY_HOSTS = new Set([
  "linkedin.com", "crunchbase.com", "wellfound.com", "wellfound.io",
  "facebook.com", "instagram.com", "twitter.com", "x.com",
  "glassdoor.com", "indeed.com", "zoominfo.com", "rocketreach.co",
  "theorg.com", "dealroom.co", "tracxn.com", "pitchbook.com", "owler.com",
  "g2.com", "capterra.com", "producthunt.com", "ycombinator.com",
  "angel.co", "wellfound.com", "builtin.com", "similarminds.com",
  "ashbyhq.com", "greenhouse.io", "lever.co", "workable.com", "tealhq.com",
  "smartrecruiters.com", "jobvite.com", "icims.com", "myworkday.com"
]);

export function registrableDomain(hostOrUrl: string | null | undefined): string | null {
  if (!hostOrUrl?.trim()) return null;
  try {
    const url = /^https?:\/\//i.test(hostOrUrl) ? new URL(hostOrUrl) : new URL(`https://${hostOrUrl}`);
    const host = url.hostname.replace(/^www\./, "").replace(/\.$/, "").toLowerCase();
    const parts = host.split(".").filter(Boolean);
    if (parts.length === 0) return null;
    if (parts.length < 2) return host;
    const secondLevelGeneric = ["co", "com", "org", "net", "ac", "gov", "edu"];
    if (parts.length >= 3 && secondLevelGeneric.includes(parts[parts.length - 2]!) && parts[parts.length - 1]!.length === 2) {
      return parts.slice(-3).join(".");
    }
    return parts.slice(-2).join(".");
  } catch {
    return null;
  }
}

export function isDirectoryHost(hostOrUrl: string | null | undefined): boolean {
  const domain = registrableDomain(hostOrUrl);
  return domain ? DIRECTORY_HOSTS.has(domain) : false;
}

/**
 * Public mailbox providers. An address here says nothing about the
 * recipient's employer, so it must never be used as a company anchor.
 */
const PUBLIC_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "yahoo.co.uk", "ymail.com",
  "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com", "outlook.in",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me",
  "gmx.com", "gmx.net", "mail.com", "zoho.com", "zohomail.com", "yandex.com", "yandex.ru",
  "fastmail.com", "hey.com", "tutanota.com", "rediffmail.com", "hushmail.com", "mail.ru",
  "qq.com", "163.com", "126.com", "naver.com"
]);

/**
 * The company domain implied by a recipient address, or null for public
 * mailbox providers. This is the strongest available identity signal: the
 * same brand can exist on several TLDs (taurgo.in vs taurgo.com) and they are
 * different companies, so callers must anchor on the exact registrable
 * domain rather than on a name match.
 */
export function companyDomainFromEmail(email: string | null | undefined): string | null {
  const at = email?.lastIndexOf("@") ?? -1;
  if (at < 0) return null;
  const domain = email!.slice(at + 1).trim().toLowerCase();
  if (!domain) return null;
  const registrable = registrableDomain(domain);
  if (!registrable || PUBLIC_EMAIL_DOMAINS.has(registrable)) return null;
  return registrable;
}

/** The name part of a registrable domain: "taurgo.co.uk" → "taurgo". */
export function domainCore(domainOrUrl: string | null | undefined): string | null {
  const registrable = registrableDomain(domainOrUrl);
  if (!registrable) return null;
  const parts = registrable.split(".");
  const genericSecond = ["co", "com", "org", "net", "ac", "gov", "edu"];
  const coreParts = parts.length >= 3 && genericSecond.includes(parts[parts.length - 2]!) && parts[parts.length - 1]!.length === 2
    ? parts.slice(0, -2)
    : parts.slice(0, -1);
  return coreParts.join("") || null;
}

/**
 * Pick the authoritative company domain from all identity signals in one
 * place, so Quick Send, the draft pipeline and the writer agree.
 *
 * Priority:
 *  1. the recipient's email domain when it names the company (the person you
 *     are emailing cannot work at a same-name company on another TLD),
 *  2. a domain named in the post text that names the company,
 *  3. the company website extracted from the post,
 *  4. nothing (an agency/recruiter address must not become the company).
 */
export function chooseCompanyAnchorDomain(input: {
  companyName?: string | null;
  email?: string | null;
  text?: string | null;
  explicitWebsite?: string | null;
}): string | null {
  const name = input.companyName?.trim() ?? "";
  const nameKey = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const emailDomain = companyDomainFromEmail(input.email);
  const explicitDomain = registrableDomain(input.explicitWebsite ?? null);
  const matchesName = (domain: string) =>
    Boolean(nameKey) && (domainCore(domain) === nameKey || domainNameMatchesCompany(domain, name));

  if (emailDomain && (matchesName(emailDomain) || !nameKey)) return emailDomain;
  if (nameKey) {
    const textMatch = domainsMentionedInText(input.text ?? "").find((domain) => matchesName(domain));
    if (textMatch) return textMatch;
  }
  if (explicitDomain && !isDirectoryHost(explicitDomain)) return explicitDomain;
  return null;
}

/** Human-readable company name derived from a domain, used only as a last resort. */
export function companyNameFromDomain(domain: string): string {
  const core = domainCore(domain);
  if (!core) return "";
  return core
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

const TEXT_DOMAIN_PATTERN = /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})\b/gi;
const TEXT_EMAIL_PATTERN = /[a-z0-9._%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})/gi;

/**
 * Domains explicitly present in the user's text (URLs, email addresses or
 * bare hostnames). Used to pin a company to the exact domain the user gave
 * instead of letting a same-name company on another TLD win a search.
 */
export function domainsMentionedInText(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(TEXT_EMAIL_PATTERN)) {
    const registrable = registrableDomain(match[1] ?? "");
    if (registrable && !PUBLIC_EMAIL_DOMAINS.has(registrable) && !DIRECTORY_HOSTS.has(registrable)) {
      found.add(registrable);
    }
  }
  for (const match of text.matchAll(TEXT_DOMAIN_PATTERN)) {
    const registrable = registrableDomain(match[1] ?? "");
    if (registrable && !PUBLIC_EMAIL_DOMAINS.has(registrable) && !DIRECTORY_HOSTS.has(registrable)) {
      found.add(registrable);
    }
  }
  return [...found];
}

/**
 * Deterministic save: if the text mentions a sibling of the company's own
 * domain (same name, different TLD — e.g. taurgo.com when the recipient is on
 * taurgo.in), the sibling is almost always a same-name company and never this
 * one. Rewrite it to the anchor rather than letting it reach the recipient.
 */
export function replaceSiblingDomains(text: string, anchorDomain: string | null | undefined): string {
  const anchor = registrableDomain(anchorDomain ?? null);
  if (!text || !anchor) return text;
  const anchorCore = domainCore(anchor);
  if (!anchorCore) return text;
  return text.replace(TEXT_DOMAIN_PATTERN, (match) => {
    const domain = match.toLowerCase();
    if (domain === anchor || domain.endsWith(`.${anchor}`)) return match;
    const registrable = registrableDomain(domain);
    if (!registrable || domainCore(registrable) !== anchorCore) return match;
    const prefix = domain.slice(0, domain.length - registrable.length).replace(/\.$/, "");
    return prefix ? `${prefix}.${anchor}` : anchor;
  });
}

function parseCandidate(candidate: string): URL | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const url = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`https://${trimmed}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (!url.hostname.includes(".")) return null;
    return url;
  } catch {
    return null;
  }
}

/** Hostnames that must never be fetched, regardless of what DNS says. */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "instance-data",
  "metadata.google.internal"
]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

function isPrivateIpv4(address: string): boolean {
  const octets = address.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = octets as [number, number, number, number];
  return a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224;
}

function isPrivateIpv6(address: string): boolean {
  const value = address.toLowerCase().split("%")[0] ?? "";
  if (!value) return true;
  if (value === "::" || value === "::1") return true;
  // IPv4-mapped (::ffff:203.0.113.5) and IPv4-compatible (::203.0.113.5).
  const mapped = value.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]!);
  if (/^f[cd]/.test(value)) return true; // fc00::/7 unique-local
  if (/^fe[89ab]/.test(value)) return true; // fe80::/10 link-local
  if (value.startsWith("ff")) return true; // multicast
  if (value.startsWith("2001:db8")) return true; // documentation
  if (value.startsWith("64:ff9b:")) return true; // NAT64 can reach private IPv4
  return false;
}

/**
 * True only when a hostname resolves exclusively to public addresses.
 *
 * This is the SSRF boundary for AI/search-supplied websites: on a cloud VM,
 * an unguarded fetch could reach the instance metadata service
 * (169.254.169.254), Redis/Postgres on loopback, or private VPC services.
 */
export async function isPublicHttpHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/\.$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host.includes("..")) return false;
  if (BLOCKED_HOSTNAMES.has(host)) return false;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;

  const literal = isIP(host);
  if (literal === 4) return !isPrivateIpv4(host);
  if (literal === 6) return !isPrivateIpv6(host);

  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (records.length === 0) return false;
    return records.every((record) =>
      record.family === 4 ? !isPrivateIpv4(record.address) : !isPrivateIpv6(record.address)
    );
  } catch {
    return false;
  }
}

class BlockedUrlError extends Error {}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch with redirects followed manually so every hop is re-validated.
 * Node's `redirect: "follow"` would make the private-host check useless
 * because a public URL could redirect straight to 169.254.169.254.
 */
async function fetchPublicHtml(start: URL): Promise<{ response: Response; finalUrl: URL }> {
  let current = start;
  for (let hop = 0; hop <= 3; hop += 1) {
    if (!(await isPublicHttpHost(current.hostname))) throw new BlockedUrlError("Private host");
    const response = await fetch(current, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: {
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        accept: "text/html,application/xhtml+xml"
      }
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: current };
    }
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location) return { response, finalUrl: current };
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new BlockedUrlError("Invalid redirect");
    }
    if (next.protocol !== "http:" && next.protocol !== "https:") {
      throw new BlockedUrlError("Unsupported redirect protocol");
    }
    current = next;
  }
  throw new BlockedUrlError("Too many redirects");
}


const websiteCache = new Map<string, Promise<string | null>>();

export function domainNameMatchesCompany(registrable: string, companyName?: string | null): boolean {
  if (!companyName?.trim()) return false;
  const companyCompact = companyName.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (companyCompact.length < 4) return false;
  const parts = registrable.split(".");
  const genericSecond = ["co", "com", "org", "net", "ac", "gov", "edu"];
  const coreParts = parts.length >= 3 && genericSecond.includes(parts[parts.length - 2]!) && parts[parts.length - 1]!.length === 2
    ? parts.slice(0, -2)
    : parts.slice(0, -1);
  const core = coreParts.join("");
  return core === companyCompact || (core.length >= 5 && companyCompact.length >= 5 && (core.includes(companyCompact) || companyCompact.includes(core)));
}

function decodeBasicHtmlEntities(value: string) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const numeric = Number(code);
      return Number.isFinite(numeric) && numeric > 0 && numeric < 0x110000
        ? String.fromCodePoint(numeric)
        : " ";
    });
}

function stripHtmlToText(html: string) {
  return decodeBasicHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function metaContent(html: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patternA = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i");
  const patternB = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i");
  return decodeBasicHtmlEntities((html.match(patternA)?.[1] ?? html.match(patternB)?.[1] ?? "").trim());
}

export type PublicPageSnapshot = {
  url: string;
  title: string;
  description: string;
  text: string;
  /** Same-domain navigational links found on the page (never cross-domain). */
  links: string[];
};

const SKIP_LINK_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|mjs|cjs|json|xml|pdf|zip|rar|mp4|webm|mp3|wav|woff2?|ttf|eot|map)(?:$|[?#])/i;

function extractInternalLinks(html: string, baseUrl: URL, registrable: string): string[] {
  const links = new Set<string>();
  const seen = new Set<string>();
  const baseHref = baseUrl.href.replace(/\/$/, "");
  const anchorPattern = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(html)) !== null && links.size < 80) {
    const raw = decodeBasicHtmlEntities((match[1] ?? match[2] ?? match[3] ?? "").trim());
    if (!raw || raw.startsWith("#") || /^(?:mailto|tel|javascript|data):/i.test(raw)) continue;
    let url: URL;
    try {
      url = new URL(raw, baseUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (url.username || url.password) continue;
    if (registrableDomain(url.hostname) !== registrable) continue;
    if (SKIP_LINK_EXTENSION.test(url.pathname)) continue;
    const href = url.href.replace(/\/$/, "");
    if (!href || href === baseHref || seen.has(href)) continue;
    seen.add(href);
    links.add(url.href);
  }
  return [...links];
}

/**
 * Fetch a public, SSRF-safe snapshot of a company page for discovery.
 * Only the title, meta description and a plain-text excerpt are kept;
 * full HTML never leaves this function.
 */
export async function fetchPublicPageSnapshot(
  candidate: string,
  options: { maxChars?: number; exactUrl?: boolean } = {}
): Promise<PublicPageSnapshot | null> {
  const url = parseCandidate(candidate);
  if (!url) return null;
  const registrable = registrableDomain(url.hostname);
  if (!registrable || DIRECTORY_HOSTS.has(registrable)) return null;
  const textLimit = Math.min(Math.max(options.maxChars ?? 2_400, 400), 12_000);
  try {
    const { response, finalUrl } = await fetchPublicHtml(url);
    if (!response.ok) return null;
    const finalRegistrable = registrableDomain(finalUrl.hostname);
    if (finalRegistrable && finalRegistrable !== registrable) return null;
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType && !contentType.includes("text/html") && !contentType.includes("text/plain")) return null;
    const html = (await response.text()).slice(0, 300_000);
    const outputUrl = options.exactUrl ? finalUrl.href : finalUrl.origin;
    if (contentType.includes("text/plain")) {
      const text = decodeBasicHtmlEntities(html).replace(/\s+/g, " ").trim();
      return { url: outputUrl, title: "", description: "", text: text.slice(0, textLimit), links: [] };
    }
    const title = decodeBasicHtmlEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim()).slice(0, 220);
    const description = (metaContent(html, "og:description") || metaContent(html, "description")).slice(0, 600);
    const text = stripHtmlToText(html).slice(0, textLimit);
    if (!title && !description && !text) return null;
    return {
      url: outputUrl,
      title,
      description,
      text,
      links: extractInternalLinks(html, finalUrl, registrable)
    };
  } catch {
    return null;
  }
}

export function verifyCompanyWebsite(
  candidate: string | null | undefined,
  evidenceUrls: string[] = [],
  companyName?: string | null
): Promise<string | null> {
  if (!candidate?.trim()) return Promise.resolve(null);
  const url = parseCandidate(candidate);
  if (!url) return Promise.resolve(null);
  const registrable = registrableDomain(url.hostname);
  if (!registrable || DIRECTORY_HOSTS.has(registrable)) return Promise.resolve(null);

  const cacheKey = companyName ? `${registrable}|${companyName.toLowerCase()}` : registrable;
  const cached = websiteCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async (): Promise<string | null> => {
    const evidenceDomains = new Set(
      evidenceUrls.map((e) => registrableDomain(e)).filter((d): d is string => Boolean(d))
    );
    const corroborated = evidenceDomains.has(registrable);
    const nameMatches = domainNameMatchesCompany(registrable, companyName);

    if (!(await isPublicHttpHost(url.hostname))) return null;

    try {
      const { response, finalUrl } = await fetchPublicHtml(url);
      const finalRegistrable = registrableDomain(finalUrl.hostname);
      if (finalRegistrable && finalRegistrable !== registrable) return null;
      if (response.status >= 200 && response.status < 400) {
        return finalUrl.origin;
      }
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        // Bot-blocked (e.g. Cloudflare): the domain demonstrably serves
        // a real site. Trust it when search evidence corroborates the
        // domain or the domain name itself matches the company.
        return corroborated || nameMatches ? url.origin : null;
      }
      // 404/5xx on the root: parked/broken/wrong unless evidence proves it.
      return corroborated && response.status < 500 ? url.origin : null;
    } catch (error) {
      // A redirect/host that crossed into a private address is never a
      // legitimate company website, even if search evidence mentions it.
      if (error instanceof BlockedUrlError) return null;
      // TLS/timeout/connection failure despite resolving DNS: accept
      // only with independent corroboration (evidence or name match).
      return corroborated || nameMatches ? url.origin : null;
    }
  })();

  websiteCache.set(cacheKey, promise);
  return promise;
}

/**
 * Verify a batch of company websites with limited concurrency.
 * Returns a map from input index to verified homepage URL (or null).
 */
export async function verifyCompanyWebsites(
  candidates: Array<{ website?: string | null; name?: string | null }>,
  evidenceUrls: string[] = [],
  concurrency = 5
): Promise<Array<string | null>> {
  const results: Array<string | null> = new Array(candidates.length).fill(null);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
    while (next < candidates.length) {
      const index = next++;
      const c = candidates[index]!;
      results[index] = await verifyCompanyWebsite(c.website, evidenceUrls, c.name).catch(() => null);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Synchronous sanity for enrichment social URLs: right host or null. */
export function sanitizeSocialUrl(value: string | null | undefined, allowedHosts: string[]): string | null {
  if (!value?.trim()) return null;
  const url = parseCandidate(value);
  if (!url) return null;
  const registrable = registrableDomain(url.hostname);
  return registrable && allowedHosts.includes(registrable) ? url.href : null;
}
