import { prisma } from "../config/database.js";
import {
  companyDomain,
  companyIdentityKey,
  companyIdentityKeys,
  normalizeCompanyName
} from "./company-identity.service.js";
import { bumpCacheVersion } from "./cache.service.js";
import type { Prisma } from "@prisma/client";
import {
  sendGmailMessage,
  fetchThreadConversation,
  findInboxRepliesBySender,
  type GmailCredentials,
  type EmailMessage,
  type InboxReplyMatch,
  GmailError
} from "./gmail.service.js";
import {
  applyBounceToMessage,
  assertRecipientAllowed,
  BounceBlockedError,
  bounceFollowUpCancelReason,
  findEmailSuppression
} from "./bounce.service.js";
import {
  getFreshGmailCredentials,
  extractResumeContact,
  generateOutreachEmail,
  resolveEmailModelId,
  normalizeFollowUpSubject
} from "./outreach.service.js";
import { renderPlainTextEmail, resumeSignatureLinks } from "./email-template.service.js";
import { scheduleFollowUpOnce, sanitizeFollowUpBody, normalizeForComparison, messageRecipientEmail } from "./followup.service.js";
import { maybeCompleteCampaign } from "./campaign-status.service.js";
import { readResumeAttachment } from "./resume-storage.service.js";
import type { ResumeProfile } from "./research.schemas.js";

/**
 * Campaign Management Service
 * 
 * Handles email campaign creation, execution, and tracking
 */

/** A user-fixable problem with the campaign setup, safe to show verbatim. */
export class CampaignValidationError extends Error {}

export interface CampaignDraftInput {
  contactId: string;
  subject: string;
  body: string;
  followUpSubject?: string;
  followUpBody?: string;
}

export interface BulkRecipientInput {
  email: string;
  /** Person's name when the pasted line included one (e.g. "Sara Khan <sara@acme.com>"). */
  name?: string;
  /** Company name when the pasted line included one; otherwise derived from the domain. */
  company?: string;
}

export interface CreateCampaignInput {
  userId: string;
  name: string;
  subject: string;
  templateBody: string;
  includeResume: boolean;
  delayBetweenEmails?: number;
  followUpEnabled?: boolean;
  followUpDays?: number;
  followUpTemplate?: string;
  contactIds: string[];
  /**
   * Bulk email-list recipients (pasted HR/careers inboxes). Contacts and their
   * companies are found or created automatically, deduped by address.
   */
  bulkRecipients?: BulkRecipientInput[];
  /** Optional per-person emails. When absent, every recipient starts from the template. */
  drafts?: CampaignDraftInput[];
}

export interface CampaignStats {
  targetCount: number;
  sentCount: number;
  pendingCount: number;
  replyCount: number;
  bounceCount: number;
  openRate: number;
  replyRate: number;
}

// ---------------------------------------------------------------------------
// Bulk email-list imports
//
// A pasted list of HR/careers inboxes (one per line, optionally with a name
// or company). Each address becomes a real Contact linked to its company
// lead — derived from the domain when the line has no company — so the
// normal campaign personalization ({{companyName}}, {{firstName}}, ...),
// per-recipient drafts, delays and follow-ups all work exactly as they do
// for hand-picked contacts. Addresses are deduped case-insensitively and
// matched to existing contacts first, so re-importing a list never creates
// duplicates.
// ---------------------------------------------------------------------------

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "gmx.com",
  "mail.com"
]);

const TWO_PART_DOMAIN_SUFFIXES = new Set([
  "com.sa", "co.uk", "com.au", "co.in", "com.br", "com.mx", "co.za", "com.tr",
  "com.sg", "com.hk", "co.jp", "com.tw", "com.ar", "com.eg", "com.ng", "com.pk",
  "com.bd", "com.ph", "com.vn", "com.my", "co.nz", "com.pl", "com.cn", "co.kr"
]);

