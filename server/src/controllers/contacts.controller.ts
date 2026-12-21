import type { RequestHandler } from "express";
import { z } from "zod";
import {
  enrichContact,
  enrichCompanyContacts,
  getUserApiCredits,
  selectBestApiKey,
  addUserApiKey,
  getCompanyContacts,
  searchContacts,
  maskContactsForPlan,
} from "../services/contact-management.service.js";
import { ContactOutError } from "../services/contactout.service.js";
import { saveContactEmail } from "../services/outreach.service.js";
import { prisma } from "../config/database.js";
import { bumpCacheVersion, cachedVersioned } from "../services/cache.service.js";

const primaryEmailSchema = z.object({
  email: z.string().trim().email().max(320)
}).strict();

const enrichContactSchema = z.object({
  companyLeadId: z.string().optional(),
  linkedinUrl: z.string().url().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  companyName: z.string().optional(),
  companyDomain: z.string().optional(),
  useOwnApiKey: z.boolean().optional(),
  apiKey: z.string().optional(),
});

const enrichCompanyContactsSchema = z.object({
  companyLeadId: z.string(),
  companyDomain: z.string(),
  targetRoles: z.array(z.string()).default(["founder", "ceo", "cto", "vp engineering"]),
  maxContacts: z.number().min(1).max(10).default(5),
  apiKey: z.string().optional(),
});

const addApiKeySchema = z.object({
  provider: z.string(),
  apiKey: z.string(),
  credits: z.number().min(0),
  isShared: z.boolean().default(false),
  sharePercentage: z.number().min(0).max(100).default(0),
  expiresAt: z.string().datetime().optional(),
});

const searchContactsSchema = z.object({
  companyLeadId: z.string().optional(),
  email: z.string().optional(),
  position: z.string().optional(),
  hasEmail: z.boolean().optional(),
  // Contacts directory (web): free-text search + status filter + paging.
  q: z.string().trim().max(120).optional(),
  filter: z.enum(["ALL", "VERIFIED", "READY", "MISSING"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * Enrich a single contact
 */
export const enrichSingleContact: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const body = enrichContactSchema.parse(req.body);

    // Validate that at least one search method is provided
    if (!body.linkedinUrl && !body.firstName && !body.lastName && !body.companyName && !body.companyDomain) {
      res.status(400).json({ 
        error: "Provide either LinkedIn URL or name/company information" 
      });
      return;
    }

    // Get API key
    let apiKey = body.apiKey;
    if (!apiKey) {
      apiKey = (await selectBestApiKey(userId, "contactout")) ?? undefined;
      if (!apiKey) {
        res.status(400).json({ 
          error: "No API credits available. Add your ContactOut API key in settings." 
        });
        return;
      }
    }

    // Enrich contact
    const result = await enrichContact({
      userId,
      companyLeadId: body.companyLeadId,
      searchParams: {
        linkedinUrl: body.linkedinUrl,
        firstName: body.firstName,
        lastName: body.lastName,
        companyName: body.companyName,
        companyDomain: body.companyDomain,
      },
      apiKey,
    });
    await bumpCacheVersion("contacts", userId);

    res.json({
      success: true,
      contact: result.contact,
      creditsUsed: result.creditsUsed,
      isNew: result.isNew,
    });
  } catch (error) {
    if (error instanceof ContactOutError) {
      res.status(400).json({ 
        error: error.message,
        code: error.code,
      });
      return;
    }
    next(error);
  }
};

/**
 * Enrich multiple contacts for a company
 */
export const enrichCompanyContactsBatch: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const body = enrichCompanyContactsSchema.parse(req.body);

    // Get API key
    let apiKey = body.apiKey;
    if (!apiKey) {
      apiKey = (await selectBestApiKey(userId, "contactout")) ?? undefined;
      if (!apiKey) {
        res.status(400).json({ 
          error: "No API credits available. Add your ContactOut API key in settings." 
        });
        return;
      }
    }

    // Enrich contacts
    const results = await enrichCompanyContacts(
      userId,
      body.companyLeadId,
      body.companyDomain,
      body.targetRoles,
      apiKey,
      body.maxContacts
    );

    const totalCreditsUsed = results.reduce((sum, r) => sum + r.creditsUsed, 0);
    const newContactsCount = results.filter(r => r.isNew).length;
    await bumpCacheVersion(`lead-detail:${body.companyLeadId}`, userId);
    await bumpCacheVersion("contacts", userId);

    res.json({
      success: true,
      contacts: results.map(r => r.contact),
      totalCreditsUsed,
      newContactsCount,
      totalContactsFound: results.length,
    });
  } catch (error) {
    if (error instanceof ContactOutError) {
      res.status(400).json({ 
        error: error.message,
        code: error.code,
      });
      return;
    }
    next(error);
  }
};

