import { Prisma, type PublicCompany } from "@prisma/client";
import { prisma } from "../../config/database.js";
import { bumpCacheVersion } from "../../services/cache.service.js";
import { extractCandidate } from "../extractor/extractor.agent.js";
import { sanitizePublicUrl, slugifyPublicCompany } from "../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ExtractedCandidate, PublishOutcome, ScoutCandidate } from "../types.js";
import { verifyCandidate } from "../verifier/verifier.agent.js";

/**
 * Publisher Agent
 * ---------------
 * Writes verified, sanitized candidates into the public feed tables and bumps
 * the Redis feed cache version so readers see fresh data. This is the only
 * module that writes PublicCompany* rows.
 *
 * Privacy boundary: it only maps the public `ExtractedCandidate` fields. User
 * ids, emails, resumes, prompts, fit reasons, scores, contacts and campaign
 * data are never in scope here.
 */

function isUniqueError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

async function findCompatibleExisting(candidate: ExtractedCandidate): Promise<PublicCompany | null> {
  if (candidate.domain) {
    const byDomain = await prisma.publicCompany.findUnique({ where: { domain: candidate.domain } });
    if (byDomain) return byDomain;
  }
  const nameMatches = await prisma.publicCompany.findMany({
    where: { normalizedName: candidate.normalizedName },
    orderBy: { createdAt: "asc" },
    take: 10
  });
  if (candidate.domain) {
    const sameDomain = nameMatches.find((match) => match.domain === candidate.domain);
    if (sameDomain) return sameDomain;
    // A previously domain-less catalog entry can adopt this verified domain.
    return nameMatches.find((match) => !match.domain) ?? null;
  }
  // A domain-less job-feed company joins the existing canonical company.
  return nameMatches.find((match) => Boolean(match.domain)) ?? nameMatches[0] ?? null;
}

async function uniqueSlug(base: string, taken?: Set<string>): Promise<string> {
  const safeBase = base || "company";
  let candidate = safeBase;
  let suffix = 2;
  if (taken) {
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
    while (taken.has(candidate)) {
      if (suffix > 100) {
        candidate = `${safeBase}-${Math.random().toString(36).slice(2, 8)}`;
        taken.add(candidate);
        return candidate;
      }
      candidate = `${safeBase}-${suffix}`;
      suffix += 1;
    }
    taken.add(candidate);
    return candidate;
  }
  while (await prisma.publicCompany.findUnique({ where: { slug: candidate }, select: { id: true } })) {
    candidate = `${safeBase}-${suffix}`;
    suffix += 1;
    if (suffix > 100) {
      candidate = `${safeBase}-${Math.random().toString(36).slice(2, 8)}`;
      break;
    }
  }
  return candidate;
}

function updateData(candidate: ExtractedCandidate, now: Date): Prisma.PublicCompanyUpdateInput {
  const data: Prisma.PublicCompanyUpdateInput = { lastVerifiedAt: now };
  if (candidate.domain) data.domain = candidate.domain;
  if (candidate.website) data.website = candidate.website;
  if (candidate.logoUrl) data.logoUrl = candidate.logoUrl;
  if (candidate.description) data.description = candidate.description;
  if (candidate.industry) data.industry = candidate.industry;
  if (candidate.location) data.location = candidate.location;
  if (candidate.teamSize) data.teamSize = candidate.teamSize;
  if (candidate.remoteFriendly) data.remoteFriendly = true;
  return data;
}

