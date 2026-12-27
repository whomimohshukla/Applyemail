import type { RequestHandler } from "express";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { resumeProfileSchema } from "../services/research.schemas.js";
import {
  discoverCompanyPeople,
  findEmailForContact,
  generateOutreachEmail,
  getCompanyOutreachDetail,
  getContactOutKey,
  polishOutreachEmail,
  resolveEmailModelId,
  resolveOutreachModelId,
  resolveRecipientPersona,
  saveContactEmail,
  saveDirectDraft,
  saveContactPhone,
  saveDiscoveredContacts,
  sendOutreachEmail
} from "../services/outreach.service.js";
import { getTavilyErrorMessage, TavilySearchError } from "../services/company-research.agent.js";
import { getModelErrorMessage } from "../services/resume.service.js";
import { analyzePastedPost, createQuickOutreachDraft } from "../services/quick-send.service.js";
import { hasPremiumAccess } from "../services/subscription.service.js";
import { cancelFollowUp } from "../services/followup.service.js";
import { bumpCacheVersion, cachedVersioned } from "../services/cache.service.js";

const idSchema = z.string().trim().min(1).max(64);

/** Cache namespace for one company's outreach detail payload. */
const detailNamespace = (leadId: string) => `lead-detail:${leadId}`;

const discoverSchema = z.object({
  modelId: z.string().trim().min(1).max(120).optional(),
  maxContacts: z.number().int().min(1).max(16).default(12)
}).strict();

const draftSchema = z.object({
  contactId: z.string().trim().min(1).max(64),
  modelId: z.string().trim().min(1).max(120).optional(),
  context: z.string().trim().max(1_000).optional().default(""),
  recipientType: z.string().trim().max(60).optional().default("")
}).strict();

const emailSchema = z.object({
  email: z.string().trim().email().max(320).optional(),
  emails: z.array(z.string().trim().email().max(320)).max(10).optional(),
  primary: z.string().trim().email().max(320).optional()
}).strict();

const polishSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
  followUpSubject: z.string().trim().max(200).optional().default(""),
  followUpBody: z.string().trim().max(4_000).optional().default(""),
  tone: z.enum(["warm", "professional", "concise", "direct"]).default("warm"),
  length: z.enum(["keep", "shorter", "much-shorter"]).default("keep"),
  instructions: z.string().trim().max(1_000).optional().default(""),
  recipientType: z.string().trim().max(60).optional().default(""),
  modelId: z.string().trim().min(1).max(120).optional()
}).strict();

const phoneSchema = z.object({
  phone: z.string().trim().min(7).max(32)
}).strict();

const sendSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
  recipients: z.array(z.string().trim().email().max(320)).min(1).max(10).optional(),
  coverLetter: z.string().trim().max(12_000).optional(),
  followUpSubject: z.string().trim().max(200).optional(),
  followUpBody: z.string().trim().max(4_000).optional(),
  followUpDays: z.number().int().min(1).max(30).default(4)
}).strict();

const quickAnalyzeSchema = z.object({
  postText: z.string().trim().min(20).max(20_000),
  modelId: z.string().trim().min(1).max(120).optional()
}).strict();

const quickEvidenceSchema = z.object({
  title: z.string().trim().min(1).max(300),
  url: z.string().url().max(600),
  content: z.string().max(2_400).default("")
}).strict();

const quickDraftSchema = z.object({
  personName: z.string().trim().max(120).default(""),
  personPosition: z.string().trim().max(160).optional().default(""),
  personLinkedinUrl: z.string().trim().max(300).optional().default(""),
  email: z.string().trim().email().max(320),
  phone: z.string().trim().max(40).optional().default(""),
  companyName: z.string().trim().max(160).default(""),
  website: z.string().trim().max(400).optional().default(""),
  domain: z.string().trim().max(300).optional().default(""),
  industry: z.string().trim().max(120).optional().default(""),
  description: z.string().trim().max(1_600).optional().default(""),
  location: z.string().trim().max(160).optional().default(""),
  hiringRole: z.string().trim().max(160).optional().default(""),
  postSummary: z.string().trim().max(800).optional().default(""),
  postText: z.string().trim().max(20_000).optional().default(""),
  evidence: z.array(quickEvidenceSchema).max(8).optional().default([]),
  recipientType: z.string().trim().max(60).optional().default(""),
  modelId: z.string().trim().min(1).max(120).optional()
}).strict();

