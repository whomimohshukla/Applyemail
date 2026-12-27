import { env } from "../../../config/env.js";
import { normalizeCompanyName } from "../../../services/company-identity.service.js";
import { decodeHtmlEntities, sanitizePublicUrl } from "../../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ScoutCandidate } from "../../types.js";
import { addDays, asString, fetchText, parseDate } from "../http.js";

/**
 * SEC EDGAR Form D Source Scout Adapter
 * -------------------------------------
 * Reads the official "latest current filings" Atom feed for Form D notices.
 * A Form D is a public SEC filing about an exempt securities offering. We do
 * NOT claim a funding amount or round name — the signal is simply "Filed
 * Form D with SEC" with a link to the official filing index.
 *
 * Many Form D filers are investment funds/SPVs, not operating companies, so
 * the adapter filters those obvious names before creating a company card.
 */

const SEC_FEED_URL =
  "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=D&company=&dateb=&owner=include&count=40&output=atom";

const FUND_NAME_PATTERN = /\b(fund|spv|l\.?p\.?|partners|capital|invest(?:ments?|ors?)|holdings|trust|ventures|advisors?|series|co-invest(?:ment)?|feeder|reit|opportunit(?:y|ies)|realty|properties|credit|equity|asset|management)\b/i;

type AtomEntry = {
  title: string;
  link: string;
  updated: string;
  id?: string;
};

function tagText(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match?.[1] ? decodeHtmlEntities(match[1].replace(/<!\[CDATA\[|\]\]>/g, "")).trim() : "";
}

function parseAtomEntries(xml: string): AtomEntry[] {
  const entries: AtomEntry[] = [];
  for (const match of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const block = match[1] ?? "";
    const title = tagText(block, "title");
    const updated = tagText(block, "updated");
    const link = block.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1];
    const id = tagText(block, "id");
    if (title && updated && link) {
      entries.push({ title, link: decodeHtmlEntities(link), updated, id });
    }
  }
  return entries;
}

function cleanFilerName(title: string): string | null {
  // Example: "D - Tribexa Inc. (0001932687) (Filer)"
  if (!/^D(?:\s*-\s*|\s+)/.test(title) || /^D\/A/.test(title)) return null;
  const name = title
    .replace(/^D\s*(?:-\s*)?/, "")
    .replace(/\s*\(\d{4,}\)\s*\(Filer\)\s*$/i, "")
    .replace(/\s*\(Filer\)\s*$/i, "")
    .replace(/\s*\(\d{4,}\)\s*$/, "")
    .trim();
  if (!name || name.length < 2 || name.length > 120) return null;
  if (FUND_NAME_PATTERN.test(name)) return null;
  return name;
}

export async function scoutSecEdgar(limit = env.FEED_SEC_LIMIT): Promise<ScoutCandidate[]> {
  if (limit <= 0) return [];
  const xml = await fetchText(SEC_FEED_URL, {
    timeoutMs: 22_000,
    userAgent: env.FEED_SEC_USER_AGENT || env.FEED_USER_AGENT,
    headers: { accept: "application/atom+xml,application/xml;q=0.9,*/*;q=0.8" },
    maxBytes: 1_000_000
  });
  const entries = parseAtomEntries(xml);
  const candidates: ScoutCandidate[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (candidates.length >= limit) break;
    const name = cleanFilerName(entry.title);
    const link = sanitizePublicUrl(entry.link);
    const observedAt = parseDate(entry.updated);
    const key = normalizeCompanyName(name ?? "");
    if (!name || !key || !link || seen.has(key)) continue;
    const expiresAt = addDays(observedAt, 180);
    if (expiresAt.getTime() <= Date.now()) continue;
    seen.add(key);
    const filingKey = entry.id || link;

    candidates.push({
      company: {
        name,
        website: null,
        logoUrl: null,
        description: null,
        industry: null,
        location: null,
        teamSize: null,
        remoteFriendly: false
      },
      signals: [{
        type: "SEED_FUNDING",
        title: "Filed Form D with the SEC",
        summary: "Public SEC Form D notice of an exempt securities offering. See the filing for details.",
        sourceUrl: link,
        sourceName: "SEC EDGAR",
        observedAt,
        expiresAt,
        confidence: 72,
        dedupeKey: `SEED_FUNDING:sec:${key}:${asString(filingKey, 120) ?? link}`
      }],
      sources: [{
        kind: "SEC_EDGAR",
        name: "SEC EDGAR · Form D",
        url: link,
        key: `sec:${asString(filingKey, 160) ?? link}`
      }],
      origin: "sec",
      baseConfidence: 70
    });
  }
  return candidates;
}

export const __test = { parseAtomEntries, cleanFilerName };
