/**
 * Pure bounce / Delivery Status Notification (DSN) parsing helpers.
 *
 * Gmail delivers failures as automated messages from mailer-daemon /
 * MAILER-DAEMON (often `mailer-daemon@googlemail.com`) with subjects such as
 * "Delivery Status Notification (Failure)" or "Undelivered Mail Returned to
 * Sender". Providers vary in where they put the failed recipient and the SMTP
 * diagnostic, so this parser checks the standard headers, the
 * message/delivery-status part and the human-readable body.
 */

export type EmailHeader = { name?: string | null; value?: string | null };

export type ParsedBounce = {
  recipients: string[];
  recipientEmail: string | null;
  reason: string;
  code: string | null;
  diagnostic: string;
  permanent: boolean;
  from: string;
  subject: string;
};

const EMAIL_PATTERN = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/gi;

export function normalizeEmailAddress(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  const angle = /<([^<>]+)>/.exec(raw);
  return (angle?.[1] ?? raw).trim().toLowerCase();
}

export function isValidEmailAddress(value: string | null | undefined): boolean {
  const email = normalizeEmailAddress(value);
  if (!email || email.length > 320) return false;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)) return false;
  const [local, domain] = email.split("@");
  if (!local || !domain) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (domain.split(".").some((label) => !label || label.startsWith("-") || label.endsWith("-"))) return false;
  return true;
}

export function extractEmailAddresses(value: string | null | undefined): string[] {
  const matches = (value ?? "").match(EMAIL_PATTERN) ?? [];
  return [...new Set(matches.map((email) => email.toLowerCase()))];
}

export function headerValue(headers: EmailHeader[] | undefined, name: string): string {
  if (!headers?.length) return "";
  const target = name.toLowerCase();
  const found = headers.find((header) => header.name?.toLowerCase() === target);
  return found?.value?.trim() ?? "";
}

export function emailAddressOfHeader(value: string | null | undefined): string {
  return normalizeEmailAddress(value);
}