function param(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export const getCompanyDetail: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    if (!leadId.success) {
      res.status(400).json({ error: "Choose a valid company." });
      return;
    }
    // Opening a company runs ~8 database lookups; they only depend on the
    // user and lead, so the assembled detail is cached briefly and bumped
    // by every mutation handler below (discover, email/phone save, send).
    const detail = await cachedVersioned(detailNamespace(leadId.data), req.session.userId!, "detail", 120, () =>
      getCompanyOutreachDetail(req.session.userId!, leadId.data)
    );
    if (!detail) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    res.json(detail);
  } catch (error) {
    next(error);
  }
};

export const discoverContacts: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const input = discoverSchema.safeParse(req.body ?? {});
    if (!leadId.success || !input.success) {
      res.status(400).json({ error: "Choose a valid company and try again." });
      return;
    }

    const userId = req.session.userId!;
    const [lead, resume] = await Promise.all([
      prisma.companyLead.findFirst({ where: { id: leadId.data, userId } }),
      prisma.resume.findUnique({ where: { userId } })
    ]);
    if (!lead) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    if (!resume) {
      res.status(409).json({ error: "Upload a resume before finding people." });
      return;
    }

    const profile = resumeProfileSchema.parse(resume.profile);
    const detail = await getCompanyOutreachDetail(userId, leadId.data);
    if (!detail) {
      res.status(404).json({ error: "Company not found." });
      return;
    }

    const modelId = await resolveOutreachModelId(userId, leadId.data, input.data.modelId ?? detail.modelId);
    const apiKey = (await hasPremiumAccess(userId)) ? await getContactOutKey(userId) : null;
    let discovery;
    try {
      discovery = await discoverCompanyPeople({
        companyName: lead.name,
        website: lead.website,
        industry: lead.industry,
        location: lead.location,
        prompt: detail.prompt,
        profile,
        modelId,
        existing: detail.contacts.map((contact) => ({
          fullName: contact.fullName,
          linkedinUrl: contact.linkedinUrl
        })),
        contactOutKey: apiKey
      });
    } catch (error) {
      if (error instanceof TavilySearchError) {
        res.status(502).json({ error: getTavilyErrorMessage(error) });
        return;
      }
      res.status(502).json({
        error: error instanceof Error ? error.message : getModelErrorMessage(error, modelId)
      });
      return;
    }

    const people = discovery.people;
    if (people.length === 0) {
      if (detail.contacts.length > 0) {
        res.json({
          ...detail,
          discovered: 0,
          emailsFound: 0,
          warnings: [...new Set([
            ...discovery.warnings,
            "No new people were found beyond the contacts already saved for this company."
          ])]
        });
        return;
      }
      res.status(404).json({ error: "No named people were verified from public sources for this company. Try another company or search again later." });
      return;
    }

    const selectedPeople = people.slice(0, input.data.maxContacts);
    const saved = await saveDiscoveredContacts({
      userId,
      leadId: leadId.data,
      companyName: lead.name,
      website: lead.website,
      people: selectedPeople,
      apiKey
    });
    const updated = await getCompanyOutreachDetail(userId, leadId.data);
    await bumpCacheVersion(detailNamespace(leadId.data), userId);
    await bumpCacheVersion("contacts", userId);
    res.json({
      ...updated,
      discovered: selectedPeople.length,
      emailsFound: saved.emailsFound,
      warnings: [...new Set([...discovery.warnings, ...saved.warnings])]
    });
  } catch (error) {
    next(error);
  }
};

