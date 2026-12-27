import { normalizeCompanyName } from "../../../services/company-identity.service.js";
import { isDirectoryHost, registrableDomain } from "../../../services/website-verify.service.js";
import { sanitizePublicText, sanitizePublicUrl, stripHtml } from "../../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ScoutCandidate, ScoutSignal } from "../../types.js";
import { addDays, asString, fetchText, parseDate } from "../http.js";

/**
 * Careers Page / JobPosting JSON-LD Source Scout Adapter
 * ------------------------------------------------------
 * Implements schema.org JobPosting parsing for configured career page URLs
 * (FEED_CAREERS_URLS). It is deterministic and needs no AI model: pages that
 * publish structured JobPosting data yield exact roles, locations and dates.
 */

type JsonLdNode = Record<string, unknown>;

function collectJobPostings(value: unknown, out: JsonLdNode[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectJobPostings(item, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as JsonLdNode;
  const type = node["@type"];
  const types = Array.isArray(type) ? type.map(String) : [String(type ?? "")];
  if (types.some((item) => item.toLowerCase() === "jobposting")) out.push(node);
  if (Array.isArray(node["@graph"])) collectJobPostings(node["@graph"], out);
}

function extractJsonLdBlocks(html: string): unknown[] {
  const values: unknown[] = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      values.push(JSON.parse(raw));
    } catch {
      // Some sites wrap JSON-LD in HTML comments/CDATA; try a light cleanup.
      try {
        values.push(JSON.parse(raw.replace(/^<!--|-->$/g, "").replace(/<!\[CDATA\[|\]\]>/g, "").trim()));
      } catch {
        // Ignore malformed blocks; another block on the page may be valid.
      }
    }
  }
  return values;
}

function textOf(value: unknown, max = 160): string | null {
  if (typeof value === "string") return asString(value, max);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = textOf(item, max);
      if (found) return found;
    }
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return textOf(record.name, max) ?? textOf(record["@value"], max);
  }
  return null;
}

function locationOf(job: JsonLdNode): { location: string | null; remote: boolean } {
  const locationType = textOf(job.jobLocationType, 40);
  if (locationType && /telecommute|remote/i.test(locationType)) {
    return { location: "Remote", remote: true };
  }
  const raw = job.jobLocation;
  const locations = Array.isArray(raw) ? raw : [raw];
  for (const item of locations) {
    if (!item || typeof item !== "object") continue;
    const address = (item as JsonLdNode).address;
    if (typeof address === "string") return { location: address.slice(0, 120), remote: /remote/i.test(address) };
    if (address && typeof address === "object") {
      const record = address as JsonLdNode;
      const parts = [record.addressLocality, record.addressRegion, record.addressCountry]
        .map((part) => textOf(part, 80))
        .filter((part): part is string => Boolean(part));
      if (parts.length > 0) return { location: parts.join(", ").slice(0, 120), remote: /remote/i.test(parts.join(" ")) };
    }
  }
  return { location: null, remote: false };
}

export type ParsedJobPosting = {
  companyName: string;
  companyWebsite: string | null;
  logoUrl: string | null;
  title: string;
  url: string;
  location: string | null;
  remote: boolean;
  datePosted: Date;
  validThrough: Date | null;
  summary: string | null;
};