function titleCaseWords(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/** "abdulla-fouad.com" -> "Abdulla Fouad", "alesayi_motors.com" -> "Alesayi Motors", "fakeeh.care" -> "Fakeeh". */
export function bulkCompanyNameFromDomain(domain: string): string {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  if (parts.length === 0) return "";
  let label: string;
  if (parts.length <= 2) {
    label = parts[0];
  } else if (TWO_PART_DOMAIN_SUFFIXES.has(parts.slice(-2).join("."))) {
    label = parts[parts.length - 3];
  } else if (parts[parts.length - 2].length === 2 && ["com", "net", "org", "edu", "biz"].includes(parts[parts.length - 1])) {
    // "musk.sa.com" style: a 2-letter country label under a generic TLD.
    label = parts[parts.length - 3];
  } else {
    label = parts[parts.length - 2];
  }
  return titleCaseWords(label ?? "");
}

function bulkContactPosition(email: string): string | null {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (/^(hr|human|recruit|career|jobs?|talent|hiring|people|cv|resume)/.test(local)) return "HR Team";
  if (/^(info|contact|hello|enquiries|inquiries)/.test(local)) return "General Enquiries";
  return null;
}

function splitBulkName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

type BulkLead = { id: string; name: string; website: string | null; domain: string | null };

async function resolveBulkRecipients(userId: string, recipients: BulkRecipientInput[]) {
  const byEmail = new Map<string, BulkRecipientInput>();
  for (const recipient of recipients) {
    const email = recipient.email.trim().toLowerCase();
    if (!email.includes("@") || byEmail.has(email)) continue;
    byEmail.set(email, {
      email,
      name: recipient.name?.trim() || undefined,
      company: recipient.company?.trim() || undefined
    });
  }
  const unique = [...byEmail.values()];
  if (unique.length === 0) return [];

  const existingContacts = await prisma.contact.findMany({
    where: { userId, email: { in: unique.map((r) => r.email) } },
    include: { companyLead: true }
  });
  const existingByEmail = new Map(
    existingContacts.map((contact) => [(contact.email ?? "").toLowerCase(), contact])
  );

  // Plan one company lead per distinct identity key, for recipients whose
  // existing contact (if any) has no lead yet.
  type LeadPlan = { normalizedKey: string; name: string; website: string | null; domain: string | null; identityKeys: string[] };
  const leadPlans = new Map<string, LeadPlan>();
  const leadKeyByEmail = new Map<string, string | null>();
  for (const recipient of unique) {
    if (existingByEmail.get(recipient.email)?.companyLeadId) {
      leadKeyByEmail.set(recipient.email, null);
      continue;
    }
    const domain = recipient.email.split("@")[1]?.toLowerCase() ?? null;
    const isFreeMail = !domain || FREE_EMAIL_DOMAINS.has(domain);
    const companyName = recipient.company || (isFreeMail ? "" : bulkCompanyNameFromDomain(domain));
    if (!companyName) {
      leadKeyByEmail.set(recipient.email, null);
      continue;
    }
    const website = !isFreeMail && domain ? `https://${domain}` : null;
    const identityKeys = companyIdentityKeys(companyName, website);
    const normalizedKey = companyIdentityKey(companyName, website);
    if (!leadPlans.has(normalizedKey)) {
      leadPlans.set(normalizedKey, {
        normalizedKey,
        name: companyName,
        website,
        domain: isFreeMail ? null : domain,
        identityKeys
      });
    }
    leadKeyByEmail.set(recipient.email, normalizedKey);
  }

  // Match planned leads against saved companies in two batch queries:
  // domain identity wins; a name match only counts when the domains agree
  // (or one side has none) so same-name companies on other domains never merge.
  const leadByNormalizedKey = new Map<string, BulkLead>();
  if (leadPlans.size > 0) {
    const allKeys = [...new Set([...leadPlans.values()].flatMap((plan) => plan.identityKeys))];
    const identities = await prisma.companyLeadIdentity.findMany({
      where: { userId, normalizedValue: { in: allKeys } },
      include: { companyLead: true }
    });
    const leadOrNull = (lead: (typeof identities)[number]["companyLead"]): BulkLead => ({
      id: lead.id,
      name: lead.name,
      website: lead.website,
      domain: companyDomain(lead.website)
    });
    const byIdentityKey = new Map(identities.map((identity) => [identity.normalizedValue, leadOrNull(identity.companyLead)]));
    const missingPlans: LeadPlan[] = [];
    for (const plan of leadPlans.values()) {
      const domainKey = plan.identityKeys.find((key) => key.startsWith("domain:"));
      let lead = domainKey ? byIdentityKey.get(domainKey) : undefined;
      if (!lead) {
        const nameKey = plan.identityKeys.find((key) => key.startsWith("name:"));
        const candidate = nameKey ? byIdentityKey.get(nameKey) : undefined;
        if (candidate && (!plan.domain || !candidate.domain || candidate.domain === plan.domain)) {
          lead = candidate;
        }
      }
      if (lead) leadByNormalizedKey.set(plan.normalizedKey, lead);
      else missingPlans.push(plan);
    }

    if (missingPlans.length > 0) {
      const created = await prisma.companyLead.createManyAndReturn({
        data: missingPlans.map((plan) => ({
          userId,
          normalizedKey: plan.normalizedKey,
          name: plan.name,
          website: plan.website
        })),
        skipDuplicates: true
      });
      const planByKey = new Map(missingPlans.map((plan) => [plan.normalizedKey, plan]));
      const identityRows = created.flatMap((lead) =>
        (planByKey.get(lead.normalizedKey)?.identityKeys ?? []).map((normalizedValue) => ({
          userId,
          companyLeadId: lead.id,
          normalizedValue
        }))
      );
      if (identityRows.length > 0) {
        await prisma.companyLeadIdentity.createMany({ data: identityRows, skipDuplicates: true });
      }
      for (const lead of created) {
        leadByNormalizedKey.set(lead.normalizedKey, {
          id: lead.id,
          name: lead.name,
          website: lead.website,
          domain: companyDomain(lead.website)
        });
      }
      // A skipped duplicate (same normalizedKey already saved) resolves by key.
      const unresolved = missingPlans.filter((plan) => !leadByNormalizedKey.has(plan.normalizedKey));
      if (unresolved.length > 0) {
        const saved = await prisma.companyLead.findMany({
          where: { userId, normalizedKey: { in: unresolved.map((plan) => plan.normalizedKey) } }
        });
        for (const lead of saved) {
          leadByNormalizedKey.set(lead.normalizedKey, {
            id: lead.id,
            name: lead.name,
            website: lead.website,
            domain: companyDomain(lead.website)
          });
        }
      }
    }
  }

  // Create contacts for addresses not already saved.
  const newRecipients = unique.filter((recipient) => !existingByEmail.has(recipient.email));
  const createdContacts = newRecipients.length > 0
    ? await prisma.contact.createManyAndReturn({
        data: newRecipients.map((recipient) => {
          const lead = leadKeyByEmail.get(recipient.email)
            ? leadByNormalizedKey.get(leadKeyByEmail.get(recipient.email)!)
            : undefined;
          const companyName = recipient.company || lead?.name || "";
          const fullName = recipient.name
            || (companyName ? `${companyName} HR Team` : titleCaseWords(recipient.email.split("@")[0] ?? "") || recipient.email);
          const { firstName, lastName } = splitBulkName(fullName);
          return {
            userId,
            companyLeadId: lead?.id ?? null,
            firstName,
            lastName,
            fullName,
            email: recipient.email,
            emails: [recipient.email],
            emailVerified: false,
            emailSource: "bulk-import",
            position: recipient.name ? null : bulkContactPosition(recipient.email),
            sourceProvider: "bulk-import",
            sourceData: { bulkImport: true, domain: recipient.email.split("@")[1] ?? null } as Prisma.InputJsonValue,
            apiCreditsUsed: 0
          };
        }),
        skipDuplicates: true
      })
    : [];
  const createdByEmail = new Map(
    createdContacts.map((contact) => [(contact.email ?? "").toLowerCase(), contact])
  );
  // A racing duplicate may have been skipped; refetch anything still missing.
  const stillMissing = unique.filter(
    (recipient) => !existingByEmail.has(recipient.email) && !createdByEmail.has(recipient.email)
  );
  if (stillMissing.length > 0) {
    const refetched = await prisma.contact.findMany({
      where: { userId, email: { in: stillMissing.map((r) => r.email) } },
      include: { companyLead: true }
    });
    for (const contact of refetched) {
      existingByEmail.set((contact.email ?? "").toLowerCase(), contact);
    }
  }

  // Link pre-existing contacts that had no company to their resolved lead.
  const toLink = unique.filter((recipient) => {
    const contact = existingByEmail.get(recipient.email);
    return contact && !contact.companyLeadId && leadKeyByEmail.get(recipient.email);
  });
  await Promise.all(toLink.map(async (recipient) => {
    const contact = existingByEmail.get(recipient.email)!;
    const lead = leadByNormalizedKey.get(leadKeyByEmail.get(recipient.email)!);
    if (!lead) return;
    await prisma.contact.update({ where: { id: contact.id }, data: { companyLeadId: lead.id } });
    contact.companyLeadId = lead.id;
    (contact as { companyLead?: unknown }).companyLead = lead;
  }));

  return unique.flatMap((recipient) => {
    const existing = existingByEmail.get(recipient.email);
    if (existing) {
      const leadKey = leadKeyByEmail.get(recipient.email);
      const lead = leadKey ? leadByNormalizedKey.get(leadKey) : undefined;
      return [{
        ...existing,
        companyLead: existing.companyLead ?? (lead ? { ...lead, website: lead.website } : null)
      }];
    }
    const created = createdByEmail.get(recipient.email);
    if (!created) return [];
    const leadKey = leadKeyByEmail.get(recipient.email);
    const lead = leadKey ? leadByNormalizedKey.get(leadKey) : undefined;
    return [{ ...created, companyLead: lead ?? null }];
  });
}

/**
 * Create a new email campaign
 */
export async function createCampaign(input: CreateCampaignInput) {
  const bulkRecipients = input.bulkRecipients ?? [];
  let contacts: Array<any>;

  if (bulkRecipients.length > 0) {
    // Bulk email list: find-or-create contacts (and their companies) from the
    // pasted addresses. Multi-company campaigns are the point of this mode —
    // every recipient still gets their own personalized, editable email.
    contacts = await resolveBulkRecipients(input.userId, bulkRecipients);

    // Saved contacts picked alongside the list are merged in, deduped by id.
    if (input.contactIds.length > 0) {
      const selected = await prisma.contact.findMany({
        where: { id: { in: input.contactIds }, userId: input.userId },
        include: { companyLead: true }
      });
      if (selected.length !== input.contactIds.length) {
        throw new CampaignValidationError("Some contacts not found or don't belong to user");
      }
      const seenIds = new Set(contacts.map((contact) => contact.id));
      for (const contact of selected) {
        if (!seenIds.has(contact.id)) contacts.push(contact);
      }
    }

    if (contacts.length === 0) {
      throw new CampaignValidationError("Add at least one valid email address to send to.");
    }
    if (contacts.length > 1000) {
      throw new CampaignValidationError("A campaign can include at most 1,000 recipients. Split your list into smaller campaigns.");
    }
  } else {
    if (input.contactIds.length === 0) {
      throw new CampaignValidationError("Select at least one person, or paste a bulk email list.");
    }
    // Verify contacts belong to user
    contacts = await prisma.contact.findMany({
      where: {
        id: { in: input.contactIds },
        userId: input.userId,
      },
      include: { companyLead: true },
    });

    if (contacts.length !== input.contactIds.length) {
      throw new CampaignValidationError("Some contacts not found or don't belong to user");
    }

    // One campaign = one company. This keeps every email genuinely aligned to
    // the same company and makes the recipient list easy to reason about.
    const companyIds = [...new Set(contacts.map((contact) => contact.companyLeadId).filter(Boolean))];
    if (contacts.some((contact) => !contact.companyLeadId)) {
      throw new CampaignValidationError("Every person in a campaign must be linked to a company. Remove contacts without a company.");
    }
    if (companyIds.length !== 1) {
      throw new CampaignValidationError("A campaign can only include people from one company. Remove the contacts from other companies.");
    }
  }

  // Never start a campaign with addresses that permanently bounced. For a
  // pasted bulk list the bad rows are removed automatically; for hand-picked
  // contacts tell the user exactly which ones to remove.
  if (contacts.length > 0) {
    const contactEmails = contacts
      .map((contact) => (contact.email ?? "").trim().toLowerCase())
      .filter(Boolean);
    const suppressionRows = contactEmails.length > 0
      ? await prisma.emailSuppression.findMany({
          where: { userId: input.userId, email: { in: contactEmails } },
          select: { email: true }
        })
      : [];
    const suppressedEmails = new Set(suppressionRows.map((row) => row.email.toLowerCase()));
    for (const contact of contacts) {
      const email = (contact.email ?? "").trim().toLowerCase();
      if (!email) continue;
      const source = contact.sourceData && typeof contact.sourceData === "object" && !Array.isArray(contact.sourceData)
        ? contact.sourceData as Record<string, unknown>
        : {};
      const bounced = source.bouncedEmails && typeof source.bouncedEmails === "object" && !Array.isArray(source.bouncedEmails)
        ? source.bouncedEmails as Record<string, unknown>
        : {};
      if (bounced[email]) suppressedEmails.add(email);
    }
    if (suppressedEmails.size > 0) {
      const removed = contacts.filter((contact) => suppressedEmails.has((contact.email ?? "").trim().toLowerCase()));
      contacts = contacts.filter((contact) => !suppressedEmails.has((contact.email ?? "").trim().toLowerCase()));
      if (bulkRecipients.length === 0 || contacts.length === 0) {
        const addresses = removed
          .map((contact) => contact.email)
          .filter(Boolean)
          .slice(0, 5)
          .join(", ");
        throw new CampaignValidationError(
          `These recipients previously bounced and can't receive email${addresses ? `: ${addresses}` : ""}. Remove them before creating the campaign.`
        );
      }
    }
  }

  const resume = input.includeResume ? await prisma.resume.findUnique({ where: { userId: input.userId } }) : null;

  // Materialize every recipient's email up front. That gives the campaign an
  // editable per-person draft (exactly like the direct composer) rather than
  // an opaque template that only resolves at send time.
  const draftByContact = new Map((input.drafts ?? []).map((draft) => [draft.contactId, draft]));
  const followUpTemplate = input.followUpEnabled ? input.followUpTemplate?.trim() ?? "" : "";
  const draftRows: Array<{
    contactId: string;
    subject: string;
    body: string;
    metadata: Prisma.InputJsonValue;
  }> = [];

  for (const contact of contacts) {
    const provided = draftByContact.get(contact.id);
    const subject = provided?.subject?.trim()
      || await personalizeEmail(input.subject, contact, contact.companyLead, resume);
    const body = provided?.body?.trim()
      || await personalizeEmail(input.templateBody, contact, contact.companyLead, resume);
    const followUpBody = provided?.followUpBody?.trim()
      || (followUpTemplate
        ? await personalizeEmail(followUpTemplate, contact, contact.companyLead, resume)
        : "");
    const followUpSubject = provided?.followUpSubject?.trim()
      || (followUpBody ? `Re: ${subject}` : "");

    draftRows.push({
      contactId: contact.id,
      subject,
      body,
      metadata: {
        campaignDraft: true,
        includeResume: input.includeResume,
        resumeFileName: input.includeResume ? resume?.fileName ?? null : null,
        followUp: followUpBody
          ? { subject: followUpSubject, body: followUpBody }
          : null
      } as unknown as Prisma.InputJsonValue
    });
  }

  // Campaign, recipients and their editable emails are created together so a
  // failure can never leave a half-built campaign behind.
  return prisma.$transaction(async (tx) => {
    const campaign = await tx.campaign.create({
      data: {
        userId: input.userId,
        name: input.name,
        subject: input.subject,
        templateBody: input.templateBody,
        includeResume: input.includeResume,
        delayBetweenEmails: input.delayBetweenEmails || 300,
        followUpEnabled: input.followUpEnabled || false,
        followUpDays: input.followUpDays || 7,
        followUpTemplate: input.followUpTemplate,
        targetCount: contacts.length,
        status: "DRAFT",
      },
    });

    await tx.campaignContact.createMany({
      data: contacts.map(contact => ({
        campaignId: campaign.id,
        contactId: contact.id,
        status: "PENDING",
      })),
    });

    await tx.outreachMessage.createMany({
      data: draftRows.map(row => ({
        ...row,
        campaignId: campaign.id,
        status: "DRAFT" as const
      }))
    });

    return campaign;
  });
}

/**
 * Personalize email template with contact and company data
 */
export async function personalizeEmail(
  template: string,
  contact: any,
  companyLead: any | null,
  resume: any | null
): Promise<string> {
  let personalized = template;

  // Contact variables
  personalized = personalized.replace(/\{\{firstName\}\}/g, contact.firstName || "");
  personalized = personalized.replace(/\{\{lastName\}\}/g, contact.lastName || "");
  personalized = personalized.replace(/\{\{fullName\}\}/g, contact.fullName || "");
  personalized = personalized.replace(/\{\{position\}\}/g, contact.position || "");
  personalized = personalized.replace(/\{\{email\}\}/g, contact.email || "");

  // Company variables
  if (companyLead) {
    personalized = personalized.replace(/\{\{companyName\}\}/g, companyLead.name || "");
    personalized = personalized.replace(/\{\{companyWebsite\}\}/g, companyLead.website || "");
    personalized = personalized.replace(/\{\{companyIndustry\}\}/g, companyLead.industry || "");
    personalized = personalized.replace(/\{\{companyLocation\}\}/g, companyLead.location || "");
    personalized = personalized.replace(/\{\{companyDescription\}\}/g, companyLead.description || "");
  }

  // Resume variables
  if (resume) {
    const profile = (resume.profile ?? {}) as any;
    personalized = personalized.replace(/\{\{myName\}\}/g, profile.fullName || "");
    personalized = personalized.replace(/\{\{myHeadline\}\}/g, profile.headline || "");
    personalized = personalized.replace(/\{\{mySkills\}\}/g, profile.skills?.slice(0, 5).join(", ") || "");
    personalized = personalized.replace(/\{\{myExperience\}\}/g, profile.yearsExperience || "");
  }

  // Never leak a raw {{placeholder}} to a recipient when its value is
  // missing (e.g. no company lead or no resume on file).
  personalized = personalized.replace(
    /\{\{(firstName|lastName|fullName|position|email|companyName|companyWebsite|companyIndustry|companyLocation|companyDescription|myName|myHeadline|mySkills|myExperience)\}\}/g,
    ""
  );

  return personalized;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Turn a genuinely personal draft into a reusable campaign template: the
 * recipient's name becomes a variable, while every company-specific line,
 * proof point and resume-backed detail stays exactly as written.
 */
function templatizeForCampaign(text: string, firstName: string, fullName: string) {
  let out = text;
  const first = firstName.trim();
  const full = fullName.trim();
  if (full) out = out.replace(new RegExp(`\\b${escapeRegExp(full)}\\b`, "g"), "{{fullName}}");
  if (first) {
    out = out
      .replace(new RegExp(`\\bHi ${escapeRegExp(first)}\\b`, "gi"), "Hi {{firstName}}")
      .replace(new RegExp(`\\bHello ${escapeRegExp(first)}\\b`, "gi"), "Hello {{firstName}}")
      .replace(new RegExp(`\\bDear ${escapeRegExp(first)}\\b`, "gi"), "Dear {{firstName}}")
      .replace(new RegExp(`\\bThanks for your time, ${escapeRegExp(first)}\\b`, "g"), "Thanks for your time, {{firstName}}")
      .replace(new RegExp(`\\b${escapeRegExp(first)}\\b`, "g"), "{{firstName}}");
  }
  return out;
}

/**
 * Write one high-quality, company-aligned email using the same senior-editor
 * pipeline as the direct composer, then turn it into a campaign template.
 */
export async function generateCampaignTemplate(input: {
  userId: string;
  leadId: string;
  contactId: string;
  modelId?: string | null;
  recipientType?: string | null;
}) {
  const [lead, contact] = await Promise.all([
    prisma.companyLead.findFirst({
      where: { id: input.leadId, userId: input.userId },
      select: { id: true, name: true }
    }),
    prisma.contact.findFirst({
      where: { id: input.contactId, userId: input.userId, companyLeadId: input.leadId },
      select: { id: true, firstName: true, fullName: true }
    })
  ]);
  if (!lead) throw new Error("Company not found.");
  if (!contact) throw new Error("Contact not found for this company.");

  const modelId = await resolveEmailModelId(input.userId, input.leadId, input.modelId);
  const draft = await generateOutreachEmail({
    userId: input.userId,
    leadId: input.leadId,
    contactId: input.contactId,
    modelId,
    recipientType: input.recipientType || undefined
  });

  const firstName = contact.firstName?.trim() || contact.fullName.trim().split(/\s+/)[0] || "";
  return {
    modelId,
    companyName: lead.name,
    draft: {
      subject: templatizeForCampaign(draft.subject, firstName, contact.fullName),
      body: templatizeForCampaign(draft.body, firstName, contact.fullName),
      followUpSubject: templatizeForCampaign(draft.followUpSubject, firstName, contact.fullName),
      followUpBody: templatizeForCampaign(draft.followUpBody, firstName, contact.fullName)
    }
  };
}

/** Save a user-edited per-recipient campaign email. */
export async function saveRecipientDraft(input: {
  userId: string;
  campaignId: string;
  contactId: string;
  subject: string;
  body: string;
  followUpSubject?: string;
  followUpBody?: string;
}) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: input.campaignId, userId: input.userId },
    include: {
      contacts: {
        where: { contactId: input.contactId },
        select: { id: true }
      }
    }
  });
  if (!campaign) throw new Error("Campaign not found.");
  if (campaign.contacts.length === 0) throw new Error("This person is not part of the campaign.");
  if (campaign.status !== "DRAFT") {
    throw new Error("This campaign has already started. Emails can only be edited while it is a draft.");
  }

  const followUpBody = input.followUpBody?.trim() ?? "";
  const followUpSubject = input.followUpSubject?.trim() || (followUpBody ? `Re: ${input.subject.trim()}` : "");
  const resume = campaign.includeResume
    ? await prisma.resume.findUnique({ where: { userId: input.userId }, select: { fileName: true } })
    : null;
  const metadata = {
    campaignDraft: true,
    includeResume: campaign.includeResume,
    resumeFileName: resume?.fileName ?? null,
    followUp: followUpBody ? { subject: followUpSubject, body: followUpBody } : null
  } as unknown as Prisma.InputJsonValue;

  const existing = await prisma.outreachMessage.findFirst({
    where: {
      campaignId: campaign.id,
      contactId: input.contactId,
      status: { in: ["DRAFT", "APPROVED", "PENDING_APPROVAL"] }
    },
    orderBy: { createdAt: "desc" }
  });

  if (existing) {
    return prisma.outreachMessage.update({
      where: { id: existing.id },
      data: {
        subject: input.subject.trim(),
        body: input.body.trim(),
        status: "DRAFT",
        metadata
      }
    });
  }

  return prisma.outreachMessage.create({
    data: {
      campaignId: campaign.id,
      contactId: input.contactId,
      subject: input.subject.trim(),
      body: input.body.trim(),
      status: "DRAFT",
      metadata
    }
  });
}

