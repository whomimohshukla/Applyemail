import { env } from "../../../config/env.js";
import { sanitizePublicUrl } from "../../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ScoutCandidate, ScoutSignal } from "../../types.js";
import { asString, asStringArray, asNumber, fetchJson } from "../http.js";

/**
 * YC Source Scout Adapter
 * -----------------------
 * Reads the public Y Combinator company directory API at a low rate (the
 * pages shown on ycombinator.com/companies). Each row links back to its YC
 * company page and keeps the batch name in the public source label.
 *
 * "Keep adding" behaviour: the directory has hundreds of pages, so reading
 * only page 1 forever would freeze the feed. On every refresh we fetch a
 * small window of pages chosen from a rotating 30-minute time bucket. Each
 * run ingests a slice and wraps around once every directory page has been
 * seen. Bounds stay intentionally small (default 6 pages = 150 companies per
 * refresh) to remain respectful and free-tier friendly.
 *
 * Respectful-use notes:
 *  - default 6 directory pages (150 companies) per refresh
 *  - describes public company facts and links back to the YC page
 *  - never bulk-copies proprietary profiles or job databases
 */

type YcCompany = {
  id?: unknown;
  name?: unknown;
  slug?: unknown;
  website?: unknown;
  smallLogoUrl?: unknown;
  oneLiner?: unknown;
  longDescription?: unknown;
  teamSize?: unknown;
  url?: unknown;
  batch?: unknown;
  status?: unknown;
  tags?: unknown;
  industries?: unknown;
  regions?: unknown;
  locations?: unknown;
  badges?: unknown;
};

type YcPage = {
  companies?: unknown;
  page?: unknown;
  totalPages?: unknown;
};

const YC_API_URL = "https://api.ycombinator.com/v0.1/companies";
const YC_ROTATION_WINDOW_MS = 30 * 60 * 1000;

/**
 * Pick the directory pages for this refresh. The window advances by
 * `pageCount` every 30-minute bucket, so refreshes spread over time walk
 * through the whole directory and wrap around without storing extra state.
 */
export function computeYcPageWindow(
  totalPagesInput: number,
  pageCountInput: number,
  nowMs: number = Date.now()
): { startPage: number; pages: number[] } {
  const total = Math.max(1, Math.min(Math.floor(totalPagesInput) || 1, 1000));
  const count = Math.max(1, Math.min(Math.floor(pageCountInput) || 1, total));
  const bucket = Math.floor(nowMs / YC_ROTATION_WINDOW_MS);
  const startPage = ((bucket * count) % total) + 1;
  const pages = Array.from({ length: count }, (_, index) => ((startPage - 1 + index) % total) + 1);
  return { startPage, pages };
}

function pageUrl(page: number): string {
  return page === 1 ? YC_API_URL : `${YC_API_URL}?page=${page}`;
}

export async function scoutYc(
  pages = env.FEED_YC_PAGES,
  options: { nowMs?: number; startPage?: number } = {}
): Promise<ScoutCandidate[]> {
  const desiredPages = Math.max(1, Math.min(Math.floor(pages) || 1, 25));

  // Page 1 gives totalPages so the rotating window can wrap correctly.
  const firstPayload = await fetchJson<YcPage>(pageUrl(1), { timeoutMs: 18_000 });
  const totalPages = Math.max(1, Math.floor(asNumber(firstPayload.totalPages) ?? 1));
  const window = options.startPage
    ? {
        startPage: Math.max(1, Math.min(Math.floor(options.startPage), totalPages)),
        pages: Array.from(
          { length: Math.min(desiredPages, totalPages) },
          (_, index) => ((Math.max(1, Math.min(Math.floor(options.startPage!), totalPages)) - 1 + index) % totalPages) + 1
        )
      }
    : computeYcPageWindow(totalPages, desiredPages, options.nowMs);

  const payloads = new Map<number, YcPage>();
  if (window.pages.includes(1)) payloads.set(1, firstPayload);
  for (const page of window.pages) {
    if (page === 1) continue;
    try {
      payloads.set(page, await fetchJson<YcPage>(pageUrl(page), { timeoutMs: 18_000 }));
    } catch {
      // A single flaky directory page should not lose the rest of the window.
    }
  }

  const results: ScoutCandidate[] = [];
  const seenIds = new Set<string>();
  for (const page of window.pages) {
    const payload = payloads.get(page);
    const companies = Array.isArray(payload?.companies) ? payload.companies as YcCompany[] : [];
    if (companies.length === 0) continue;

    for (const raw of companies) {
      const name = asString(raw.name, 160);
      const status = asString(raw.status, 40);
      if (!name || (status && status.toLowerCase() !== "active")) continue;
      const id = String(raw.id ?? raw.slug ?? name);
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const ycUrl = sanitizePublicUrl(asString(raw.url, 500));
      const website = sanitizePublicUrl(asString(raw.website, 500), { rejectDirectory: true });
      const logoUrl = sanitizePublicUrl(asString(raw.smallLogoUrl, 500));
      const batch = asString(raw.batch, 40);
      const tags = asStringArray(raw.tags, 10);
      const industries = asStringArray(raw.industries, 6);
      const locations = asStringArray(raw.locations, 4);
      const regions = asStringArray(raw.regions, 4);
      const badges = asStringArray(raw.badges, 12);
      const description = asString(raw.oneLiner, 500) ?? asString(raw.longDescription, 500);
      const teamSize = asNumber(raw.teamSize);

      const signals: ScoutCandidate["signals"] = [];
      if (ycUrl && badges.some((badge) => badge.toLowerCase() === "ishiring")) {
        signals.push({
          type: "HIRING",
          title: "Actively hiring on Y Combinator",
          summary: batch ? `YC ${batch} company marked as hiring.` : "Marked as hiring on the Y Combinator directory.",
          sourceUrl: ycUrl,
          sourceName: "Y Combinator",
          observedAt: new Date(),
          confidence: 88,
          dedupeKey: `HIRING:yc:${id}`
        });
      }

      results.push({
        company: {
          name,
          website,
          logoUrl,
          description,
          industry: industries[0] ?? tags[0] ?? null,
          location: locations.slice(0, 2).join(", ") || regions[0] || null,
          teamSize: teamSize && teamSize > 0 ? Math.round(teamSize) : null,
          remoteFriendly: false
        },
        signals,
        sources: ycUrl ? [{
          kind: "YC",
          name: batch ? `Y Combinator · ${batch}` : "Y Combinator",
          url: ycUrl,
          key: `yc:${id}`
        }] : [],
        origin: "yc",
        baseConfidence: 92
      });
    }
  }
  return results;
}