export async function publishCandidate(
  candidate: ExtractedCandidate,
  options: { slugSet?: Set<string> } = {}
): Promise<PublishOutcome> {
  const now = new Date();
  let existing = await findCompatibleExisting(candidate);
  let company: PublicCompany;
  let createdCompany = false;

  if (!existing) {
    const slug = await uniqueSlug(slugifyPublicCompany(candidate.name, candidate.domain), options.slugSet);
    try {
      company = await prisma.publicCompany.create({
        data: {
          slug,
          name: candidate.name,
          normalizedName: candidate.normalizedName,
          domain: candidate.domain,
          website: candidate.website,
          logoUrl: candidate.logoUrl,
          description: candidate.description,
          industry: candidate.industry,
          location: candidate.location,
          teamSize: candidate.teamSize,
          remoteFriendly: candidate.remoteFriendly,
          lastVerifiedAt: now,
          newestAt: now
        }
      });
      createdCompany = true;
    } catch (error) {
      if (!isUniqueError(error)) throw error;
      existing = await findCompatibleExisting(candidate);
      if (!existing) throw error;
      company = existing;
      createdCompany = false;
    }
  }

  if (!createdCompany) {
    if (!existing) throw new Error("Could not resolve public company for publishing.");
    company = await prisma.publicCompany.update({
      where: { id: existing.id },
      data: updateData(candidate, now)
    });
  } else {
    company = company!;
  }

  let createdSignals = 0;
  let updatedSignals = 0;
  if (candidate.signals.length > 0) {
    const existingSignals = await prisma.publicCompanySignal.findMany({
      where: {
        publicCompanyId: company.id,
        dedupeKey: { in: candidate.signals.map((signal) => signal.dedupeKey) }
      },
      select: { id: true, dedupeKey: true }
    });
    const existingSignalIds = new Map(existingSignals.map((signal) => [signal.dedupeKey, signal.id]));
    const newSignals: Prisma.PublicCompanySignalCreateManyInput[] = [];
    for (const signal of candidate.signals) {
      const signalData = {
        type: signal.type,
        title: signal.title,
        summary: signal.summary,
        sourceUrl: signal.sourceUrl,
        sourceName: signal.sourceName,
        observedAt: signal.observedAt,
        expiresAt: signal.expiresAt,
        confidence: signal.confidence,
        dedupeKey: signal.dedupeKey
      };
      const existingId = existingSignalIds.get(signal.dedupeKey);
      if (existingId) {
        await prisma.publicCompanySignal.update({
          where: { id: existingId },
          data: signalData
        });
        updatedSignals += 1;
      } else {
        newSignals.push({ publicCompanyId: company.id, ...signalData });
      }
    }
    if (newSignals.length > 0) {
      const inserted = await prisma.publicCompanySignal.createMany({
        data: newSignals,
        skipDuplicates: true
      });
      createdSignals += inserted.count;
    }
  }

  let upsertedSources = 0;
  let createdSources = 0;
  if (candidate.sources.length > 0) {
    const existingSources = await prisma.publicCompanySource.findMany({
      where: {
        publicCompanyId: company.id,
        sourceKey: { in: candidate.sources.map((source) => source.key) }
      },
      select: { id: true, sourceKey: true }
    });
    const existingSourceIds = new Map(existingSources.map((source) => [source.sourceKey, source.id]));
    const newSources: Prisma.PublicCompanySourceCreateManyInput[] = [];
    for (const source of candidate.sources) {
      upsertedSources += 1;
      const existingId = existingSourceIds.get(source.key);
      if (existingId) {
        await prisma.publicCompanySource.update({
          where: { id: existingId },
          data: {
            kind: source.kind,
            name: source.name,
            url: source.url,
            lastCheckedAt: now
          }
        });
      } else {
        newSources.push({
          publicCompanyId: company.id,
          kind: source.kind,
          name: source.name,
          url: source.url,
          sourceKey: source.key,
          lastCheckedAt: now
        });
      }
    }
    if (newSources.length > 0) {
      const inserted = await prisma.publicCompanySource.createMany({
        data: newSources,
        skipDuplicates: true
      });
      createdSources += inserted.count;
    }
  }

  const finalData: Prisma.PublicCompanyUpdateInput = {
    lastVerifiedAt: now
  };
  // Avoid a per-company count query: a new company's count is the sources we
  // just inserted, and an existing company only changes when a source is new.
  if (createdCompany) {
    finalData.sourceCount = createdSources;
  } else if (createdSources > 0) {
    finalData.sourceCount = { increment: createdSources };
  }
  if (candidate.signals.length > 0) finalData.lastSignalAt = now;
  if (createdSignals > 0) finalData.newestAt = now;
  await prisma.publicCompany.update({ where: { id: company.id }, data: finalData });

  return {
    companyId: company.id,
    slug: company.slug,
    createdCompany,
    createdSignals,
    updatedSignals,
    upsertedSources
  };
}

export type BackfillResult = {
  scanned: number;
  published: number;
  reviewed: number;
  failed: number;
};

export type BackfillGroup = {
  candidate: ExtractedCandidate;
  leadIds: string[];
};

export type ResearchedLeadInput = {
  id: string;
  name: string;
  website?: string | null;
  description?: string | null;
  industry?: string | null;
  location?: string | null;
  teamSize?: number | null;
  remoteFriendly?: boolean | null;
};

function mergeLeadCandidate(target: ExtractedCandidate, incoming: ExtractedCandidate): void {
  if (!target.website && incoming.website) target.website = incoming.website;
  if (!target.domain && incoming.domain) target.domain = incoming.domain;
  if (!target.logoUrl && incoming.logoUrl) target.logoUrl = incoming.logoUrl;
  if (!target.description && incoming.description) target.description = incoming.description;
  if (!target.industry && incoming.industry) target.industry = incoming.industry;
  if (!target.location && incoming.location) target.location = incoming.location;
  if (!target.teamSize && incoming.teamSize) target.teamSize = incoming.teamSize;
  if (incoming.remoteFriendly) target.remoteFriendly = true;
  if (incoming.baseConfidence > target.baseConfidence) target.baseConfidence = incoming.baseConfidence;

  const sourceKeys = new Set(target.sources.map((source) => source.key));
  for (const source of incoming.sources) {
    if (!sourceKeys.has(source.key)) {
      target.sources.push(source);
      sourceKeys.add(source.key);
    }
  }
  const signalKeys = new Set(target.signals.map((signal) => signal.dedupeKey));
  for (const signal of incoming.signals) {
    if (!signalKeys.has(signal.dedupeKey)) {
      target.signals.push(signal);
      signalKeys.add(signal.dedupeKey);
    }
  }
}

