import type { RequestHandler } from "express";
import { z } from "zod";
import {
  createCampaign,
  startCampaign,
  pauseCampaign,
  cancelCampaign,
  getCampaignStats,
  sendOutreachMessage,
  generateCampaignTemplate,
  generateRecipientDraft,
  saveRecipientDraft,
  getSentOutreach,
  CampaignValidationError,
} from "../services/campaign.service.js";
import { prisma } from "../config/database.js";
import { hasPremiumAccess } from "../services/subscription.service.js";
import { bumpCacheVersion, cachedVersioned } from "../services/cache.service.js";

const createCampaignSchema = z.object({
  name: z.string().min(1).max(100),
  subject: z.string().min(1).max(200),
  templateBody: z.string().min(1),
  includeResume: z.boolean().default(true),
  delayBetweenEmails: z.number().min(60).max(3600).default(300),
  followUpEnabled: z.boolean().default(false),
  followUpDays: z.number().min(1).max(30).default(7),
  followUpTemplate: z.string().optional(),
  contactIds: z.array(z.string()).max(1000).default([]),
  bulkRecipients: z.array(z.object({
    // Underscores in domains (e.g. alesayi_motors.com) appear in real HR
    // lists, so accept the same shape the client parser extracts.
    email: z.string().trim().regex(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9._-]+\.[A-Za-z]{2,}$/).max(320),
    name: z.string().trim().max(120).optional(),
    company: z.string().trim().max(120).optional(),
  }).strict()).max(200).optional(),
  drafts: z.array(z.object({
    contactId: z.string().min(1).max(64),
    subject: z.string().min(1).max(200),
    body: z.string().min(1).max(12_000),
    followUpSubject: z.string().max(200).optional(),
    followUpBody: z.string().max(4_000).optional(),
  })).max(1000).optional(),
});

const campaignTemplateSchema = z.object({
  leadId: z.string().trim().min(1).max(64),
  contactId: z.string().trim().min(1).max(64),
  modelId: z.string().trim().min(1).max(120).optional(),
  recipientType: z.string().trim().max(60).optional().default(""),
}).strict();

const recipientDraftSchema = z.object({
  modelId: z.string().trim().min(1).max(120).optional(),
  recipientType: z.string().trim().max(60).optional().default(""),
}).strict();

const recipientMessageSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(12_000),
  followUpSubject: z.string().trim().max(200).optional().default(""),
  followUpBody: z.string().trim().max(4_000).optional().default(""),
}).strict();

const updateCampaignSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  subject: z.string().min(1).max(200).optional(),
  templateBody: z.string().min(1).optional(),
  followUpTemplate: z.string().optional(),
});

/**
 * Create a new campaign
 */
export const createNewCampaign: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const body = createCampaignSchema.parse(req.body);

    // Check if user has connected email account
    const emailAccount = await prisma.emailAccount.findUnique({
      where: { userId, isActive: true },
    });

    if (!emailAccount) {
      res.status(400).json({ 
        error: "Connect your Gmail account first to create campaigns" 
      });
      return;
    }

    const campaign = await createCampaign({
      userId,
      ...body,
    });
    await bumpCacheVersion("campaigns", userId);

    res.json({
      success: true,
      campaign,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ 
        error: "Invalid campaign data",
        details: error.issues,
      });
      return;
    }
    if (error instanceof CampaignValidationError) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

/**
 * Get user's campaigns
 */
export const getUserCampaigns: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const status = req.query.status as string | undefined;

    const where: any = { userId };
    if (status) {
      where.status = status.toUpperCase();
    }

    // Short-lived cached list: the Campaigns page refetches on every visit.
    // Every mutation handler below bumps the version; background worker
    // progress (sent counts) can lag by at most the TTL, and the detail
    // page is always read fresh.
    const payload = await cachedVersioned("campaigns", userId, status ? `status:${status.toUpperCase()}` : "all", 60, async () => {
      const campaigns = await prisma.campaign.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 200,
        include: {
          _count: {
            select: { contacts: true, messages: true },
          },
          contacts: {
            take: 1,
            orderBy: { createdAt: "asc" },
            select: {
              contact: {
                select: {
                  companyLead: {
                    select: { id: true, name: true, website: true, industry: true }
                  }
                }
              }
            }
          },
        },
      });
      return { campaigns };
    });

    res.json(payload);
  } catch (error) {
    next(error);
  }
};

/**
 * Get single campaign with details
 */
