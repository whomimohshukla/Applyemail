import type { RequestHandler } from "express";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { companyLeadStatusSchema } from "../services/research.schemas.js";
import { normalizeCompanyName } from "../services/company-identity.service.js";
import { bumpCacheVersion, cachedVersioned } from "../services/cache.service.js";

const leadIdSchema = z.string().trim().min(1).max(64);

export const getCompanyLeads: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    // The Companies page downloads the whole saved set (up to 500 rows with
    // evidence/enrichment JSON) and filters client-side, so this payload is
    // cached per user and version-bumped whenever leads change (new runs,
    // status edits, outreach). The select also drops server-only columns
    // (userId, normalizedKey) that the client never renders.
    const payload = await cachedVersioned("leads", userId, "list-v2", 300, async () => {
      const leads = await prisma.companyLead.findMany({
        where: { userId },
        orderBy: [{ updatedAt: "desc" }, { name: "asc" }],
        take: 500,
        select: {
          id: true,
          name: true,
          website: true,
          description: true,
          industry: true,
          location: true,
          teamSize: true,
          remoteFriendly: true,
          fitReason: true,
          score: true,
          evidence: true,
          enrichment: true,
          origin: true,
          status: true,
          timesFound: true,
          firstSeenAt: true,
          lastSeenAt: true,
          createdAt: true,
          updatedAt: true,
          publicCompanyId: true,
          publicCompany: { select: { id: true, slug: true } }
        }
      });
      // Older searches could save the same company name under a few different
      // domains. Show one card per normalised name so the list never feels
      // repetitive, preferring the AI-researched record over a feed bookmark.
      const preferredByName = new Map<string, (typeof leads)[number]>();
      for (const lead of leads) {
        const key = normalizeCompanyName(lead.name);
        if (!key) continue;
        const current = preferredByName.get(key);
        if (!current || (current.origin !== "RESEARCH" && lead.origin === "RESEARCH")) {
          preferredByName.set(key, lead);
        }
      }
      const uniqueLeads = leads.filter((lead) => {
        const key = normalizeCompanyName(lead.name);
        if (!key) return true;
        return preferredByName.get(key) === lead;
      });
      return { leads: uniqueLeads };
    });
    res.json(payload);
  } catch (error) {
    next(error);
  }
};

export const updateCompanyLeadStatus: RequestHandler = async (req, res, next) => {
  try {
    const leadId = leadIdSchema.safeParse(req.params.leadId);
    const input = companyLeadStatusSchema.safeParse(req.body?.status);
    if (!leadId.success || !input.success) {
      res.status(400).json({ error: "Choose a valid company and status." });
      return;
    }

    const updated = await prisma.companyLead.updateMany({
      where: { id: leadId.data, userId: req.session.userId! },
      data: { status: input.data }
    });
    if (updated.count === 0) {
      res.status(404).json({ error: "Company was not found in your company list." });
      return;
    }

    const lead = await prisma.companyLead.findFirst({
      where: { id: leadId.data, userId: req.session.userId! }
    });
    if (!lead) {
      res.status(404).json({ error: "Company was not found in your company list." });
      return;
    }
    await bumpCacheVersion("leads", req.session.userId!);
    res.json({ lead });
  } catch (error) {
    next(error);
  }
};