/** Write a fresh, person-specific AI email for one campaign recipient. */
export async function generateRecipientDraft(input: {
  userId: string;
  campaignId: string;
  contactId: string;
  modelId?: string | null;
  recipientType?: string | null;
}) {
  const campaignContact = await prisma.campaignContact.findFirst({
    where: {
      campaignId: input.campaignId,
      contactId: input.contactId,
      campaign: { userId: input.userId }
    },
    include: {
      campaign: { select: { id: true, status: true, includeResume: true } },
      contact: { select: { id: true, companyLeadId: true } }
    }
  });
  if (!campaignContact) throw new Error("This person is not part of the campaign.");
  if (campaignContact.campaign.status !== "DRAFT") {
    throw new Error("This campaign has already started. Emails can only be edited while it is a draft.");
  }
  const leadId = campaignContact.contact.companyLeadId;
  if (!leadId) throw new Error("This person is not linked to a company.");

  const modelId = await resolveEmailModelId(input.userId, leadId, input.modelId);
  const draft = await generateOutreachEmail({
    userId: input.userId,
    leadId,
    contactId: input.contactId,
    modelId,
    recipientType: input.recipientType || undefined
  });

  const followUpBody = draft.followUpBody?.trim() ?? "";
  const followUpSubject = draft.followUpSubject?.trim() || `Re: ${draft.subject}`;
  const resume = campaignContact.campaign.includeResume
    ? await prisma.resume.findUnique({ where: { userId: input.userId }, select: { fileName: true } })
    : null;
  const metadata = {
    campaignDraft: true,
    modernized: true,
    includeResume: campaignContact.campaign.includeResume,
    resumeFileName: resume?.fileName ?? null,
    followUp: followUpBody ? { subject: followUpSubject, body: followUpBody } : null
  } as unknown as Prisma.InputJsonValue;

  const existing = await prisma.outreachMessage.findFirst({
    where: {
      campaignId: campaignContact.campaign.id,
      contactId: input.contactId,
      status: { in: ["DRAFT", "APPROVED", "PENDING_APPROVAL"] }
    },
    orderBy: { createdAt: "desc" }
  });

  if (existing) {
    await prisma.outreachMessage.update({
      where: { id: existing.id },
      data: { subject: draft.subject, body: draft.body, status: "DRAFT", metadata }
    });
  } else {
    await prisma.outreachMessage.create({
      data: {
        campaignId: campaignContact.campaign.id,
        contactId: input.contactId,
        subject: draft.subject,
        body: draft.body,
        status: "DRAFT",
        metadata
      }
    });
  }

  return { modelId, draft };
}