/**
 * Get contacts for a company
 */
export const getCompanyContactsList: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const companyLeadId = String(req.params.companyLeadId ?? "");
    if (!companyLeadId) {
      res.status(400).json({ error: "Company lead ID required" });
      return;
    }

    const contacts = await getCompanyContacts(userId, companyLeadId);

    res.json({ contacts });
  } catch (error) {
    next(error);
  }
};

/**
 * Search contacts
 */
export const searchUserContacts: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const filters = searchContactsSchema.parse(req.query);
    const paginated = filters.page !== undefined || filters.limit !== undefined;
    const searchFilters = {
      companyLeadId: filters.companyLeadId,
      email: filters.email,
      position: filters.position,
      hasEmail: filters.hasEmail,
      query: filters.q,
      statusFilter: filters.filter
    };
    if (!paginated) {
      // Legacy callers (mobile app, campaign builder) expect just the list.
      const result = await searchContacts(userId, searchFilters);
      res.json({ contacts: result.contacts });
      return;
    }
    // Paginated directory reads are cached briefly per exact query shape
    // and version-bumped by every contact mutation (enrich, discover,
    // email/phone saves, plan changes).
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 10;
    const suffix = [
      `page:${page}`,
      `limit:${limit}`,
      `q:${filters.q ?? ""}`,
      `filter:${filters.filter ?? "ALL"}`,
      `company:${filters.companyLeadId ?? ""}`,
      `email:${filters.email ?? ""}`,
      `pos:${filters.position ?? ""}`,
      `has:${filters.hasEmail ?? ""}`
    ].join(":");
    const result = await cachedVersioned("contacts", userId, suffix, 60, () =>
      searchContacts(userId, searchFilters, { page, limit })
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * Get user's API credits
 */
export const getApiCredits: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const provider = (req.query.provider as string) || "contactout";
    const credits = await getUserApiCredits(userId, provider);

    res.json(credits);
  } catch (error) {
    next(error);
  }
};

/**
 * Add a new API key
 */
export const addApiKey: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const body = addApiKeySchema.parse(req.body);

    const apiCredit = await addUserApiKey(
      userId,
      body.provider,
      body.apiKey,
      body.credits,
      {
        isShared: body.isShared,
        sharePercentage: body.sharePercentage,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined,
      }
    );

    res.json({
      success: true,
      apiCredit: {
        id: apiCredit.id,
        provider: apiCredit.provider,
        credits: apiCredit.credits,
        isShared: apiCredit.isShared,
        sharePercentage: apiCredit.sharePercentage,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get a single contact
 */
export const getContact: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const contactId = String(req.params.contactId ?? "");
    if (!contactId) {
      res.status(400).json({ error: "Contact ID required" });
      return;
    }

    const contact = await prisma.contact.findFirst({
      where: {
        id: contactId,
        userId,
      },
      include: {
        companyLead: true,
        campaigns: {
          include: {
            campaign: true,
          },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
      },
    });

    if (!contact) {
      res.status(404).json({ error: "Contact not found" });
      return;
    }

    const [safeContact] = await maskContactsForPlan(userId, [contact]);
    res.json({ contact: safeContact });
  } catch (error) {
    next(error);
  }
};

/**
 * Choose which of a contact's saved addresses receives outreach.
 * The primary address is the one the send jobs use, so this is the single
 * place the UI needs to call to change the destination.
 */
export const setPrimaryContactEmail: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const contactId = String(req.params.contactId ?? "");
    const input = primaryEmailSchema.safeParse(req.body ?? {});
    if (!contactId || !input.success) {
      res.status(400).json({ error: "Choose a valid saved email address." });
      return;
    }

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, userId },
      select: { id: true, companyLeadId: true }
    });
    if (!contact) {
      res.status(404).json({ error: "Contact not found" });
      return;
    }
    if (!contact.companyLeadId) {
      res.status(400).json({ error: "This person must be linked to a company before you can choose a sending email." });
      return;
    }

    const updated = await saveContactEmail({
      userId,
      leadId: contact.companyLeadId,
      contactId,
      // Allow a corrected/new address to become the sending address; keep
      // any previously saved addresses on the contact.
      emails: [input.data.email],
      primary: input.data.email
    });
    const [safeContact] = await maskContactsForPlan(userId, [updated]);
    await bumpCacheVersion(`lead-detail:${contact.companyLeadId}`, userId);
    await bumpCacheVersion("contacts", userId);
    res.json({ contact: safeContact });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not change the sending email."
    });
  }
};
