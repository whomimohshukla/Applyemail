import type { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { bumpCacheVersion, cacheGetJson, cacheSetJson } from "./cache.service.js";
import {
  findBounceMessages,
  isGmailReconnectRequired,
  refreshGmailToken,
  type GmailCredentials
} from "./gmail.service.js";
import {
  isValidEmailAddress,
  normalizeEmailAddress,
  type ParsedBounce
} from "./bounce-parser.js";
import { messageRecipientEmail } from "./followup.service.js";
import { maybeCompleteCampaign } from "./campaign-status.service.js";

/**
 * Bounce handling shared by every phase of the product:
 * - Gmail inbox sync / background worker scans find mailer-daemon bounces.
 * - A bounce marks the OutreachMessage BOUNCED, the CampaignContact BOUNCED,
 *   updates Campaign.bounceCount, cancels pending follow-ups and records the
 *   address in EmailSuppression.
 * - Every send path (direct, campaign, quick send, replies, follow-ups) checks
 *   EmailSuppression before sending, so a bounced address can never be mailed
 *   again unless the suppression is explicitly removed in the database.
 */

type AccountRecord = {
  id: string;
  userId?: string;
  email: string;
  isActive: boolean;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiry: Date | null;
};

type BounceCandidate = {
  id: string;
  campaignId: string | null;
  contactId: string;
  threadId: string | null;
  messageId: string | null;
  sentAt: Date | null;
  status: string;
  metadata: Prisma.JsonValue | null;
  contact: {
    id: string;
    email: string | null;
    emails: string[];
  };
};

export type EmailSuppressionInfo = {
  email: string;
  reason: string;
  code: string | null;
  bouncedAt: Date;
  sourceMessageId: string | null;
  sourceGmailMessageId: string | null;
  metadata: unknown;
};

export class BounceBlockedError extends Error {
  constructor(
    public readonly email: string,
    public readonly reason: string,
    message = `${email} previously bounced and can't receive email${reason ? ` (${reason})` : ""}. Use a different address or update this contact before sending.`
  ) {
    super(message);
    this.name = "BounceBlockedError";
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function isoDate(value: unknown, fallback: Date): string {
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return fallback.toISOString();
}

export function bounceFollowUpCancelReason(email?: string | null): string {
  const address = email ? normalizeEmailAddress(email) : "";
  return address
    ? `Recipient address bounced (${address}) — follow-up cancelled`
    : "Recipient address bounced — follow-up cancelled";
}

function contactBounceInfo(contact: {
  email?: string | null;
  emails?: string[] | null;
  sourceData?: unknown;
} | null | undefined, email: string): { reason: string; bouncedAt?: string; code?: string | null } | null {
  if (!contact) return null;
  const source = asRecord(contact.sourceData);
  const bounced = asRecord(source.bouncedEmails);
  const hit = bounced[email];
  if (hit) {
    const info = asRecord(hit);
    return {
      reason: typeof info.reason === "string" && info.reason.trim()
        ? info.reason
        : "Recipient address bounced",
      bouncedAt: typeof info.bouncedAt === "string" ? info.bouncedAt : undefined,
      code: typeof info.code === "string" ? info.code : null
    };
  }
  // Legacy single-address record.
  const legacy = asRecord(source.bounce);
  if (
    Object.keys(legacy).length > 0
    && normalizeEmailAddress(typeof legacy.recipientEmail === "string" ? legacy.recipientEmail : contact.email ?? "") === email
  ) {
    return {
      reason: typeof legacy.reason === "string" && legacy.reason.trim() ? legacy.reason : "Recipient address bounced",
      bouncedAt: typeof legacy.bouncedAt === "string" ? legacy.bouncedAt : undefined,
      code: typeof legacy.code === "string" ? legacy.code : null
    };
  }
  return null;
}

/**
 * Look up a remembered bounce for an address. Checks the suppression table
 * first and falls back to the BOUNCED message record so an address is still
 * blocked even if only the message was updated.
 */
export async function findEmailSuppression(userId: string, emailInput: string): Promise<EmailSuppressionInfo | null> {
  const email = normalizeEmailAddress(emailInput);
  if (!email || !isValidEmailAddress(email)) return null;
  const row = await prisma.emailSuppression.findUnique({
    where: { userId_email: { userId, email } }
  });
  if (row) {
    return {
      email,
      reason: row.reason,
      code: row.code,
      bouncedAt: row.bouncedAt,
      sourceMessageId: row.sourceMessageId,
      sourceGmailMessageId: row.sourceGmailMessageId,
      metadata: row.metadata
    };
  }
  const bounced = await prisma.outreachMessage.findFirst({
    where: {
      status: "BOUNCED",
      contact: { userId },
      metadata: { path: ["recipientEmail"], equals: email }
    },
    select: { id: true, error: true, updatedAt: true, metadata: true },
    orderBy: { updatedAt: "desc" }
  });
  if (!bounced) return null;
  const meta = asRecord(bounced.metadata);
  const bounce = asRecord(meta.bounce);
  return {
    email,
    reason: typeof bounce.reason === "string" && bounce.reason.trim()
      ? bounce.reason
      : bounced.error || "Recipient address bounced",
    code: typeof bounce.code === "string" ? bounce.code : null,
    bouncedAt: new Date(isoDate(bounce.detectedAt, bounced.updatedAt)),
    sourceMessageId: bounced.id,
    sourceGmailMessageId: typeof bounce.sourceGmailMessageId === "string" ? bounce.sourceGmailMessageId : null,
    metadata: bounce
  };
}

export async function assertRecipientAllowed(input: {
  userId: string;
  email: string;
  contact?: { email?: string | null; emails?: string[] | null; sourceData?: unknown } | null;
}): Promise<string> {
  const email = normalizeEmailAddress(input.email);
  if (!isValidEmailAddress(email)) {
    throw new Error(`"${input.email}" is not a valid email address.`);
  }
  const fromContact = contactBounceInfo(input.contact, email);
  if (fromContact) {
    throw new BounceBlockedError(email, fromContact.reason);
  }
  const suppression = await findEmailSuppression(input.userId, email);
  if (suppression) {
    throw new BounceBlockedError(email, suppression.reason);
  }
  return email;
}

async function credentialsForAccount(account: AccountRecord): Promise<GmailCredentials> {
  if (!account.isActive) {
    throw new Error("The Gmail connection is disconnected. Reconnect Gmail in Settings.");
  }
  if (account.tokenExpiry && account.tokenExpiry.getTime() < Date.now() + 60_000) {
    if (!account.refreshToken) {
      throw new Error("Gmail access expired. Reconnect Gmail in Settings.");
    }
    let tokens: Awaited<ReturnType<typeof refreshGmailToken>>;
    try {
      tokens = await refreshGmailToken(account.refreshToken);
    } catch (error) {
      if (isGmailReconnectRequired(error)) {
        await prisma.emailAccount.update({
          where: { id: account.id },
          data: { isActive: false }
        }).catch(() => undefined);
      }
      throw error;
    }
    await prisma.emailAccount.update({
      where: { id: account.id },
      data: {
        accessToken: tokens.accessToken,
        tokenExpiry: new Date(tokens.expiryDate)
      }
    });
    return {
      accessToken: tokens.accessToken,
      refreshToken: account.refreshToken,
      expiryDate: tokens.expiryDate
    };
  }
  return {
    accessToken: account.accessToken,
    refreshToken: account.refreshToken ?? "",
    expiryDate: account.tokenExpiry?.getTime()
  };
}

async function markAddressBounced(input: {
  userId: string;
  contact: { id: string; email: string | null; emails: string[]; sourceData: unknown };
  email: string;
  bounce: ParsedBounce;
  bounceAt: Date;
  sourceMessageId: string;
  sourceGmailMessageId?: string | null;
}) {
  const email = normalizeEmailAddress(input.email);
  if (!email || !isValidEmailAddress(email)) return;
  const bounceMeta = {
    recipientEmail: email,
    reason: input.bounce.reason,
    code: input.bounce.code,
    from: input.bounce.from,
    subject: input.bounce.subject,
    diagnostic: input.bounce.diagnostic.slice(0, 1200),
    sourceMessageId: input.sourceMessageId,
    sourceGmailMessageId: input.sourceGmailMessageId ?? null,
    bouncedAt: input.bounceAt.toISOString()
  };
  await prisma.emailSuppression.upsert({
    where: { userId_email: { userId: input.userId, email } },
    create: {
      userId: input.userId,
      email,
      reason: input.bounce.reason,
      code: input.bounce.code,
      sourceMessageId: input.sourceMessageId,
      sourceGmailMessageId: input.sourceGmailMessageId ?? null,
      bouncedAt: input.bounceAt,
      metadata: bounceMeta as unknown as Prisma.InputJsonValue
    },
    update: {
      reason: input.bounce.reason,
      code: input.bounce.code,
      sourceMessageId: input.sourceMessageId,
      sourceGmailMessageId: input.sourceGmailMessageId ?? null,
      bouncedAt: input.bounceAt,
      metadata: bounceMeta as unknown as Prisma.InputJsonValue
    }
  });

  const contactSource = asRecord(input.contact.sourceData);
  const bouncedEmails = {
    ...asRecord(contactSource.bouncedEmails),
    [email]: {
      reason: input.bounce.reason,
      code: input.bounce.code,
      bouncedAt: input.bounceAt.toISOString(),
      messageId: input.sourceMessageId
    }
  };
  await prisma.contact.update({
    where: { id: input.contact.id },
    data: {
      // A bounced address is never verified/valid again until corrected.
      emailVerified: false,
      sourceData: {
        ...contactSource,
        bouncedEmails,
        bounce: {
          recipientEmail: email,
          reason: input.bounce.reason,
          code: input.bounce.code,
          bouncedAt: input.bounceAt.toISOString(),
          messageId: input.sourceMessageId
        }
      } as unknown as Prisma.InputJsonValue
    }
  }).catch(() => undefined);
}

/**
 * Mark one message (and its contact/campaign/follow-ups) as bounced.
 * Idempotent: a repeated bounce for the same message does not double-count or
 * overwrite a human reply.
 */
export async function applyBounceToMessage(input: {
  userId: string;
  messageId: string;
  bounce: ParsedBounce;
  recipientEmail?: string | null;
  bounceReceivedAt?: Date;
  sourceGmailMessageId?: string | null;
}): Promise<boolean> {
  const message = await prisma.outreachMessage.findFirst({
    where: { id: input.messageId, contact: { userId: input.userId } },
    select: {
      id: true,
      campaignId: true,
      contactId: true,
      status: true,
      metadata: true,
      contact: {
        select: { id: true, email: true, emails: true, sourceData: true }
      }
    }
  });
  if (!message) return false;
  // Never replace a real reply with a bounce signal.
  if (message.status === "REPLIED") return false;

  const bounceAt = input.bounceReceivedAt ?? new Date();
  const recipientEmail = normalizeEmailAddress(
    input.recipientEmail
    || input.bounce.recipientEmail
    || messageRecipientEmail(message.metadata, message.contact.email)
    || ""
  ) || null;
  const meta = asRecord(message.metadata);
  const alreadyBounced = message.status === "BOUNCED";
  const bounceRecord = {
    recipientEmail,
    reason: input.bounce.reason,
    code: input.bounce.code,
    from: input.bounce.from,
    subject: input.bounce.subject,
    diagnostic: input.bounce.diagnostic.slice(0, 1200),
    detectedAt: bounceAt.toISOString(),
    sourceGmailMessageId: input.sourceGmailMessageId ?? null
  };
  const nextMeta = {
    ...meta,
    ...(recipientEmail ? { recipientEmail } : {}),
    bounce: bounceRecord,
    bounceReason: input.bounce.reason
  };

  const updated = await prisma.outreachMessage.updateMany({
    where: { id: message.id, status: { not: "REPLIED" } },
    data: {
      status: "BOUNCED",
      error: input.bounce.reason,
      metadata: nextMeta as unknown as Prisma.InputJsonValue
    }
  });
  if (updated.count === 0) return false;

  // Cancel this message's pending follow-up and any other pending follow-up
  // for the same contact pinned to the same bounced address.
  const cancelReason = bounceFollowUpCancelReason(recipientEmail);
  await prisma.followUp.updateMany({
    where: {
      messageId: message.id,
      status: { in: ["PENDING", "SCHEDULED"] }
    },
    data: {
      status: "SKIPPED",
      cancelReason,
      cancelledAt: new Date()
    }
  }).catch(() => undefined);

  if (recipientEmail) {
    const siblings = await prisma.outreachMessage.findMany({
      where: {
        contactId: message.contactId,
        id: { not: message.id },
        followUps: { some: { status: { in: ["PENDING", "SCHEDULED"] } } }
      },
      select: { id: true, metadata: true }
    });
    const siblingIds = siblings
      .filter((item) =>
        normalizeEmailAddress(messageRecipientEmail(item.metadata, message.contact.email) ?? "") === recipientEmail
      )
      .map((item) => item.id);
    if (siblingIds.length > 0) {
      await prisma.followUp.updateMany({
        where: {
          messageId: { in: siblingIds },
          status: { in: ["PENDING", "SCHEDULED"] }
        },
        data: {
          status: "SKIPPED",
          cancelReason,
          cancelledAt: new Date()
        }
      }).catch(() => undefined);
    }
  }

  if (message.campaignId) {
    const campaignContact = await prisma.campaignContact.updateMany({
      where: {
        campaignId: message.campaignId,
        contactId: message.contactId,
        status: { notIn: ["BOUNCED", "REPLIED"] }
      },
      data: {
        status: "BOUNCED",
        bouncedAt: bounceAt,
        error: input.bounce.reason
      }
    });
    if (campaignContact.count > 0) {
      await prisma.campaign.update({
        where: { id: message.campaignId },
        data: { bounceCount: { increment: campaignContact.count } }
      }).catch(() => undefined);
      void bumpCacheVersion("campaigns", input.userId);
    }
    await maybeCompleteCampaign(message.campaignId).catch(() => undefined);
  }

  if (recipientEmail) {
    await markAddressBounced({
      userId: input.userId,
      contact: message.contact,
      email: recipientEmail,
      bounce: input.bounce,
      bounceAt,
      sourceMessageId: message.id,
      sourceGmailMessageId: input.sourceGmailMessageId ?? null
    });
  }

  void bumpCacheVersion("inbox-activity", input.userId);
  void bumpCacheVersion("leads", input.userId);
  void bumpCacheVersion("contacts", input.userId);
  return !alreadyBounced;
}

function candidateReceives(candidate: BounceCandidate, email: string): boolean {
  const pinned = normalizeEmailAddress(messageRecipientEmail(candidate.metadata, candidate.contact.email) ?? "");
  if (pinned === email) return true;
  if (normalizeEmailAddress(candidate.contact.email ?? "") === email) return true;
  return (candidate.contact.emails ?? []).some((value) => normalizeEmailAddress(value) === email);
}

function pickBounceTargets(input: {
  candidates: BounceCandidate[];
  bounce: ParsedBounce;
  bounceThreadId?: string | null;
  bounceReceivedAt: Date;
  accountEmail?: string | null;
}): Array<{ candidate: BounceCandidate; recipientEmail: string | null }> {
  const accountEmail = normalizeEmailAddress(input.accountEmail ?? "");
  const recipients = [...new Set(
    [
      ...input.bounce.recipients,
      ...(input.bounce.recipientEmail ? [input.bounce.recipientEmail] : [])
    ]
      .map((email) => normalizeEmailAddress(email))
      .filter((email) => email && isValidEmailAddress(email) && email !== accountEmail)
  )];
  const notAfter = input.bounceReceivedAt.getTime() + 60_000;
  const eligible = input.candidates.filter((candidate) => {
    if (candidate.status === "REPLIED" || candidate.status === "BOUNCED") return false;
    if (!candidate.sentAt) return false;
    return candidate.sentAt.getTime() <= notAfter;
  });
  const threadCandidates = input.bounceThreadId
    ? eligible.filter((candidate) => candidate.threadId === input.bounceThreadId)
    : [];
  const selected = new Map<string, { candidate: BounceCandidate; recipientEmail: string | null }>();
  const byLatest = (a: BounceCandidate, b: BounceCandidate) =>
    (b.sentAt?.getTime() ?? 0) - (a.sentAt?.getTime() ?? 0);

  for (const recipient of recipients) {
    const inThread = threadCandidates.filter((candidate) => candidateReceives(candidate, recipient)).sort(byLatest);
    const byRecipient = eligible.filter((candidate) => candidateReceives(candidate, recipient)).sort(byLatest);
    const target = inThread[0] ?? byRecipient[0];
    if (target) {
      selected.set(target.id, { candidate: target, recipientEmail: recipient });
    }
  }

  if (selected.size === 0 && threadCandidates.length > 0) {
    const target = threadCandidates.sort(byLatest)[0]!;
    // Prefer the address we actually sent to on that message; the body's
    // parsed recipient is only a fallback when the message has no pin and
    // no contact email.
    const recipient = recipients.find((email) => candidateReceives(target, email))
      ?? normalizeEmailAddress(messageRecipientEmail(target.metadata, target.contact.email) ?? "");
    selected.set(target.id, {
      candidate: target,
      recipientEmail: recipient || null
    });
  }

  return [...selected.values()];
}

export async function applyGmailBounce(input: {
  userId: string;
  bounce: ParsedBounce;
  bounceThreadId?: string | null;
  bounceReceivedAt: Date;
  sourceGmailMessageId?: string | null;
  candidates: BounceCandidate[];
  accountEmail?: string | null;
}): Promise<number> {
  const targets = pickBounceTargets({
    candidates: input.candidates,
    bounce: input.bounce,
    bounceThreadId: input.bounceThreadId,
    bounceReceivedAt: input.bounceReceivedAt,
    accountEmail: input.accountEmail
  });
  let applied = 0;
  for (const target of targets) {
    const changed = await applyBounceToMessage({
      userId: input.userId,
      messageId: target.candidate.id,
      bounce: input.bounce,
      recipientEmail: target.recipientEmail,
      bounceReceivedAt: input.bounceReceivedAt,
      sourceGmailMessageId: input.sourceGmailMessageId
    });
    if (changed) applied += 1;
  }
  return applied;
}

const BOUNCE_SYNC_INTERVAL_MS = 120_000;
const BOUNCE_SCAN_READ_LIMIT = 25;
const BOUNCE_SEEN_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const bounceSyncInFlight = new Map<string, Promise<number>>();
const bounceSyncCheckedAt = new Map<string, number>();

function bounceSeenCacheKey(userId: string) {
  return `gmail-bounce-seen:${userId}`;
}

/**
 * Scan one user's Gmail mailbox for new bounces and apply them. Used by the
 * inbox sync (refresh buttons / page loads) and the background worker.
 * Throttled per user and skips already-examined messages so repeated scans
 * cost one cheap search instead of re-downloading every old bounce.
 */
export async function syncBouncesForUser(
  userId: string,
  options?: {
    credentials?: GmailCredentials;
    accountEmail?: string | null;
    account?: AccountRecord;
    force?: boolean;
  }
): Promise<number> {
  const now = Date.now();
  const last = bounceSyncCheckedAt.get(userId) ?? 0;
  if (!options?.force && now - last < BOUNCE_SYNC_INTERVAL_MS) return 0;
  const inFlight = bounceSyncInFlight.get(userId);
  if (inFlight) return inFlight;
  const run = (async () => {
    try {
      return await syncBouncesForUserNow(userId, options);
    } finally {
      bounceSyncCheckedAt.set(userId, Date.now());
      bounceSyncInFlight.delete(userId);
    }
  })();
  bounceSyncInFlight.set(userId, run);
  return run;
}

async function syncBouncesForUserNow(
  userId: string,
  options?: {
    credentials?: GmailCredentials;
    accountEmail?: string | null;
    account?: AccountRecord;
  }
): Promise<number> {
  const account = options?.account ?? await prisma.emailAccount.findUnique({
    where: { userId },
    select: {
      id: true,
      email: true,
      isActive: true,
      accessToken: true,
      refreshToken: true,
      tokenExpiry: true
    }
  });
  if (!account?.isActive) return 0;
  const credentials = options?.credentials ?? await credentialsForAccount(account);
  const accountEmail = options?.accountEmail ?? account.email;

  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const candidates = await prisma.outreachMessage.findMany({
    where: {
      contact: { userId },
      sentAt: { gte: since },
      status: { notIn: ["BOUNCED", "REPLIED"] },
      NOT: [
        { repliedAt: { not: null } },
        { followUps: { some: { status: "SKIPPED", cancelReason: { contains: "Reply", mode: "insensitive" } } } }
      ]
    },
    orderBy: { sentAt: "desc" },
    take: 500,
    select: {
      id: true,
      campaignId: true,
      contactId: true,
      threadId: true,
      messageId: true,
      sentAt: true,
      status: true,
      metadata: true,
      contact: { select: { id: true, email: true, emails: true } }
    }
  });
  if (candidates.length === 0) return 0;
  const earliest = candidates.reduce<Date>(
    (min, item) => (item.sentAt && item.sentAt.getTime() < min.getTime() ? item.sentAt : min),
    candidates[0]!.sentAt ?? new Date()
  );
  const cachedSeen = await cacheGetJson<string[]>(bounceSeenCacheKey(userId));
  const seen = new Set<string>(
    Array.isArray(cachedSeen)
      ? cachedSeen.filter((id): id is string => typeof id === "string")
      : []
  );
  const examinedNow: string[] = [];
  let bounces: Awaited<ReturnType<typeof findBounceMessages>> = [];
  try {
    bounces = await findBounceMessages(credentials, {
      since: earliest,
      maxResults: 100,
      maxReads: BOUNCE_SCAN_READ_LIMIT,
      skipMessageIds: seen,
      onMessageExamined: (messageId) => {
        examinedNow.push(messageId);
      }
    });
  } finally {
    if (examinedNow.length > 0) {
      for (const messageId of examinedNow) seen.add(messageId);
      const ids = [...seen].slice(-1000);
      await cacheSetJson(bounceSeenCacheKey(userId), ids, BOUNCE_SEEN_CACHE_TTL_SECONDS);
    }
  }
  let applied = 0;
  const seenThisRun = new Set<string>();
  for (const bounce of bounces) {
    if (seenThisRun.has(bounce.messageId)) continue;
    seenThisRun.add(bounce.messageId);
    try {
      applied += await applyGmailBounce({
        userId,
        bounce: bounce.bounce,
        bounceThreadId: bounce.threadId,
        bounceReceivedAt: bounce.receivedAt,
        sourceGmailMessageId: bounce.messageId,
        candidates,
        accountEmail
      });
    } catch (error) {
      console.warn("[bounce] failed to apply bounce:", error instanceof Error ? error.message : error);
    }
  }
  return applied;
}

/** Background sweep over every Gmail-connected account. */
export async function syncBouncesForAllAccounts(): Promise<number> {
  const accounts = await prisma.emailAccount.findMany({
    where: { isActive: true },
    select: {
      id: true,
      userId: true,
      email: true,
      isActive: true,
      accessToken: true,
      refreshToken: true,
      tokenExpiry: true
    }
  });
  let total = 0;
  for (const account of accounts) {
    try {
      total += await syncBouncesForUser(account.userId, {
        account,
        accountEmail: account.email
      });
    } catch (error) {
      console.warn(
        `[bounce] scan failed for account ${account.email}:`,
        error instanceof Error ? error.message : error
      );
    }
  }
  return total;
}