export function parseJobPostingJsonLd(html: string, pageUrl: string): ParsedJobPosting[] {
  const page = sanitizePublicUrl(pageUrl);
  if (!page) return [];
  const pageHost = new URL(page).hostname.replace(/^www\./, "");
  const pageDomain = registrableDomain(pageHost);
  const pageIsCompanySite = Boolean(pageDomain && !isDirectoryHost(pageDomain));

  const nodes: JsonLdNode[] = [];
  for (const block of extractJsonLdBlocks(html)) collectJobPostings(block, nodes);

  const postings: ParsedJobPosting[] = [];
  for (const job of nodes) {
    const title = sanitizePublicText(textOf(job.title, 140), { maxLength: 140, stripLinks: false });
    const org = job.hiringOrganization;
    const orgRecord = org && typeof org === "object" ? org as JsonLdNode : null;
    const companyName = sanitizePublicText(textOf(org, 160), { maxLength: 160, stripLinks: false });
    if (!title || !companyName) continue;

    const directUrl = sanitizePublicUrl(textOf(job.url, 600)) ?? page;
    const sameAs = sanitizePublicUrl(textOf(orgRecord?.sameAs, 500), { rejectDirectory: true });
    const companyWebsite = sameAs ?? (pageIsCompanySite ? sanitizePublicUrl(`https://${pageDomain}`, { rejectDirectory: true }) : null);
    const logoUrl = sanitizePublicUrl(textOf(orgRecord?.logo, 500));
    const { location, remote } = locationOf(job);
    const datePosted = parseDate(job.datePosted, new Date());
    const validThrough = job.validThrough ? parseDate(job.validThrough, datePosted) : null;
    const description = textOf(job.description, 1200);

    postings.push({
      companyName,
      companyWebsite,
      logoUrl,
      title,
      url: directUrl,
      location,
      remote,
      datePosted,
      validThrough,
      summary: description ? sanitizePublicText(stripHtml(description), { maxLength: 240 }) : null
    });
  }
  return postings;
}

export async function scoutCareersPages(urls: string[]): Promise<ScoutCandidate[]> {
  const uniqueUrls = [...new Set(urls.map((url) => sanitizePublicUrl(url)).filter((url): url is string => Boolean(url)))].slice(0, 15);
  const candidates: ScoutCandidate[] = [];

  for (const pageUrl of uniqueUrls) {
    let html: string;
    try {
      html = await fetchText(pageUrl, { timeoutMs: 15_000, headers: { accept: "text/html,application/xhtml+xml" }, maxBytes: 2_000_000 });
    } catch {
      continue; // One unavailable career page must not stop other sources.
    }
    const postings = parseJobPostingJsonLd(html, pageUrl)
      .filter((posting) => (posting.validThrough ? posting.validThrough.getTime() > Date.now() : true))
      .sort((a, b) => b.datePosted.getTime() - a.datePosted.getTime());
    if (postings.length === 0) continue;

    const groups = new Map<string, ParsedJobPosting[]>();
    for (const posting of postings) {
      const key = normalizeCompanyName(posting.companyName);
      if (!key) continue;
      groups.set(key, [...(groups.get(key) ?? []), posting]);
    }

    for (const [key, jobs] of groups) {
      const latest = jobs[0]!;
      const observedAt = latest.datePosted.getTime() > 0 ? latest.datePosted : new Date();
      const earliestExpiry = jobs
        .map((job) => job.validThrough?.getTime() ?? addDays(observedAt, 30).getTime())
        .filter((time) => time > Date.now());
      const expiresAt = new Date(earliestExpiry.length > 0 ? Math.min(...earliestExpiry) : addDays(observedAt, 30).getTime());
      if (expiresAt.getTime() <= Date.now()) continue;
      const titles = jobs.slice(0, 3).map((job) => job.title);
      const signal: ScoutSignal = {
        type: "HIRING",
        title: jobs.length === 1 ? `Hiring: ${latest.title}` : `Hiring: ${jobs.length} open roles`,
        summary: jobs.length > 1
          ? `${titles.join(" · ")}${jobs.length > titles.length ? ` · +${jobs.length - titles.length} more` : ""}`
          : null,
        sourceUrl: latest.url,
        sourceName: `Careers page · ${new URL(pageUrl).hostname.replace(/^www\./, "")}`,
        observedAt,
        expiresAt,
        confidence: 90,
        dedupeKey: `HIRING:careers:${new URL(pageUrl).hostname.replace(/^www\./, "")}:${key}`
      };
      const anyRemote = jobs.some((job) => job.remote);
      candidates.push({
        company: {
          name: latest.companyName,
          website: latest.companyWebsite,
          logoUrl: latest.logoUrl,
          description: null,
          industry: null,
          location: latest.location,
          teamSize: null,
          remoteFriendly: anyRemote
        },
        signals: [signal],
        sources: [{
          kind: "CAREERS_PAGE",
          name: `Careers page · ${new URL(pageUrl).hostname.replace(/^www\./, "")}`,
          url: pageUrl,
          key: `careers:${pageUrl}`
        }],
        origin: "careers",
        baseConfidence: 90
      });
    }
  }
  return candidates;
}