/**
 * Sent-email history grouped by company, then by person. Each row carries the
 * exact email body, the resume that went with it, and the follow-up state.
 */
export async function getSentOutreach(userId: string) {
  const messages = await prisma.outreachMessage.findMany({
    where: {
      contact: { userId },
      sentAt: { not: null }
    },
    orderBy: { sentAt: "desc" },
    include: {
      contact: {
        select: {
          id: true,
          fullName: true,
          email: true,
          emails: true,
          position: true,
          companyLead: {
            select: { id: true, name: true, website: true, industry: true }
          }
        }
      },
      campaign: { select: { id: true, name: true, status: true } },
      followUps: {
        orderBy: { scheduledFor: "asc" },
        select: {
          id: true,
          status: true,
          scheduledFor: true,
          sentAt: true,
          subject: true,
          body: true,
          cancelReason: true
        }
      }
    }
  });

  type SentMessage = {
    id: string;
    subject: string;
    body: string;
    status: string;
    sentAt: string;
    bodyIncludesSignature: boolean;
    recipientEmail: string | null;
    bounceReason: string | null;
    campaign: { id: string; name: string; status: string } | null;
    resumeAttached: boolean;
    resumeFileName: string | null;
    coverLetterAttached: boolean;
    followUp: {
      id: string;
      status: string;
      scheduledFor: string;
      sentAt: string | null;
      subject: string | null;
      body: string | null;
      cancelReason: string | null;
    } | null;
  };

  type SentContact = {
    id: string;
    fullName: string;
    email: string | null;
    emails: string[];
    position: string | null;
    messages: SentMessage[];
    lastSentAt: string;
  };

  type SentCompany = {
    id: string;
    name: string;
    website: string | null;
    industry: string | null;
    contacts: SentContact[];
    messageCount: number;
    lastSentAt: string;
  };

  const companies = new Map<string, SentCompany>();

  for (const message of messages) {
    const meta = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
      ? message.metadata as Record<string, unknown>
      : {};
    const company = message.contact.companyLead;
    const companyKey = company?.id ?? "unassigned";
    const sentAt = (message.sentAt ?? message.createdAt).toISOString();
    const followUpRecord = message.followUps[0] ?? null;

    let group = companies.get(companyKey);
    if (!group) {
      group = {
        id: companyKey,
        name: company?.name ?? "No company",
        website: company?.website ?? null,
        industry: company?.industry ?? null,
        contacts: [],
        messageCount: 0,
        lastSentAt: sentAt
      };
      companies.set(companyKey, group);
    }

    let contactGroup = group.contacts.find((entry) => entry.id === message.contact.id);
    if (!contactGroup) {
      contactGroup = {
        id: message.contact.id,
        fullName: message.contact.fullName,
        email: message.contact.email,
        emails: message.contact.emails ?? [],
        position: message.contact.position,
        messages: [],
        lastSentAt: sentAt
      };
      group.contacts.push(contactGroup);
    }

    contactGroup.messages.push({
      id: message.id,
      subject: message.subject,
      body: typeof meta.renderedBody === "string" && meta.renderedBody.trim()
        ? meta.renderedBody
        : message.body,
      status: message.status,
      sentAt,
      bodyIncludesSignature: typeof meta.renderedBody === "string" && Boolean(meta.renderedBody.trim()),
      recipientEmail: messageRecipientEmail(message.metadata, message.contact.email),
      bounceReason: message.status === "BOUNCED"
        ? (
            (typeof (meta.bounce as Record<string, unknown> | undefined)?.reason === "string"
              ? (meta.bounce as Record<string, unknown>).reason as string
              : null)
            ?? message.error
            ?? "Recipient address bounced"
          )
        : null,
      campaign: message.campaign
        ? { id: message.campaign.id, name: message.campaign.name, status: message.campaign.status }
        : null,
      resumeAttached: meta.resumeAttached === true
        || (meta.includeResume === true && typeof meta.resumeFileName === "string"),
      resumeFileName: typeof meta.resumeFileName === "string" ? meta.resumeFileName : null,
      coverLetterAttached: meta.coverLetterAttached === true,
      followUp: followUpRecord
        ? {
            id: followUpRecord.id,
            status: followUpRecord.status,
            scheduledFor: followUpRecord.scheduledFor.toISOString(),
            sentAt: followUpRecord.sentAt?.toISOString() ?? null,
            subject: followUpRecord.subject,
            body: followUpRecord.body,
            cancelReason: followUpRecord.cancelReason
          }
        : null
    });

    group.messageCount += 1;
    if (sentAt > group.lastSentAt) group.lastSentAt = sentAt;
    if (sentAt > contactGroup.lastSentAt) contactGroup.lastSentAt = sentAt;
  }

  const grouped = [...companies.values()].map((company) => ({
    ...company,
    contacts: company.contacts.sort((a, b) => b.lastSentAt.localeCompare(a.lastSentAt))
  }));
  grouped.sort((a, b) => b.lastSentAt.localeCompare(a.lastSentAt));

  return {
    companies: grouped,
    totals: {
      messages: messages.length,
      companies: grouped.length,
      people: grouped.reduce((sum, company) => sum + company.contacts.length, 0),
      resumes: messages.filter((message) => {
        const meta = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
          ? message.metadata as Record<string, unknown>
          : null;
        return Boolean(meta && (
          meta.resumeAttached === true ||
          (meta.includeResume === true && typeof meta.resumeFileName === "string")
        ));
      }).length,
      replies: messages.filter((message) => message.status === "REPLIED" || message.repliedAt).length
    }
  };
}

