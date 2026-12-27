import { env } from "../../../config/env.js";
import { normalizeCompanyName } from "../../../services/company-identity.service.js";
import { sanitizePublicUrl } from "../../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ScoutCandidate, ScoutSignal } from "../../types.js";
import { addDays, asNumber, asString, asStringArray, fetchJson, parseDate } from "../http.js";

/**
 * Remotive Source Scout Adapter
 * -----------------------------
 * Remotive publishes a free public remote-jobs API. Listings are grouped by
 * company so a company hiring for several remote roles becomes one feed card
 * with a truthful "N open remote roles" signal linking to the job listing.
 */

type RemotiveJob = {
  id?: unknown;
  url?: unknown;
  title?: unknown;
  company_name?: unknown;
  company_logo_url?: unknown;
  company_logo?: unknown;
  category?: unknown;
  tags?: unknown;
  publication_date?: unknown;
  candidate_required_location?: unknown;
};

type Group = {
  key: string;
  name: string;
  jobs: RemotiveJob[];
};

export async function scoutRemotive(limit = env.FEED_REMOTIVE_LIMIT): Promise<ScoutCandidate[]> {
  if (limit <= 0) return [];
  const safeLimit = Math.max(1, Math.min(limit, 100));
  const payload = await fetchJson<{ jobs?: unknown }>(
    `https://remotive.com/api/remote-jobs?limit=${safeLimit}`,
    { timeoutMs: 18_000 }
  );
  const jobs = Array.isArray(payload.jobs) ? payload.jobs as RemotiveJob[] : [];
  const groups = new Map<string, Group>();

  for (const job of jobs) {
    const name = asString(job.company_name, 160);
    const key = name ? normalizeCompanyName(name) : "";
    if (!name || !key) continue;
    const existing = groups.get(key);
    if (existing) existing.jobs.push(job);
    else groups.set(key, { key, name, jobs: [job] });
  }

  const candidates: ScoutCandidate[] = [];
  for (const group of groups.values()) {
    const validJobs = group.jobs
      .map((job) => ({
        title: asString(job.title, 140),
        url: sanitizePublicUrl(asString(job.url, 600)),
        publishedAt: parseDate(job.publication_date, new Date(0)),
        location: asString(job.candidate_required_location, 120),
        category: asString(job.category, 80),
        logo: sanitizePublicUrl(asString(job.company_logo_url ?? job.company_logo, 500)),
        tags: asStringArray(job.tags, 8)
      }))
      .filter((job) => job.title && job.url)
      .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
    if (validJobs.length === 0) continue;

    const latest = validJobs[0]!;
    const observedAt = latest.publishedAt.getTime() > 0 ? latest.publishedAt : new Date();
    const expiresAt = addDays(observedAt, 30);
    if (expiresAt.getTime() <= Date.now()) continue; // stale listing batch

    const title = validJobs.length === 1
      ? `Hiring: ${latest.title}`
      : `Hiring: ${validJobs.length} open remote roles`;
    const titles = validJobs.slice(0, 3).map((job) => job.title);
    const summary = validJobs.length > 1
      ? `${titles.join(" · ")}${validJobs.length > titles.length ? ` · +${validJobs.length - titles.length} more` : ""}`
      : null;
    const location = latest.location || validJobs.find((job) => job.location)?.location || "Remote";

    const signals: ScoutSignal[] = [{
      type: "HIRING",
      title,
      summary,
      sourceUrl: latest.url!,
      sourceName: "Remotive",
      observedAt,
      expiresAt,
      confidence: 84,
      dedupeKey: `HIRING:remotive:${group.key}`
    }];

    candidates.push({
      company: {
        name: group.name,
        website: null,
        logoUrl: latest.logo,
        description: null,
        industry: latest.category || latest.tags[0] || null,
        location,
        teamSize: null,
        remoteFriendly: true
      },
      signals,
      sources: [{
        kind: "JOBS_FEED",
        name: "Remotive",
        url: "https://remotive.com/remote-jobs",
        key: `remotive:${group.key}`
      }],
      origin: "remotive",
      baseConfidence: 80
    });
  }
  return candidates;
}