/**
 * Pure normalization/dedupe step for researched leads. Only the explicitly
 * listed public company fields are read; callers pass `select`-limited rows.
 */
export function groupResearchedLeads(
  leads: ResearchedLeadInput[],
  now = new Date()
): { groups: BackfillGroup[]; reviewed: number } {
  const groups: BackfillGroup[] = [];
  const byDomain = new Map<string, BackfillGroup>();
  const byName = new Map<string, BackfillGroup[]>();
  let reviewed = 0;

  for (const lead of leads) {
    const website = sanitizePublicUrl(lead.website, { rejectDirectory: true });
    const raw: ScoutCandidate = {
      company: {
        name: lead.name,
        website,
        logoUrl: null,
        description: lead.description ?? null,
        industry: lead.industry ?? null,
        location: lead.location ?? null,
        teamSize: lead.teamSize ?? null,
        remoteFriendly: lead.remoteFriendly ?? false
      },
      signals: [],
      sources: [],
      origin: "research",
      baseConfidence: 78
    };
    const extracted = extractCandidate(raw, now);
    if (!extracted) {
      reviewed += 1;
      continue;
    }
    const verified = verifyCandidate(extracted, now);
    if (verified.verdict !== "publish") {
      reviewed += 1;
      continue;
    }

    let group = extracted.domain ? byDomain.get(extracted.domain) : undefined;
    if (!group) {
      const sameName = byName.get(extracted.normalizedName) ?? [];
      group = sameName.find((candidateGroup) =>
        !extracted.domain || !candidateGroup.candidate.domain || candidateGroup.candidate.domain === extracted.domain
      );
    }
    if (!group) {
      group = { candidate: verified, leadIds: [lead.id] };
      groups.push(group);
      if (extracted.domain) byDomain.set(extracted.domain, group);
      const sameName = byName.get(extracted.normalizedName) ?? [];
      sameName.push(group);
      byName.set(extracted.normalizedName, sameName);
      continue;
    }
    mergeLeadCandidate(group.candidate, verified);
    group.leadIds.push(lead.id);
    if (extracted.domain) {
      byDomain.set(extracted.domain, group);
      byDomain.set(group.candidate.domain!, group);
    }
  }

  return { groups, reviewed };
}

/**
 * Backfills existing researched leads (public columns only) into the public
 * company catalog. Users who opted out are skipped, and only the user's own
 * lead is linked to the canonical public company.
 *
 * Cost-aware: duplicate researched companies in the same batch are merged and
 * published once, all matching private leads are linked with one updateMany,
 * and existing slugs are loaded once instead of queried per new company.
 */
export async function backfillResearchedCompanies(options: { limit?: number } = {}): Promise<BackfillResult> {
  const take = Math.max(1, Math.min(options.limit ?? 300, 1000));
  const leads = await prisma.companyLead.findMany({
    where: {
      publicCompanyId: null,
      user: { publicFeedOptOut: false }
    },
    orderBy: { updatedAt: "desc" },
    take,
    select: {
      id: true,
      name: true,
      website: true,
      description: true,
      industry: true,
      location: true,
      teamSize: true,
      remoteFriendly: true
    }
  });

  const result: BackfillResult = { scanned: leads.length, published: 0, reviewed: 0, failed: 0 };
  const { groups, reviewed } = groupResearchedLeads(leads);
  result.reviewed = reviewed;

  if (groups.length === 0) return result;

  let slugSet: Set<string> | undefined;
  try {
    const slugRows = await prisma.publicCompany.findMany({ select: { slug: true } });
    slugSet = new Set(slugRows.map((row) => row.slug));
  } catch {
    // Fall through to per-company slug lookup; publishing still works.
  }

  for (const group of groups) {
    try {
      const outcome = await publishCandidate(group.candidate, { slugSet });
      await prisma.companyLead.updateMany({
        where: { id: { in: group.leadIds } },
        data: { publicCompanyId: outcome.companyId }
      });
      result.published += group.leadIds.length;
    } catch (error) {
      result.failed += group.leadIds.length;
      console.error("[feed-agent] Research backfill failed for one company:", error instanceof Error ? error.message : error);
    }
  }

  if (result.published > 0) {
    await bumpCacheVersion("feed", "global");
  }
  return result;
}

export async function pruneExpiredSignals(olderThanDays = 30): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
  const deleted = await prisma.publicCompanySignal.deleteMany({
    where: { expiresAt: { lt: cutoff } }
  });
  return deleted.count;
}
