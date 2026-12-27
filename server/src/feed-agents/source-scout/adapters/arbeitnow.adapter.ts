import { env } from "../../../config/env.js";
import { normalizeCompanyName } from "../../../services/company-identity.service.js";
import { sanitizePublicUrl } from "../../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ScoutCandidate, ScoutSignal } from "../../types.js";
import { addDays, asString, asStringArray, fetchJson, parseDate } from "../http.js";

/**
 * Arbeitnow Source Scout Adapter
 * ------------------------------
 * Arbeitnow's public job-board API provides structured job listings with
 * company names, locations, remote flags and canonical listing URLs. We group
 * roles per company and keep only a bounded slice of the response.
 */

type ArbeitnowJob = {
  company_name?: unknown;
  title?: unknown;
  location?: unknown;
  remote?: unknown;
  url?: unknown;
  created_at?: unknown;
  tags?: unknown;
  job_types?: unknown;
};

export async function scoutArbeitnow(limit = env.FEED_ARBEITNOW_LIMIT): Promise<ScoutCandidate[]> {
  if (limit <= 0) return [];
  const safeLimit = Math.max(1, Math.min(limit, 100));
  const payload = await fetchJson<{ data?: unknown }>(
    "https://www.arbeitnow.com/api/job-board-api",
    { timeoutMs: 20_000 }
  );
  const rows = (Array.isArray(payload.data) ? payload.data as ArbeitnowJob[] : []).slice(0, safeLimit);
  const groups = new Map<string, { key: string; name: string; jobs: ArbeitnowJob[] }>();

  for (const row of rows) {
    const name = asString(row.company_name, 160);
    const key = name ? normalizeCompanyName(name) : "";
    if (!name || !key) continue;
    const existing = groups.get(key);
    if (existing) existing.jobs.push(row);
    else groups.set(key, { key, name, jobs: [row] });
  }

  const candidates: ScoutCandidate[] = [];
  for (const group of groups.values()) {
    const validJobs = group.jobs
      .map((job) => ({
        title: asString(job.title, 140),
        url: sanitizePublicUrl(asString(job.url, 600)),
        createdAt: parseDate(job.created_at, new Date(0)),
        location: asString(job.location, 120),
        remote: job.remote === true,
        tags: asStringArray(job.tags, 6),
        jobTypes: asStringArray(job.job_types, 4)
      }))
      .filter((job) => job.title && job.url)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    if (validJobs.length === 0) continue;

    const latest = validJobs[0]!;
    const observedAt = latest.createdAt.getTime() > 0 ? latest.createdAt : new Date();
    const expiresAt = addDays(observedAt, 30);
    if (expiresAt.getTime() <= Date.now()) continue;

    const anyRemote = validJobs.some((job) => job.remote);
    const location = latest.location || "Not specified";
    const titles = validJobs.slice(0, 3).map((job) => job.title);
    const title = validJobs.length === 1
      ? `Hiring: ${latest.title}`
      : `Hiring: ${validJobs.length} open roles`;
    const summary = validJobs.length > 1
      ? `${titles.length === 1 ? titles[0] : titles.join(" · ")}${validJobs.length > titles.length ? ` · +${validJobs.length - titles.length} more` : ""}`
      : null;
    const signals: ScoutSignal[] = [{
      type: "HIRING",
      title,
      summary,
      sourceUrl: latest.url!,
      sourceName: "Arbeitnow",
      observedAt,
      expiresAt,
      confidence: 80,
      dedupeKey: `HIRING:arbeitnow:${group.key}`
    }];

    candidates.push({
      company: {
        name: group.name,
        website: null,
        logoUrl: null,
        description: null,
        industry: latest.tags[0] || null,
        location,
        teamSize: null,
        remoteFriendly: anyRemote
      },
      signals,
      sources: [{
        kind: "JOBS_FEED",
        name: "Arbeitnow",
        url: "https://www.arbeitnow.com/",
        key: `arbeitnow:${group.key}`
      }],
      origin: "arbeitnow",
      baseConfidence: 76
    });
  }
  return candidates;
}