const BOUNCE_SENDER_ADDRESS = /^(?:mailer-daemon|maildaemon|postmaster|mail-delivery-subsystem|maildeliverysystem|bounce|bounces|noreply-dmarc|do-not-reply)@/i;
const BOUNCE_SENDER_NAME = /mail delivery (?:subsystem|system)|delivery status notification|mailer[- ]daemon/i;
const BOUNCE_SUBJECT = /delivery status notification|undelivered mail returned to sender|mail delivery failed|mail delivery failure|returned mail|failure notice|undeliverable|delivery failure|address not found|message not delivered|couldn't be delivered|could not be delivered|delivery has failed|failed delivery/i;
const DELAY_SUBJECT = /delivery status notification\s*\(\s*delay|delivery delayed|delayed delivery|delivery delayed notice|will retry|temporary failure|temporarily deferred/i;

function hasBounceContext(headers: EmailHeader[] | undefined): boolean {
  const from = headerValue(headers, "From");
  const fromAddress = emailAddressOfHeader(from);
  const subject = headerValue(headers, "Subject");
  const contentType = headerValue(headers, "Content-Type");
  const failedRecipients = headerValue(headers, "X-Failed-Recipients");
  if (failedRecipients) return true;
  if (BOUNCE_SENDER_ADDRESS.test(fromAddress) || BOUNCE_SENDER_NAME.test(from)) return true;
  if (BOUNCE_SUBJECT.test(subject)) return true;
  if (/multipart\/report/i.test(contentType) && /report-type\s*=\s*["']?delivery-status/i.test(contentType)) return true;
  return false;
}

/** Header-only check for metadata format threads (no body available). */
export function looksLikeBounceHeaders(headers: EmailHeader[] | undefined): boolean {
  return hasBounceContext(headers);
}

function extractRecipients(headers: EmailHeader[] | undefined, text: string): string[] {
  const found: string[] = [];
  const push = (value: string | null | undefined) => {
    for (const email of extractEmailAddresses(value)) {
      if (!email) continue;
      if (/^(?:mailer-daemon|maildaemon|postmaster|mail-delivery-subsystem)@/i.test(email)) continue;
      if (!found.includes(email)) found.push(email);
    }
  };

  const failedHeader = headerValue(headers, "X-Failed-Recipients");
  if (failedHeader) {
    for (const value of failedHeader.split(",")) push(value);
  }

  const explicitPatterns = [
    /Final-Recipient:\s*(?:rfc822\s*;\s*)?([^\s<>"',;]+@[^\s<>"',;]+)/i,
    /Original-Recipient:\s*(?:rfc822\s*;\s*)?([^\s<>"',;]+@[^\s<>"',;]+)/i,
    /X-Failed-Recipients:\s*([^\s<>"',;]+@[^\s<>"',;]+)/i,
    /Your message to\s+<?([^\s<>"',;]+@[^\s<>"',;]+)>?/i,
    /message to\s+<?([^\s<>"',;]+@[^\s<>"',;]+)>?\s+(?:couldn't|could not|was not|has not been|failed)/i,
    /(?:couldn't|could not) be delivered to\s+<?([^\s<>"',;]+@[^\s<>"',;]+)>?/i,
    /wasn't delivered to\s+<?([^\s<>"',;]+@[^\s<>"',;]+)>?/i,
    /failed to deliver(?: to)?\s+<?([^\s<>"',;]+@[^\s<>"',;]+)>?/i,
    /delivery to\s+<?([^\s<>"',;]+@[^\s<>"',;]+)>?\s+failed/i,
    /address(?:es)?\s*(?:not found|rejected|failed)[:\s]+([^\s<>"',;]+@[^\s<>"',;]+)/i,
    /recipient(?: address)?\s*[:=]\s*<?([^\s<>"',;]+@[^\s<>"',;]+)/i
  ];
  for (const pattern of explicitPatterns) {
    const match = pattern.exec(text);
    if (match?.[1]) push(match[1]);
  }
  if (found.length === 0) {
    const following = /(?:delivery to the following recipients? failed|following recipient(?:\(s\))? failed permanently)[\s\S]{0,500}?([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,})/i.exec(text);
    if (following?.[1]) push(following[1]);
  }

  if (found.length === 0) {
    // Fallback: an embedded copy of the original message's headers. The
    // top-level headers are not part of `text`, so a `To:` here is the
    // recipient that failed.
    const embeddedHeaders = text.matchAll(/^\s*(?:To|Delivered-To|X-Original-To):\s*(.+)$/gim);
    for (const match of embeddedHeaders) {
      const email = extractEmailAddresses(match[1] ?? "")[0];
      if (email && email !== headerValue(headers, "To").toLowerCase()) push(email);
    }
  }

  return found.slice(0, 10);
}

function extractCode(subject: string, text: string): { code: string | null; permanent: boolean } {
  const combined = `${subject}\n${text}`;
  const enhanced =
    /(?:Status|Diagnostic-Code|Remote-MTA|smtp)[^\n\r]{0,180}?\b([45]\.\d{1,2}\.\d{1,3})\b/i.exec(combined)?.[1]
    ?? /\b([45]\.\d{1,2}\.\d{1,3})\b/.exec(combined)?.[1]
    ?? null;
  if (enhanced) {
    return { code: enhanced, permanent: enhanced.startsWith("5.") };
  }
  const smtp = /\b(5\d{2})\b/.exec(combined)?.[1] ?? /\b(4\d{2})\s+(?:[A-Za-z]|mail|delivery|temporary|try|deferred)/i.exec(combined)?.[1] ?? null;
  if (smtp) return { code: smtp, permanent: smtp.startsWith("5") };
  return { code: null, permanent: false };
}

function summarizeReason(subject: string, text: string, code: string | null): string {
  const combined = `${subject}\n${text}`;
  let summary = "";
  if (/NoSuchUser|Address not found|email account that you tried to reach does not exist/i.test(combined)) {
    summary = "Address not found — the email account does not exist";
  } else if (/mailbox\s+(?:is\s+)?(?:full|over quota)|quota exceeded/i.test(combined)) {
    summary = "Recipient mailbox is full";
  } else if (/account\s+(?:has been\s+)?(?:disabled|suspended|deactivated)/i.test(combined)) {
    summary = "Recipient account is disabled";
  } else if (/user unknown|unknown user|no such user|does not exist|mailbox not found|no mailbox/i.test(combined)) {
    summary = "Recipient address does not exist";
  } else if (/recipient address rejected|address rejected|invalid recipient/i.test(combined)) {
    summary = "Recipient address was rejected by the mail server";
  } else if (/mailbox unavailable|mailbox is unavailable/i.test(combined)) {
    summary = "Recipient mailbox is unavailable";
  } else if (/delivery to the following recipient failed|delivery has failed|message not delivered|couldn't be delivered|could not be delivered/i.test(combined)) {
    summary = "Delivery failed — the recipient's mail server rejected the message";
  }

  const diagnosticLine =
    /Diagnostic-Code:\s*([^\n\r]+)/i.exec(text)?.[1]?.replace(/^\s*smtp\s*;\s*/i, "").trim()
    ?? /Status:\s*([45]\.\d{1,2}\.\d{1,3}[^\n\r]*)/i.exec(text)?.[1]?.trim()
    ?? "";
  const detail = diagnosticLine.replace(/\s+/g, " ").slice(0, 240);
  if (!summary) {
    const line = text
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find((item) => /\b(?:address not found|does not exist|rejected|failed|unavailable|unknown|undeliverable|550|551|553|554|5\.\d\.\d)\b/i.test(item));
    summary = line ? line.replace(/\s+/g, " ").slice(0, 240) : "The recipient's mail server rejected the message";
  }
  const codePart = code ? ` (${code})` : "";
  const detailPart = detail && !summary.toLowerCase().includes(detail.toLowerCase()) ? ` — ${detail}` : "";
  return `${summary}${codePart}${detailPart}`.slice(0, 500);
}

/**
 * Parse a Gmail bounce candidate. Returns null for normal or non-failure
 * messages (including pure "delivery delayed" warnings, which are not a
 * permanent bounce).
 */
export function parseBounceContent(input: {
  headers?: EmailHeader[];
  text: string;
}): ParsedBounce | null {
  if (!hasBounceContext(input.headers)) return null;
  const headers = input.headers;
  const from = headerValue(headers, "From");
  const subject = headerValue(headers, "Subject");
  const combined = `${subject}\n${input.text}`;
  const { code, permanent } = extractCode(subject, input.text);
  const delayed = DELAY_SUBJECT.test(combined);
  const explicitPermanent = /\b(?:address not found|does not exist|no such user|nosuchuser|user unknown|unknown user|mailbox (?:unavailable|not found|does not exist|disabled)|recipient address rejected|address rejected|invalid recipient|account has been disabled|account disabled)\b/i.test(combined)
    || /\b5\.\d{1,2}\.\d{1,3}\b/.test(combined)
    || /\b(?:550|551|552|553|554)\b/.test(combined);
  const hasFailureSignal = explicitPermanent
    || /undelivered mail returned to sender|mail delivery failed|delivery status notification \(failure\)|failure notice|returned mail|delivery has failed|message not delivered|couldn't be delivered|could not be delivered|delivery to the following recipient failed/i.test(combined);
  if (!hasFailureSignal) return null;
  if (delayed && !explicitPermanent) return null;

  const recipients = extractRecipients(headers, input.text);
  const diagnostic = input.text.replace(/\r\n/g, "\n").trim().slice(0, 2000);
  return {
    recipients,
    recipientEmail: recipients[0] ?? null,
    reason: summarizeReason(subject, input.text, code),
    code,
    diagnostic,
    permanent: permanent || explicitPermanent,
    from,
    subject
  };
}