/**
 * Start a campaign (schedule all emails)
 */
export async function startCampaign(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    include: {
      contacts: {
        where: { status: "PENDING" },
        include: {
          contact: {
            include: {
              companyLead: true,
            },
          },
        },
      },
      messages: {
        where: { status: { in: ["DRAFT", "APPROVED", "PENDING_APPROVAL"] } },
        orderBy: { createdAt: "desc" }
      },
    },
  });

  if (!campaign) {
    throw new Error("Campaign not found");
  }

  if (campaign.status !== "DRAFT" && campaign.status !== "PAUSED") {
    throw new Error(`Cannot start campaign with status ${campaign.status}`);
  }

  // Check if user has connected email account
  const emailAccount = await prisma.emailAccount.findUnique({
    where: { userId, isActive: true },
  });

  if (!emailAccount) {
    throw new Error("No active email account connected");
  }

  // Get user's resume if campaign includes it
  let resume = null;
  if (campaign.includeResume) {
    resume = await prisma.resume.findUnique({
      where: { userId },
    });
  }

  // Recipient emails are created up front so they can be reviewed/edited per
  // person. Reuse those drafts; fall back to the template for older campaigns.
  const draftByContact = new Map<string, typeof campaign.messages[number]>();
  for (const message of campaign.messages) {
    if (!draftByContact.has(message.contactId)) draftByContact.set(message.contactId, message);
  }

  // Schedule emails with delays
  const now = new Date();
  const delayMs = campaign.delayBetweenEmails * 1000;

  for (let i = 0; i < campaign.contacts.length; i++) {
    const campaignContact = campaign.contacts[i]!;
    const scheduledFor = new Date(now.getTime() + (i * delayMs));
    const draft = draftByContact.get(campaignContact.contact.id);

    if (draft) {
      const existingMeta = draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata)
        ? draft.metadata as Record<string, unknown>
        : {};
      await prisma.outreachMessage.update({
        where: { id: draft.id },
        data: {
          status: "SCHEDULED",
          metadata: {
            ...existingMeta,
            includeResume: campaign.includeResume,
            resumeFileName: campaign.includeResume ? resume?.fileName ?? null : null
          } as unknown as Prisma.InputJsonValue
        }
      });
    } else {
      // Personalize email body
      const personalizedBody = await personalizeEmail(
        campaign.templateBody,
        campaignContact.contact,
        campaignContact.contact.companyLead,
        resume
      );

      // Personalize subject
      const personalizedSubject = await personalizeEmail(
        campaign.subject,
        campaignContact.contact,
        campaignContact.contact.companyLead,
        resume
      );

      // Create outreach message
      await prisma.outreachMessage.create({
        data: {
          campaignId: campaign.id,
          contactId: campaignContact.contact.id,
          subject: personalizedSubject,
          body: personalizedBody,
          status: "SCHEDULED",
          metadata: {
            includeResume: campaign.includeResume,
            resumeFileName: resume?.fileName,
          },
        },
      });
    }

    // Update campaign contact
    await prisma.campaignContact.update({
      where: { id: campaignContact.id },
      data: {
        status: "SCHEDULED",
        scheduledFor,
      },
    });
  }

  // Update campaign status
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status: "RUNNING",
      startedAt: now,
    },
  });

  return campaign;
}

/**
 * Process scheduled emails (call this from a background job)
 */
export async function processScheduledEmails() {
  const now = new Date();

  // Get all scheduled messages that are due
  const dueMessages = await prisma.outreachMessage.findMany({
    where: {
      status: "SCHEDULED",
      campaign: {
        status: "RUNNING",
      },
    },
    include: {
      contact: {
        include: {
          user: {
            include: {
              emailAccount: true,
              resume: true,
            },
          },
        },
      },
      campaign: true,
    },
    take: 10, // Process in batches
  });

  for (const message of dueMessages) {
    try {
      await sendOutreachMessage(message.id);
    } catch (error) {
      console.error(`Failed to send message ${message.id}:`, error);

      // Only mark FAILED if the row is still SCHEDULED. If a concurrent
      // run claimed it (SENDING) or already sent it, never overwrite that
      // state from this stale snapshot.
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      const failed = await prisma.outreachMessage.updateMany({
        where: { id: message.id, status: "SCHEDULED" },
        data: {
          status: "FAILED",
          error: errorMessage,
        },
      });

      if (message.campaignId) {
        if (failed.count === 1) {
          // Failure happened before sendOutreachMessage could claim/update
          // the message (e.g. no active Gmail account), so settle the
          // campaign recipient here too.
          await prisma.campaignContact.updateMany({
            where: {
              campaignId: message.campaignId,
              contactId: message.contactId,
              status: { in: ["PENDING", "SCHEDULED"] },
            },
            data: { status: "FAILED", error: errorMessage },
          });
        }
        // Errors inside sendOutreachMessage already settle the contact and
        // check completion; this covers failures thrown before that point
        // as well as blocked-address bounces.
        await maybeCompleteCampaign(message.campaignId);
      }
    }
  }
}

/**
 * Send a single outreach message
 */