export const findContactEmail: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const contactId = idSchema.safeParse(param(req.params.contactId));
    const input = emailSchema.safeParse(req.body ?? {});
    if (!leadId.success || !contactId.success) {
      res.status(400).json({ error: "Choose a valid company and contact, then try again." });
      return;
    }
    if (!input.success) {
      res.status(400).json({ error: "Enter a valid email address, for example name@company.com. Separate several addresses with commas." });
      return;
    }
    const contact = await prisma.contact.findFirst({
      where: { id: contactId.data, companyLeadId: leadId.data, userId: req.session.userId! },
      select: { id: true }
    });
    if (!contact) {
      res.status(404).json({ error: "Contact not found for this company." });
      return;
    }

    const userId = req.session.userId!;
    const incoming = [
      ...(input.data.emails ?? []),
      ...(input.data.email ? [input.data.email] : [])
    ];
    const updated = incoming.length > 0 || input.data.primary
      ? await saveContactEmail({
          userId,
          leadId: leadId.data,
          contactId: contactId.data,
          emails: incoming,
          primary: input.data.primary
        })
      : await findEmailForContact(userId, contactId.data);
    await bumpCacheVersion(detailNamespace(leadId.data), userId);
    await bumpCacheVersion("contacts", userId);
    const detail = await getCompanyOutreachDetail(userId, leadId.data);
    res.json({ contact: updated, detail });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not find an email for this contact."
    });
  }
};

export const saveContactPhoneNumber: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const contactId = idSchema.safeParse(param(req.params.contactId));
    const input = phoneSchema.safeParse(req.body ?? {});
    if (!leadId.success || !contactId.success || !input.success) {
      res.status(400).json({ error: "Enter a valid phone number, including the country code if you have it." });
      return;
    }

    const userId = req.session.userId!;
    const updated = await saveContactPhone({
      userId,
      leadId: leadId.data,
      contactId: contactId.data,
      phone: input.data.phone
    });
    await bumpCacheVersion(detailNamespace(leadId.data), userId);
    await bumpCacheVersion("contacts", userId);
    const detail = await getCompanyOutreachDetail(userId, leadId.data);
    res.json({ contact: updated, detail });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not save this phone number."
    });
  }
};

export const draftContactEmail: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const contactId = idSchema.safeParse(param(req.params.contactId));
    const input = draftSchema.safeParse(req.body ?? {});
    if (!leadId.success || !contactId.success || !input.success) {
      res.status(400).json({ error: "Choose a valid contact and try again." });
      return;
    }

    const userId = req.session.userId!;
    const detail = await getCompanyOutreachDetail(userId, leadId.data);
    if (!detail) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    const contact = detail.contacts.find((item) => item.id === contactId.data);
    if (!contact) {
      res.status(404).json({ error: "Contact not found for this company." });
      return;
    }

    const modelId = await resolveEmailModelId(userId, leadId.data, input.data.modelId ?? detail.modelId);
    const draft = await generateOutreachEmail({
      userId,
      leadId: leadId.data,
      contactId: contactId.data,
      modelId,
      contextNote: input.data.context || undefined,
      recipientType: input.data.recipientType || undefined
    });
    res.json({ draft, modelId, recipientPersona: resolveRecipientPersona(contact.position, input.data.recipientType) });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : "Could not write an email for this contact."
    });
  }
};

export const polishContactEmail: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const contactId = idSchema.safeParse(param(req.params.contactId));
    const input = polishSchema.safeParse(req.body ?? {});
    if (!leadId.success || !contactId.success) {
      res.status(400).json({ error: "Choose a valid company and contact, then try again." });
      return;
    }
    if (!input.success) {
      res.status(400).json({ error: "Add a subject and message before polishing." });
      return;
    }

    const userId = req.session.userId!;
    const detail = await getCompanyOutreachDetail(userId, leadId.data);
    if (!detail) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    const contact = detail.contacts.find((item) => item.id === contactId.data);
    if (!contact) {
      res.status(404).json({ error: "Contact not found for this company." });
      return;
    }

    const modelId = await resolveEmailModelId(userId, leadId.data, input.data.modelId ?? detail.modelId);
    const draft = await polishOutreachEmail({
      userId,
      leadId: leadId.data,
      contactId: contactId.data,
      modelId,
      subject: input.data.subject,
      body: input.data.body,
      followUpSubject: input.data.followUpSubject,
      followUpBody: input.data.followUpBody,
      tone: input.data.tone,
      length: input.data.length,
      instructions: input.data.instructions,
      recipientType: input.data.recipientType || undefined
    });
    res.json({ draft, modelId, recipientPersona: resolveRecipientPersona(contact.position, input.data.recipientType) });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : "Could not polish this email. Your draft is unchanged — try again."
    });
  }
};

