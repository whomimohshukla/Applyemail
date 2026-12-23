import { prisma } from "../config/database.js";
import { bumpCacheVersion } from "./cache.service.js";

/**
 * Follow-up scheduling rules shared by direct outreach and campaigns.
 *
 * A follow-up is a short nudge about the original ask — nothing else:
 * - never the resume/CV (no mention of attachments), and no attachment is
 *   ever sent with it;
 * - no repeated link lines (Portfolio/GitHub/LinkedIn stay in the first
 *   email only);
 * - never identical to the original email body;
 * - at most ONE follow-up per original message, ever (enforced by the
 *   unique constraint on FollowUp.messageId and re-checked here so a
 *   racing second schedule attempt returns the existing row instead of
 *   creating a duplicate or throwing).
 */

const LINK_LINE = /^(portfolio|github|linkedin|website|blog|twitter|x)\s*:\s*\S+/i;
const BARE_URL_LINE = /^https?:\/\/\S+$/i;

export function sanitizeFollowUpBody(body: string): string {
  return body
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (LINK_LINE.test(trimmed) || BARE_URL_LINE.test(trimmed)) return false;
      // Any line carrying a link or markdown link is removed: follow-ups go
      // out without links so the thread stays a plain reply.
      if (/https?:\/\/|www\.|mailto:|<a\s/i.test(trimmed) || /\[[^\]]+\]\([^)]+\)/.test(trimmed)) {
        return false;
      }
      // Resume/CV and attachment mentions belong to the first email only —
      // the resume is never attached to or referenced in a follow-up.
      if (/\b(resume|resumé|résumé|cv)\b/i.test(trimmed)) return false;
      if (/\battach(ed|ment|ments)?\b/i.test(trimmed)) return false;
      return true;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeForComparison(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * The one follow-up style used by the writer, the review passes and polish:
 * a human check-in a real person types in 20 seconds. It asks for an update
 * or offers help — it never re-sells the candidate.
 */
export const FOLLOW_UP_STYLE_RULES = [
  "Write it like a real person typing a quick note: greeting on its own line — `Hi {first name},` when a real name is supplied, otherwise plain `Hello,` (a generic mailbox like contact@/careers@ is never a name) — then ONE short paragraph of 2 sentences (3 absolute max), 25-45 words total, hard maximum 50 words.",
  "It does only two things: (1) gently check whether they saw the earlier email or where things stand, in passing; (2) offer help or ask for a tiny update — for example that you are happy to send anything else that would help, there is anything else you can do, or you would love to hear where things landed whenever they get a moment.",
  "Sound human: contractions, plain words, warm and zero-pressure ('no rush at all' energy). NEVER use corporate filler: 'following up', 'bumping this', 'circling back', 'touching base', 'per my last email', 'hope you are doing well', 'just wanted to reach out', or guilt about timing.",
  "NEVER re-sell: no experience, skills, achievements, metrics, company/product praise, role-fit pitch, or repeating the main email's ask in fancier words. No resume/CV/attachment mentions, no links, no bullets, no sign-off block (the system appends the sender's name).",
  "Good shape (vary wording every time; never copy a sentence from the main email): \"Hi Priya,\\n\\nWanted to make sure my note didn't get buried — no rush at all. If it helps, I'm happy to send anything else, and I'd love to hear where things landed when you have a moment.\""
].join("\n");

const FALLBACK_FOLLOW_UPS = [
  (greeting: string) => `${greeting},\n\nWanted to make sure my note didn't get buried — no rush at all. If it helps, I'm happy to send anything else, and I'd love to hear where things landed.`,
  (greeting: string) => `${greeting},\n\nQuick check-in on my email below — no pressure either way. Let me know if there's anything else I can send, or where things stand when you get a moment.`,
  (greeting: string) => `${greeting},\n\nJust seeing where things stand on my earlier note — no rush at all. Happy to share anything else that would help, and grateful for a quick update whenever it's easy.`,
  (greeting: string) => `${greeting},\n\nDid my note reach you? No rush at all on a reply. If there's anything else useful I can send in the meantime, just say the word.`
];

export function fallbackFollowUpBody(firstName: string, originalBody?: string | null): string {
  const trimmed = firstName.trim();
  const greeting = trimmed ? `Hi ${trimmed}` : "Hello";
  const candidates = FALLBACK_FOLLOW_UPS.map((build) => build(greeting));
  const original = originalBody ? normalizeForComparison(originalBody) : "";
  return candidates.find((candidate) => !original || normalizeForComparison(candidate) !== original)
    ?? candidates[0]!;
}

/**
 * Hard style ceiling for a follow-up check-in: at most 50 words and 3
 * sentences after the greeting. Returns a user-readable issue, or null.
 */
export function followUpLengthIssue(body: string): string | null {
  const sanitized = sanitizeFollowUpBody(body);
  if (!sanitized) return "Write a short follow-up message first.";
  const words = sanitized.split(/\s+/).filter(Boolean).length;
  const withoutGreeting = sanitized
    .split("\n")
    .filter((line) => !/^\s*hi\s+/i.test(line.trim()))
    .join(" ");
  const sentences = (withoutGreeting.match(/[.!?]+/g) ?? []).length;
  if (words > 50) return "Keep the follow-up under 50 words so it reads like a quick check-in.";
  if (sentences > 3) return "Keep the follow-up to 3 short sentences or fewer.";
  return null;
}

/**
 * Deterministic length guard for AI-generated follow-ups: anything over
 * 50 words or 3 sentences after the greeting is replaced with a short
 * human check-in rather than sent long. User-typed follow-ups are NOT
 * passed through this — only generated/polished ones.
 */
export function shortenFollowUpBody(body: string, firstName: string): string {
  const sanitized = sanitizeFollowUpBody(body);
  if (!sanitized) return sanitized;
  const words = sanitized.split(/\s+/).filter(Boolean).length;
  const withoutGreeting = sanitized
    .split("\n")
    .filter((line) => !/^\s*hi\s+/i.test(line.trim()))
    .join(" ");
  const sentences = (withoutGreeting.match(/[.!?]+/g) ?? []).length;
  if (words <= 50 && sentences <= 3) return sanitized;
  const seed = [...sanitized].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const fallback = FALLBACK_FOLLOW_UPS[seed % FALLBACK_FOLLOW_UPS.length]!;
  const trimmed = firstName.trim();
  return fallback(trimmed ? `Hi ${trimmed}` : "Hello");
}

/**
 * The exact address a message was sent to. Multi-address sends pin the
 * recipient in metadata so the follow-up reaches that same address even
 * if the contact's primary address changes later. Legacy messages have
 * no pin and fall back to the contact's current primary address.
 */
export function messageRecipientEmail(metadata: unknown, fallback: string | null | undefined): string | null {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const pinned = (metadata as Record<string, unknown>).recipientEmail;
    if (typeof pinned === "string" && pinned.includes("@")) return pinned;
  }
  return fallback ?? null;
}