export async function sendOutreachMessage(messageId: string) {
  const message = await prisma.outreachMessage.findUnique({
    where: { id: messageId },
    include: {
      contact: {
        include: {
          companyLead: true,
          user: {
            include: {
              emailAccount: true,
              resume: true,
            },
          },
        },
      },
      campaign: true,
    },
  });

  if (!message) {
    throw new Error("Message not found");
  }

  if (message.status !== "SCHEDULED" && message.status !== "APPROVED" && message.status !== "PENDING_APPROVAL") {
    throw new Error(`Cannot send message with status ${message.status}`);
  }

  if (!message.contact.email) {
    throw new Error("Contact has no email address");
  }

  const emailAccount = message.contact.user.emailAccount;
  if (!emailAccount || !emailAccount.isActive) {
    throw new Error("No active email account");
  }

  const userId = message.contact.userId;
  let recipientEmail: string;
  try {
    recipientEmail = await assertRecipientAllowed({
      userId,
      email: message.contact.email,
      contact: message.contact
    });
  } catch (error) {
    if (error instanceof BounceBlockedError) {
      // This address previously bounced (possibly on another message). Do
      // not hand it to Gmail again — mark the campaign recipient bounced and
      // cancel any pending follow-up.
      const blockedAt = new Date();
      const blockedMeta = {
        ...(message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
          ? message.metadata as Record<string, unknown>
          : {}),
        recipientEmail: error.email,
        bounceReason: error.reason,
        bounce: {
          recipientEmail: error.email,
          reason: error.reason,
          detectedAt: blockedAt.toISOString(),
          source: "suppression"
        }
      };
      await prisma.outreachMessage.updateMany({
        where: { id: messageId, status: { in: ["SCHEDULED", "APPROVED", "PENDING_APPROVAL"] } },
        data: {
          status: "BOUNCED",
          error: error.reason,
          metadata: blockedMeta as unknown as Prisma.InputJsonValue
        }
      }).catch(() => undefined);
      if (message.campaignId) {
        const campaignContact = await prisma.campaignContact.updateMany({
          where: {
            campaignId: message.campaignId,
            contactId: message.contactId,
            status: { notIn: ["BOUNCED", "REPLIED"] }
          },
          data: { status: "BOUNCED", bouncedAt: blockedAt, error: error.reason }
        });
        if (campaignContact.count > 0) {
          await prisma.campaign.update({
            where: { id: message.campaignId },
            data: { bounceCount: { increment: campaignContact.count } }
          }).catch(() => undefined);
          void bumpCacheVersion("campaigns", userId);
        }
      }
      await prisma.followUp.updateMany({
        where: { messageId, status: { in: ["PENDING", "SCHEDULED"] } },
        data: {
          status: "SKIPPED",
          cancelReason: bounceFollowUpCancelReason(error.email),
          cancelledAt: blockedAt
        }
      }).catch(() => undefined);
      if (message.campaignId) {
        await maybeCompleteCampaign(message.campaignId).catch(() => undefined);
      }
      void bumpCacheVersion("inbox-activity", userId);
      void bumpCacheVersion("leads", userId);
      void bumpCacheVersion("contacts", userId);
    }
    throw error;
  }

  // Atomically claim the message before doing any sending work, so two
  // concurrent runs (scheduler overlap or a BullMQ retry) can never send
  // the same email — and therefore never schedule two follow-ups — twice.
  const claimed = await prisma.outreachMessage.updateMany({
    where: {
      id: messageId,
      status: { in: ["SCHEDULED", "APPROVED", "PENDING_APPROVAL"] },
    },
    data: { status: "SENDING" },
  });
  if (claimed.count === 0) {
    throw new Error("This message is already being sent or has already been sent.");
  }

  // Claimed as SENDING from here on: every failure must settle the row
  // (and campaign recipient) instead of leaving it stuck in flight.
  let credentials: GmailCredentials;
  let rendered: ReturnType<typeof renderPlainTextEmail>;
  let emailMessage: EmailMessage;
  let resumeAttached = false;
  let attachedResumeFileName: string | null = null;
  try {
    // Prepare Gmail credentials, refreshing the access token when needed
    credentials = await getFreshGmailCredentials(emailAccount);

    const profile = message.contact.user.resume?.profile as ResumeProfile | null | undefined;
    const contactInfo = profile ? extractResumeContact(profile, message.contact.user.resume?.chunks) : null;
    // Plain text only, like a hand-typed email — no HTML part, no styling.
    rendered = renderPlainTextEmail({
      body: message.body,
      signature: {
        name: profile?.fullName ?? message.contact.user.name,
        role: contactInfo?.currentRole || profile?.headline || profile?.roles?.[0] || null,
        email: contactInfo?.email || emailAccount.email,
        phone: contactInfo?.phone || null,
        links: contactInfo
          ? resumeSignatureLinks(contactInfo.links)
          : []
      }
    });

    // Prepare email message
    emailMessage = {
      to: recipientEmail,
      subject: message.subject,
      body: rendered.text,
    };

    // Add the original resume attachment if requested. Never silently
    // downgrade to converted text or send without a requested attachment.
    if (message.metadata && (message.metadata as any).includeResume) {
      const attachment = message.contact.user.resume
        ? await readResumeAttachment(message.contact.user.resume)
        : null;
      if (!attachment) {
        throw new Error("Upload your resume in Settings before sending emails with a resume attached.");
      }
      emailMessage.attachments = [attachment];
      resumeAttached = true;
      attachedResumeFileName = attachment.filename;
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    await prisma.outreachMessage.updateMany({
      where: { id: messageId, status: "SENDING" },
      data: { status: "FAILED", error: errorMessage },
    }).catch(() => undefined);
    if (message.campaignId) {
      await prisma.campaignContact.updateMany({
        where: {
          campaignId: message.campaignId,
          contactId: message.contactId,
          status: { in: ["PENDING", "SCHEDULED"] },
        },
        data: { status: "FAILED", error: errorMessage },
      }).catch(() => undefined);
      await maybeCompleteCampaign(message.campaignId).catch(() => undefined);
    }
    throw error;
  }

  try {
    // Send via Gmail
    const result = await sendGmailMessage(credentials, emailMessage);

    // Update message with sent status
    await prisma.outreachMessage.update({
      where: { id: messageId },
      data: {
        status: "SENT",
        messageId: result.messageId,
        threadId: result.threadId,
        sentAt: new Date(),
        metadata: {
          ...(message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
            ? message.metadata as Record<string, unknown>
            : {}),
          recipientEmail,
          renderedBody: rendered.text,
          resumeAttached,
          resumeFileName: resumeAttached ? attachedResumeFileName : null
        } as unknown as Prisma.InputJsonValue
      },
    });

    // Update campaign contact
    const campaignContact = message.campaignId ? await prisma.campaignContact.findFirst({
      where: {
        campaignId: message.campaignId,
        contactId: message.contactId,
      },
    }) : null;

    if (campaignContact) {
      await prisma.campaignContact.update({
        where: { id: campaignContact.id },
        data: {
          status: "SENT",
          sentAt: new Date(),
        },
      });
    }

    // Update campaign stats
    if (message.campaignId) {
      await prisma.campaign.update({
        where: { id: message.campaignId },
        data: {
          sentCount: { increment: 1 },
        },
      });
      // Settle the campaign as COMPLETED once the final recipient has sent.
      await maybeCompleteCampaign(message.campaignId).catch(() => undefined);
    }

    // Schedule the single follow-up if enabled. A per-recipient follow-up
    // (written with their email) wins; otherwise the campaign template is
    // filled per person/company exactly like the first email.
    const messageMeta = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata)
      ? message.metadata as Record<string, unknown>
      : {};
    const perPersonFollowUp = messageMeta.followUp && typeof messageMeta.followUp === "object"
      ? messageMeta.followUp as { subject?: unknown; body?: unknown }
      : null;
    const perPersonBody = typeof perPersonFollowUp?.body === "string" ? perPersonFollowUp.body.trim() : "";
    if (message.campaign?.followUpEnabled && (perPersonBody || message.campaign.followUpTemplate)) {
      const followUpDate = new Date();
      followUpDate.setDate(followUpDate.getDate() + (message.campaign.followUpDays || 7));

      const personalizedFollowUp = await personalizeEmail(
        perPersonBody || message.campaign.followUpTemplate || "",
        message.contact,
        message.contact.companyLead,
        message.contact.user.resume
      );

      const perPersonSubject = typeof perPersonFollowUp?.subject === "string" ? perPersonFollowUp.subject.trim() : "";

      await scheduleFollowUpOnce({
        messageId: message.id,
        scheduledFor: followUpDate,
        subject: normalizeFollowUpSubject(perPersonSubject, message.subject),
        body: personalizedFollowUp,
        originalBody: message.body,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    // Update message with error — but never overwrite a message that was
    // already sent (e.g. if follow-up scheduling threw afterwards).
    const failed = await prisma.outreachMessage.updateMany({
      where: {
        id: messageId,
        status: { notIn: ["SENT", "DELIVERED", "OPENED", "REPLIED", "BOUNCED"] },
      },
      data: {
        status: "FAILED",
        error: errorMessage,
      },
    }).catch(() => ({ count: 0 }));

    if (message.campaignId && failed.count > 0) {
      await prisma.campaignContact.updateMany({
        where: {
          campaignId: message.campaignId,
          contactId: message.contactId,
          status: { in: ["PENDING", "SCHEDULED"] },
        },
        data: { status: "FAILED", error: errorMessage },
      }).catch(() => undefined);
    }
    if (message.campaignId) {
      await maybeCompleteCampaign(message.campaignId).catch(() => undefined);
    }

    throw error;
  }
}

/**
 * Get campaign statistics
 */
export async function getCampaignStats(campaignId: string): Promise<CampaignStats> {
  const stats = await prisma.campaignContact.groupBy({
    by: ["status"],
    where: { campaignId },
    _count: true,
  });

  const targetCount = stats.reduce((sum, s) => sum + s._count, 0);
  const sentCount = stats.find(s => s.status === "SENT")?._count || 0;
  const pendingCount = stats.find(s => s.status === "PENDING" || s.status === "SCHEDULED")?._count || 0;
  const replyCount = stats.find(s => s.status === "REPLIED")?._count || 0;
  const bounceCount = stats.find(s => s.status === "BOUNCED")?._count || 0;

  return {
    targetCount,
    sentCount,
    pendingCount,
    replyCount,
    bounceCount,
    openRate: sentCount > 0 ? 0 : 0, // Need email tracking for this
    replyRate: sentCount > 0 ? (replyCount / sentCount) * 100 : 0,
  };
}

/**
 * Pause a running campaign
 */
export async function pauseCampaign(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });

  if (!campaign) {
    throw new Error("Campaign not found");
  }

  if (campaign.status !== "RUNNING") {
    throw new Error("Campaign is not running");
  }

  await prisma.campaign.update({
    where: { id: campaignId },
    data: { status: "PAUSED" },
  });
}

/**
 * Cancel a campaign
 */
export async function cancelCampaign(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });

  if (!campaign) {
    throw new Error("Campaign not found");
  }

  // Cancel all pending follow-ups (PENDING, plus SCHEDULED rows a worker
  // may have just claimed but not sent yet)
  await prisma.followUp.updateMany({
    where: {
      message: {
        campaignId,
      },
      status: { in: ["PENDING", "SCHEDULED"] },
    },
    data: {
      status: "CANCELLED",
      cancelReason: "Campaign cancelled",
      cancelledAt: new Date(),
    },
  });

  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status: "CANCELLED",
      completedAt: new Date(),
    },
  });
}