export const sendContactEmail: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const contactId = idSchema.safeParse(param(req.params.contactId));
    const input = sendSchema.safeParse(req.body);
    if (!leadId.success || !contactId.success || !input.success) {
      res.status(400).json({ error: "Check the email subject and body before sending." });
      return;
    }

    const result = await sendOutreachEmail({
      userId: req.session.userId!,
      leadId: leadId.data,
      contactId: contactId.data,
      ...input.data
    });
    await bumpCacheVersion(detailNamespace(leadId.data), req.session.userId!);
    res.status(201).json({
      message: result.message,
      followUp: result.followUp,
      recipients: result.recipients
    });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not send this email."
    });
  }
};

const saveDraftSchema = z.object({
  subject: z.string().trim().max(200).default(""),
  body: z.string().trim().max(10_000).default(""),
  followUpSubject: z.string().trim().max(200).optional().default(""),
  followUpBody: z.string().trim().max(4_000).optional().default(""),
  allowAfterRecentSend: z.boolean().optional().default(false)
}).strict();

/** Auto-save (or clear) the direct draft for one person. */
export const saveContactDraft: RequestHandler = async (req, res, next) => {
  try {
    const leadId = idSchema.safeParse(param(req.params.leadId));
    const contactId = idSchema.safeParse(param(req.params.contactId));
    const input = saveDraftSchema.safeParse(req.body ?? {});
    if (!leadId.success || !contactId.success || !input.success) {
      res.status(400).json({ error: "Check the draft and try again." });
      return;
    }
    const result = await saveDirectDraft({
      userId: req.session.userId!,
      leadId: leadId.data,
      contactId: contactId.data,
      ...input.data
    });
    res.json({ draft: result.draft });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not save this draft."
    });
  }
};

/** Manually cancel a scheduled follow-up before it sends. */
export const cancelContactFollowUp: RequestHandler = async (req, res, next) => {
  try {
    const followUpId = idSchema.safeParse(param(req.params.followUpId));
    if (!followUpId.success) {
      res.status(400).json({ error: "Check the follow-up and try again." });
      return;
    }
    const result = await cancelFollowUp(req.session.userId!, followUpId.data);
    res.json({ followUp: result });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not cancel this follow-up."
    });
  }
};

/** Paste a post/thread and extract the person, company, role and email. */
export const analyzeQuickPost: RequestHandler = async (req, res, next) => {
  try {
    const input = quickAnalyzeSchema.safeParse(req.body ?? {});
    if (!input.success) {
      const rawPostText = typeof req.body?.postText === "string" ? req.body.postText : "";
      const tooLong = rawPostText.length > 20_000;
      res.status(400).json({
        error: tooLong
          ? "That post is too long. Paste just the role description and the key details (up to ~20,000 characters)."
          : "Paste at least a sentence or two from the post, then try again."
      });
      return;
    }
    const analysis = await analyzePastedPost({
      userId: req.session.userId!,
      postText: input.data.postText,
      modelId: input.data.modelId
    });
    res.json({ analysis });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : "Could not read that post. Try again."
    });
  }
};

/** Save the analysed company/contact and write the first email draft. */
export const draftQuickPost: RequestHandler = async (req, res, next) => {
  try {
    const input = quickDraftSchema.safeParse(req.body ?? {});
    if (!input.success) {
      res.status(400).json({ error: "Check the recipient email, person and company before writing." });
      return;
    }
    const result = await createQuickOutreachDraft({
      userId: req.session.userId!,
      ...input.data
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : "Could not write an email from that post."
    });
  }
};