export const getCampaign: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);

    const campaign = await prisma.campaign.findFirst({
      where: {
        id: campaignId,
        userId,
      },
      include: {
        contacts: {
          include: {
            contact: {
              include: {
                companyLead: {
                  select: {
                    id: true,
                    name: true,
                    website: true,
                    industry: true,
                    location: true,
                  },
                },
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: 200,
          include: {
            followUps: { orderBy: { scheduledFor: "asc" } }
          }
        },
      },
    });

    if (!campaign) {
      res.status(404).json({ error: "Campaign not found" });
      return;
    }

    // Stats and the plan check are independent; run them together instead
    // of paying a remote-database round-trip for each in sequence.
    const [stats, premium] = await Promise.all([
      getCampaignStats(campaignId),
      hasPremiumAccess(userId)
    ]);
    const safeCampaign = premium
      ? campaign
      : {
          ...campaign,
          contacts: campaign.contacts.map((item) => ({
            ...item,
            contact: {
              ...item.contact,
              email: null,
              emails: [],
              emailVerified: false,
              emailSource: "locked",
              phoneNumber: null,
              confidence: null,
              sourceData: null,
              emailLocked: true
            }
          }))
        };

    res.json({
      campaign: safeCampaign,
      stats,
      premium,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update campaign
 */
export const updateCampaign: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);
    const body = updateCampaignSchema.parse(req.body);

    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId },
    });

    if (!campaign) {
      res.status(404).json({ error: "Campaign not found" });
      return;
    }

    if (campaign.status !== "DRAFT") {
      res.status(400).json({ 
        error: "Can only update draft campaigns" 
      });
      return;
    }

    const updated = await prisma.campaign.update({
      where: { id: campaignId },
      data: body,
    });
    await bumpCacheVersion("campaigns", userId);

    res.json({
      success: true,
      campaign: updated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Start a campaign
 */
export const startCampaignExecution: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);

    await startCampaign(campaignId, userId);
    await bumpCacheVersion("campaigns", userId);

    res.json({
      success: true,
      message: "Campaign started successfully",
    });
  } catch (error) {
    if (error instanceof Error) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

/**
 * Pause a campaign
 */
export const pauseCampaignExecution: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);

    await pauseCampaign(campaignId, userId);
    await bumpCacheVersion("campaigns", userId);

    res.json({
      success: true,
      message: "Campaign paused successfully",
    });
  } catch (error) {
    if (error instanceof Error) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

/**
 * Cancel a campaign
 */
export const cancelCampaignExecution: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);

    await cancelCampaign(campaignId, userId);
    await bumpCacheVersion("campaigns", userId);

    res.json({
      success: true,
      message: "Campaign cancelled successfully",
    });
  } catch (error) {
    if (error instanceof Error) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

/**
 * Get campaign statistics
 */
export const getCampaignStatistics: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);

    // Verify ownership
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId },
    });

    if (!campaign) {
      res.status(404).json({ error: "Campaign not found" });
      return;
    }

    const stats = await getCampaignStats(campaignId);

    res.json(stats);
  } catch (error) {
    next(error);
  }
};

/**
 * Send a test email
 */
export const sendTestEmail: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const messageId = String(req.params.messageId);

    // Verify ownership
    const message = await prisma.outreachMessage.findFirst({
      where: {
        id: messageId,
        contact: { userId },
      },
    });

    if (!message) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const result = await sendOutreachMessage(messageId);

    res.json({
      success: true,
      messageId: result.messageId,
      threadId: result.threadId,
    });
  } catch (error) {
    if (error instanceof Error) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

/**
 * Delete a campaign
 */
export const deleteCampaign: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const campaignId = String(req.params.campaignId);

    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId },
    });

    if (!campaign) {
      res.status(404).json({ error: "Campaign not found" });
      return;
    }

    if (campaign.status === "RUNNING") {
      res.status(400).json({ 
        error: "Cannot delete a running campaign. Pause or cancel it first." 
      });
      return;
    }

    await prisma.campaign.delete({
      where: { id: campaignId },
    });
    await bumpCacheVersion("campaigns", userId);

    res.json({
      success: true,
      message: "Campaign deleted successfully",
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Sent-email history, grouped by company and person.
 */
export const getSentMessages: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const history = await getSentOutreach(userId);
    res.json(history);
  } catch (error) {
    next(error);
  }
};

/**
 * Write one company-aligned campaign email and turn it into a template.
 */
export const generateCampaignDraftTemplate: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const body = campaignTemplateSchema.parse(req.body);
    const result = await generateCampaignTemplate({ userId, ...body });
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: "Choose a company and a person first." });
      return;
    }
    res.status(502).json({
      error: error instanceof Error ? error.message : "Could not write the campaign email."
    });
  }
};

/**
 * Write a fresh AI email for one recipient in a draft campaign.
 */
export const generateCampaignRecipient: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const body = recipientDraftSchema.parse(req.body ?? {});
    const result = await generateRecipientDraft({
      userId,
      campaignId: String(req.params.campaignId),
      contactId: String(req.params.contactId),
      modelId: body.modelId,
      recipientType: body.recipientType || undefined
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not write this email."
    });
  }
};

/**
 * Save a user-edited recipient email inside a draft campaign.
 */
export const updateCampaignRecipientMessage: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const body = recipientMessageSchema.parse(req.body);
    const message = await saveRecipientDraft({
      userId,
      campaignId: String(req.params.campaignId),
      contactId: String(req.params.contactId),
      ...body
    });
    res.json({ message });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: "Add a subject and message before saving." });
      return;
    }
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not save this email."
    });
  }
};