/**
 * Early reply sweep: a follow-up that isn't due yet is cancelled as soon
 * as the recipient replies — not only when its due time arrives — so its
 * status in Sent/activity is truthful and it can never fire afterwards.
 * Bounded to the 200 soonest-due pending rows per run (the worker ticks
 * every 10 minutes); atomic status flips avoid racing the due processor
 * or a manual cancel. All recipients for an account are checked in a few
 * OR'd Gmail searches instead of one thread + search per follow-up, which
 * previously exhausted Gmail's per-user per-minute quota.
 */
async function cancelRepliedPendingFollowUps(now: Date) {
  const pending = await prisma.followUp.findMany({
    where: { status: "PENDING", scheduledFor: { gt: now } },
    include: {
      message: {
        include: {
          contact: {
            include: {
              user: { include: { emailAccount: true } }
            }
          }
        }
      }
    },
    orderBy: { scheduledFor: "asc" },
    take: 200
  });

  type PendingCheck = {
    followUpId: string;
    messageId: string;
    userId: string;
    recipientEmail: string;
    since: Date;
  };
  const checksByAccount = new Map<string, {
    credentialsPromise: Promise<GmailCredentials>;
    items: PendingCheck[];
  }>();

  for (const followUp of pending) {
    try {
      const account = followUp.message.contact.user.emailAccount;
      if (!account?.isActive) continue;
      const recipientEmail = messageRecipientEmail(followUp.message.metadata, followUp.message.contact.email);
      if (!recipientEmail) continue;

      // A bounced message or suppressed address never receives a follow-up —
      // cancel it early even if the bounce was recorded against another
      // message or its state was changed after this sweep loaded rows.
      if (followUp.message.status === "BOUNCED") {
        const cancelled = await prisma.followUp.updateMany({
          where: { id: followUp.id, status: "PENDING" },
          data: {
            status: "SKIPPED",
            cancelReason: bounceFollowUpCancelReason(recipientEmail),
            cancelledAt: now
          }
        });
        if (cancelled.count > 0) {
          void bumpCacheVersion("inbox-activity", followUp.message.contact.userId);
        }
        continue;
      }
      const suppression = await findEmailSuppression(followUp.message.contact.userId, recipientEmail);
      if (suppression) {
        const cancelled = await prisma.followUp.updateMany({
          where: { id: followUp.id, status: "PENDING" },
          data: {
            status: "SKIPPED",
            cancelReason: bounceFollowUpCancelReason(recipientEmail),
            cancelledAt: now
          }
        });
        if (cancelled.count > 0) {
          void bumpCacheVersion("inbox-activity", followUp.message.contact.userId);
        }
        continue;
      }

      const cacheKey = account.email;
      let group = checksByAccount.get(cacheKey);
      if (!group) {
        group = {
          credentialsPromise: getFreshGmailCredentials(account),
          items: []
        };
        checksByAccount.set(cacheKey, group);
      }
      group.items.push({
        followUpId: followUp.id,
        messageId: followUp.messageId,
        userId: followUp.message.contact.userId,
        recipientEmail,
        since: followUp.message.sentAt ?? followUp.message.createdAt
      });
    } catch (error) {
      console.error(`Early reply sweep failed for follow-up ${followUp.id}:`, error);
    }
  }

  for (const group of checksByAccount.values()) {
    if (group.items.length === 0) continue;
    try {
      const credentials = await group.credentialsPromise;
      const matches = await findInboxRepliesBySender(
        credentials,
        group.items.map((item) => ({ email: item.recipientEmail, since: item.since }))
      );
      if (matches.length === 0) continue;
      const matchesBySender = new Map<string, InboxReplyMatch[]>();
      for (const match of matches) {
        const existing = matchesBySender.get(match.senderEmail) ?? [];
        existing.push(match);
        matchesBySender.set(match.senderEmail, existing);
      }
      for (const item of group.items) {
        try {
          const match = (matchesBySender.get(item.recipientEmail.trim().toLowerCase()) ?? [])
            .find((entry) => entry.receivedAt.getTime() >= item.since.getTime() - 60_000);
          if (!match) continue;
          const cancelled = await prisma.followUp.updateMany({
            where: { id: item.followUpId, status: "PENDING" },
            data: {
              status: "SKIPPED",
              cancelReason: "Reply detected — follow-up cancelled before it was due",
              cancelledAt: now
            }
          });
          if (cancelled.count > 0) {
            await prisma.outreachMessage.updateMany({
              where: { id: item.messageId, status: { notIn: ["REPLIED", "BOUNCED"] } },
              data: { status: "REPLIED", repliedAt: match.receivedAt }
            });
            void bumpCacheVersion("inbox-activity", item.userId);
          }
        } catch (error) {
          console.error(`Early reply sweep failed for follow-up ${item.followUpId}:`, error);
        }
      }
    } catch (error) {
      // Fail open: if Gmail is rate-limiting or unreachable, the due-time
      // check still guards delivery before any follow-up is sent.
      console.warn(
        `Early reply sweep failed for ${group.items.length} follow-up(s):`,
        error instanceof Error ? error.message : error
      );
    }
  }
}

/**
 * Process due follow-ups
 */