/**
 * Manual cancel from the UI. Only a not-yet-sent follow-up can cancel:
 * the atomic status flip races safely with the worker's claim (whoever
 * flips PENDING/SCHEDULED first wins, and the worker re-checks status
 * immediately before sending). Returns the row's resulting status.
 */
export async function cancelFollowUp(userId: string, followUpId: string) {
  const existing = await prisma.followUp.findUnique({
    where: { id: followUpId },
    include: { message: { select: { contact: { select: { userId: true } } } } }
  });
  if (!existing || existing.message.contact.userId !== userId) {
    throw new Error("Follow-up not found.");
  }
  if (existing.status === "SENT") {
    throw new Error("This follow-up has already been sent.");
  }
  const cancelled = await prisma.followUp.updateMany({
    where: { id: followUpId, status: { in: ["PENDING", "SCHEDULED"] } },
    data: { status: "CANCELLED", cancelReason: "Cancelled by you", cancelledAt: new Date() }
  });
  if (cancelled.count === 0) {
    // Lost the race with the worker/reply sweep — report the live status.
    const current = await prisma.followUp.findUnique({ where: { id: followUpId }, select: { status: true } });
    return { id: followUpId, status: current?.status ?? existing.status };
  }
  void bumpCacheVersion("inbox-activity", userId);
  return { id: followUpId, status: "CANCELLED" as const };
}

export async function scheduleFollowUpOnce(input: {
  messageId: string;
  scheduledFor: Date;
  subject?: string | null;
  body: string;
  originalBody?: string | null;
}) {
  const body = sanitizeFollowUpBody(input.body);
  if (!body) return null;
  if (input.originalBody && normalizeForComparison(body) === normalizeForComparison(input.originalBody)) {
    return null;
  }

  const sourceMessage = await prisma.outreachMessage.findUnique({
    where: { id: input.messageId },
    select: {
      status: true,
      metadata: true,
      contact: { select: { email: true, sourceData: true, userId: true } }
    }
  });
  if (!sourceMessage || sourceMessage.status === "BOUNCED") return null;
  const recipient = messageRecipientEmail(sourceMessage.metadata, sourceMessage.contact.email);
  if (recipient) {
    const normalized = recipient.trim().toLowerCase();
    const source = sourceMessage.contact.sourceData && typeof sourceMessage.contact.sourceData === "object" && !Array.isArray(sourceMessage.contact.sourceData)
      ? sourceMessage.contact.sourceData as Record<string, unknown>
      : {};
    const bounced = source.bouncedEmails && typeof source.bouncedEmails === "object" && !Array.isArray(source.bouncedEmails)
      ? source.bouncedEmails as Record<string, unknown>
      : {};
    if (bounced[normalized]) return null;
    const suppressed = await prisma.emailSuppression.findUnique({
      where: { userId_email: { userId: sourceMessage.contact.userId, email: normalized } }
    });
    if (suppressed) return null;
  }

  const existing = await prisma.followUp.findUnique({ where: { messageId: input.messageId } });
  if (existing) return existing;

  try {
    return await prisma.followUp.create({
      data: {
        messageId: input.messageId,
        scheduledFor: input.scheduledFor,
        status: "PENDING",
        ...(input.subject?.trim() ? { subject: input.subject.trim() } : {}),
        body
      }
    });
  } catch (error) {
    // Lost a race with another scheduler — the existing row is the one
    // and only follow-up for this message.
    if ((error as { code?: string })?.code === "P2002") {
      return prisma.followUp.findUnique({ where: { messageId: input.messageId } });
    }
    throw error;
  }
}