export async function processFollowUps(options?: { onlyFollowUpId?: string }) {
  const now = new Date();
  // The worker's periodic sweep checks pending rows for replies early.
  // A manual "send now" targets one row and does the reply check during
  // its own send path below, so it skips the broad sweep.
  if (!options?.onlyFollowUpId) {
    await cancelRepliedPendingFollowUps(now);
  }
  // A row stuck in SCHEDULED (claimed) for over 15 minutes means the
  // claiming run died mid-send; it may be claimed again. Fresh claims
  // are never touched, so a live sender is never duplicated.
  const staleClaimBefore = new Date(now.getTime() - 15 * 60 * 1000);

  const dueFollowUps = await prisma.followUp.findMany({
    where: options?.onlyFollowUpId
      ? {
          id: options.onlyFollowUpId,
          scheduledFor: { lte: now },
          OR: [
            { status: "PENDING" },
            { status: "SCHEDULED", updatedAt: { lt: staleClaimBefore } },
          ],
        }
      : {
          scheduledFor: { lte: now },
          OR: [
            { status: "PENDING" },
            { status: "SCHEDULED", updatedAt: { lt: staleClaimBefore } },
          ],
        },
    include: {
      message: {
        include: {
          contact: {
            include: {
              companyLead: true,
              user: {
                include: {
                  emailAccount: true,
                  resume: true,
                },
              },
            },
          },
        },
      },
    },
    orderBy: { scheduledFor: "asc" },
    take: 10,
  });

  for (const followUp of dueFollowUps) {
    try {
      // Atomically claim this follow-up before any other work. Two
      // overlapping runs (scheduler tick + retry/manual trigger) fetch
      // the same PENDING rows, but only the run that flips the status
      // proceeds — the other sees count 0 and skips. This is what makes
      // the automatic send happen exactly once.
      // Include scheduledFor so a follow-up rescheduled to the future
      // while this run was preparing to claim it is never sent early.
      const claimed = await prisma.followUp.updateMany({
        where: { id: followUp.id, status: followUp.status, scheduledFor: { lte: now } },
        data: { status: "SCHEDULED", updatedAt: new Date() },
      });
      if (claimed.count === 0) {
        continue;
      }

      const skip = (cancelReason: string) =>
        prisma.followUp.update({
          where: { id: followUp.id },
          data: { status: "SKIPPED", cancelReason },
        });

      const emailAccount = followUp.message.contact.user.emailAccount;
      if (!emailAccount || !emailAccount.isActive) {
        await skip("No active email account");
        continue;
      }

      // Multi-address sends pin their exact recipient on the message; the
      // follow-up must go to that same address, not whichever address is
      // primary by the time it fires.
      const recipientEmail = messageRecipientEmail(followUp.message.metadata, followUp.message.contact.email);
      if (!recipientEmail) {
        await skip("Contact has no email address");
        continue;
      }

      // Never send a follow-up to an address that bounced.
      if (followUp.message.status === "BOUNCED") {
        await skip(bounceFollowUpCancelReason(recipientEmail));
        continue;
      }
      const suppression = await findEmailSuppression(followUp.message.contact.userId, recipientEmail);
      if (suppression) {
        await skip(bounceFollowUpCancelReason(recipientEmail));
        continue;
      }

      const credentials = await getFreshGmailCredentials(emailAccount);
      const sentAtMs = (followUp.message.sentAt ?? followUp.message.createdAt).getTime();

      // One full conversation read covers both bounce notifications and
      // replies in this thread or a brand-new inbox thread. Reuse it instead
      // of running a second thread + search pass for hasRecipientReplied.
      let threadMessages: Awaited<ReturnType<typeof fetchThreadConversation>> | null = null;
      try {
        threadMessages = await fetchThreadConversation(credentials, {
          accountEmail: emailAccount.email,
          threadId: followUp.message.threadId,
          originalMessageId: followUp.message.messageId,
          recipientEmail,
          since: followUp.message.sentAt ?? followUp.message.createdAt
        });
        const bounceMessage = threadMessages.find((item) =>
          item.isBounce
          && item.bounce
          && item.bounce.permanent
          && new Date(item.receivedAt).getTime() >= sentAtMs - 60_000
        );
        if (bounceMessage?.bounce) {
          await applyBounceToMessage({
            userId: followUp.message.contact.userId,
            messageId: followUp.messageId,
            bounce: bounceMessage.bounce,
            recipientEmail,
            bounceReceivedAt: new Date(bounceMessage.receivedAt),
            sourceGmailMessageId: bounceMessage.id
          });
          await skip(bounceFollowUpCancelReason(recipientEmail));
          continue;
        }
      } catch (error) {
        console.warn(
          `Follow-up bounce check failed for ${followUp.id}:`,
          error instanceof Error ? error.message : error
        );
      }

      // Never follow up if the person already replied — in this thread or
      // in a brand-new one (vacation/automated mail doesn't count).
      const reply = threadMessages?.find((item) =>
        !item.isFromMe
        && !item.isBounce
        && !item.isAutomated
        && new Date(item.receivedAt).getTime() >= sentAtMs - 60_000
      );
      if (reply) {
        await prisma.$transaction([
          prisma.followUp.update({
            where: { id: followUp.id },
            data: { status: "SKIPPED", cancelReason: "Reply detected — follow-up cancelled" }
          }),
          prisma.outreachMessage.update({
            where: { id: followUp.messageId },
            data: { status: "REPLIED", repliedAt: new Date(reply.receivedAt) }
          })
        ]);
        void bumpCacheVersion("inbox-activity", followUp.message.contact.userId);
        continue;
      }

      const profile = followUp.message.contact.user.resume?.profile as ResumeProfile | null | undefined;

      // Fill any remaining {{placeholders}} for this exact person/company
      // at send time as well (covers rows scheduled before per-person
      // filling existed), then strip resume/link lines so the follow-up
      // is only the short nudge about the original ask.
      const personalizedBody = sanitizeFollowUpBody(
        await personalizeEmail(
          followUp.body || "",
          followUp.message.contact,
          followUp.message.contact.companyLead,
          followUp.message.contact.user.resume
        )
      );
      if (!personalizedBody) {
        await skip("Follow-up is empty after removing resume/link lines");
        continue;
      }
      if (normalizeForComparison(personalizedBody) === normalizeForComparison(followUp.message.body || "")) {
        await skip("Follow-up body is identical to the original email");
        continue;
      }

      const personalizedSubject = (
        await personalizeEmail(
          followUp.subject || `Re: ${followUp.message.subject}`,
          followUp.message.contact,
          followUp.message.contact.companyLead,
          followUp.message.contact.user.resume
        )
      ).replace(/\s+/g, " ").trim();

      // No links or contact lines in a follow-up signature: it is just the
      // short nudge plus the sender's name/current role, exactly as typed.
      const rendered = renderPlainTextEmail({
        body: personalizedBody,
        signature: {
          name: profile?.fullName ?? followUp.message.contact.user.name,
          role: profile?.currentRole || profile?.headline || profile?.roles?.[0] || null,
          email: null,
          phone: null,
          links: []
        }
      });

      // No attachments and no HTML — a follow-up never carries the resume.
      const emailMessage: EmailMessage = {
        to: recipientEmail,
        subject: personalizedSubject || `Re: ${followUp.message.subject}`,
        body: rendered.text,
        threadId: followUp.message.threadId || undefined,
      };

      // Last-second re-check: a manual cancel (or the early reply sweep)
      // may have landed while this run was preparing the message. Never
      // send over a cancelled follow-up.
      const currentStatus = await prisma.followUp.findUnique({
        where: { id: followUp.id },
        select: { status: true }
      });
      if (!currentStatus || currentStatus.status === "CANCELLED" || currentStatus.status === "SKIPPED") {
        continue;
      }
      // A bounce discovered while we were preparing this send must also win.
      const currentMessage = await prisma.outreachMessage.findUnique({
        where: { id: followUp.messageId },
        select: { status: true }
      });
      if (currentMessage?.status === "BOUNCED") {
        await skip(bounceFollowUpCancelReason(recipientEmail));
        continue;
      }
      const lateSuppression = await findEmailSuppression(followUp.message.contact.userId, recipientEmail);
      if (lateSuppression) {
        await skip(bounceFollowUpCancelReason(recipientEmail));
        continue;
      }

      await sendGmailMessage(credentials, emailMessage);

      await prisma.followUp.updateMany({
        where: { id: followUp.id, status: "SCHEDULED" },
        data: {
          status: "SENT",
          sentAt: new Date(),
        },
      });
      void bumpCacheVersion("inbox-activity", followUp.message.contact.userId);
    } catch (error) {
      console.error(`Failed to send follow-up ${followUp.id}:`, error);

      // Mark SKIPPED rather than leaving the row claimable: if Gmail
      // accepted the message before the error surfaced, retrying could
      // deliver a duplicate. Exactly-once takes priority over retrying
      // a follow-up.
      await prisma.followUp.updateMany({
        where: { id: followUp.id, status: "SCHEDULED" },
        data: {
          status: "SKIPPED",
          cancelReason: error instanceof Error ? error.message : "Unknown error",
        },
      }).catch((updateError) => {
        console.error(`Failed to mark follow-up ${followUp.id} as skipped:`, updateError);
      });
      void bumpCacheVersion("inbox-activity", followUp.message.contact.userId);
    }
  }
}
