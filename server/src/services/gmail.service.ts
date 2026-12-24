import { google } from "googleapis";
import { OAuth2Client } from "google-auth-library";
import { createHash } from "node:crypto";
import { env } from "../config/env.js";
import fs from "fs/promises";
import path from "path";
import {
  looksLikeBounceHeaders,
  parseBounceContent,
  type EmailHeader,
  type ParsedBounce
} from "./bounce-parser.js";

/**
 * Gmail API Integration Service
 * 
 * This service handles Gmail OAuth integration and email sending.
 * Supports:
 * - OAuth 2.0 authentication
 * - Sending emails with attachments
 * - Thread tracking
 * - Email status tracking
 */

/** True when Google permanently rejected the refresh token (invalid_grant). */
export function isGmailReconnectRequired(error: unknown): boolean {
  return (
    error instanceof GmailError &&
    error.code === "TOKEN_EXPIRED" &&
    /reconnect Gmail/i.test(error.message)
  );
}

export interface GmailCredentials {
  accessToken: string;
  refreshToken: string;
  expiryDate?: number;
}

export interface EmailMessage {
  to: string;
  subject: string;
  body: string;
  html?: string;
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  attachments?: EmailAttachment[];
  threadId?: string;
  inReplyTo?: string;
  references?: string[];
}

export interface EmailAttachment {
  filename: string;
  content: Buffer | string;
  mimeType: string;
}

export class GmailError extends Error {
  public readonly retryAfterMs?: number;

  constructor(
    public readonly code:
      | "INVALID_CREDENTIALS"
      | "TOKEN_EXPIRED"
      | "SEND_FAILED"
      | "QUOTA_EXCEEDED"
      | "NETWORK_ERROR"
      | "ATTACHMENT_ERROR",
    message: string,
    options?: { retryAfterMs?: number }
  ) {
    super(message);
    this.name = "GmailError";
    this.retryAfterMs = options?.retryAfterMs;
  }
}

const GMAIL_QUOTA_COOLDOWN_MS = 60_000;
const gmailQuotaCooldownUntil = new Map<string, number>();

function gmailAccountKey(credentials: GmailCredentials): string {
  const stable = credentials.refreshToken || credentials.accessToken;
  return createHash("sha256").update(stable).digest("hex").slice(0, 24);
}

/**
 * Gmail reports its per-user per-minute query quota as HTTP 403 with
 * errors[].reason = "rateLimitExceeded" (and sometimes HTTP 429). Detect it
 * before treating 403 as a credential problem.
 */
export function isGmailQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
    response?: {
      status?: unknown;
      data?: {
        error?: {
          status?: unknown;
          message?: unknown;
          errors?: Array<{ reason?: unknown }>;
        };
      };
    };
  };
  const status = Number(candidate.code ?? candidate.status ?? candidate.response?.status ?? 0);
  const apiError = candidate.response?.data?.error;
  const details = [
    candidate.message,
    apiError?.message,
    apiError?.status,
    ...(Array.isArray(apiError?.errors) ? apiError.errors.map((item) => item?.reason) : [])
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  if (/quota exceeded|rate limit exceeded|userratelimitexceeded|ratelimitexceeded|resource_exhausted|too many requests/i.test(details)) {
    return true;
  }
  return status === 429;
}

function gmailQuotaRetryAfterMs(error: unknown): number {
  const headers = (error as { response?: { headers?: Record<string, unknown> } })?.response?.headers;
  const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
  if (typeof raw === "string" || typeof raw === "number") {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(120_000, Math.max(1_000, seconds * 1_000));
    }
    const date = Date.parse(String(raw));
    if (Number.isFinite(date)) {
      return Math.min(120_000, Math.max(1_000, date - Date.now()));
    }
  }
  return GMAIL_QUOTA_COOLDOWN_MS;
}

export function gmailQuotaMessage(action: "send" | "read" = "read"): string {
  return action === "send"
    ? "Gmail is rate-limiting this account right now. Your email was not sent — wait about a minute and try again."
    : "Gmail is rate-limiting this account right now. Wait about a minute, then refresh.";
}

/**
 * Every Gmail request goes through this guard. On a quota rejection we set a
 * short per-account cooldown so background sweeps and concurrent requests
 * stop hammering Gmail (and don't turn one rejection into dozens more).
 */
async function callGmail<T>(
  credentials: GmailCredentials,
  action: "send" | "read",
  request: () => Promise<T>
): Promise<T> {
  const key = gmailAccountKey(credentials);
  const until = gmailQuotaCooldownUntil.get(key) ?? 0;
  if (until > Date.now()) {
    throw new GmailError("QUOTA_EXCEEDED", gmailQuotaMessage(action), {
      retryAfterMs: until - Date.now()
    });
  }
  if (until) gmailQuotaCooldownUntil.delete(key);
  try {
    return await request();
  } catch (error) {
    if (isGmailQuotaError(error)) {
      const retryAfterMs = gmailQuotaRetryAfterMs(error);
      gmailQuotaCooldownUntil.set(key, Date.now() + retryAfterMs);
      throw new GmailError("QUOTA_EXCEEDED", gmailQuotaMessage(action), { retryAfterMs });
    }
    throw error;
  }
}

/**
 * Gmail reuses the Google sign-in callback because that redirect URI is the
 * one already registered on the existing Google OAuth client. Set
 * GMAIL_REDIRECT_URI to override it after registering a dedicated callback.
 */
export function getGmailRedirectUri(): string {
  return env.GMAIL_REDIRECT_URI ?? `${env.API_URL}/api/v1/auth/google/callback`;
}

/**
 * Create OAuth2 client for Gmail API
 */
function createOAuth2Client(
  credentials?: GmailCredentials,
  redirectUri: string = getGmailRedirectUri()
): OAuth2Client {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new GmailError(
      "INVALID_CREDENTIALS",
      "Gmail OAuth credentials not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in server/.env"
    );
  }

  const oauth2Client = new google.auth.OAuth2(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );

  if (credentials) {
    oauth2Client.setCredentials({
      access_token: credentials.accessToken,
      refresh_token: credentials.refreshToken,
      expiry_date: credentials.expiryDate,
    });
  }

  return oauth2Client;
}

/**
 * Generate Gmail OAuth URL for user authorization
 */
export function getGmailAuthUrl(state?: string): string {
  const oauth2Client = createOAuth2Client();

  const scopes = [
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/userinfo.email",
  ];

  return oauth2Client.generateAuthUrl({
    access_type: "offline",
    scope: scopes,
    prompt: "consent",
    state,
  });
}

/**
 * Exchange authorization code for tokens
 */
export async function getGmailTokens(
  code: string,
  redirectUri: string = getGmailRedirectUri()
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiryDate: number;
  email: string;
}> {
  const oauth2Client = createOAuth2Client(undefined, redirectUri);

  try {
    const { tokens } = await oauth2Client.getToken(code);

    if (!tokens.access_token || !tokens.refresh_token) {
      throw new GmailError(
        "INVALID_CREDENTIALS",
        "Failed to obtain Gmail access tokens"
      );
    }

    // Get user email
    oauth2Client.setCredentials(tokens);
    const oauth2 = google.oauth2({ version: "v2", auth: oauth2Client });
    const { data } = await oauth2.userinfo.get();

    if (!data.email) {
      throw new GmailError(
        "INVALID_CREDENTIALS",
        "Failed to retrieve user email from Gmail"
      );
    }

    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiryDate: tokens.expiry_date || Date.now() + 3600 * 1000,
      email: data.email,
    };
  } catch (error: any) {
    if (error instanceof GmailError) throw error;
    throw new GmailError(
      "INVALID_CREDENTIALS",
      `Gmail authorization failed: ${error.message}`
    );
  }
}

/**
 * Refresh access token if expired
 */
export async function refreshGmailToken(refreshToken: string): Promise<{
  accessToken: string;
  expiryDate: number;
}> {
  const oauth2Client = createOAuth2Client({
    accessToken: "",
    refreshToken,
  });

  try {
    const { credentials } = await oauth2Client.refreshAccessToken();

    if (!credentials.access_token) {
      throw new GmailError(
        "TOKEN_EXPIRED",
        "Failed to refresh Gmail access token"
      );
    }

    return {
      accessToken: credentials.access_token,
      expiryDate: credentials.expiry_date || Date.now() + 3600 * 1000,
    };
  } catch (error: any) {
    const detail = String(error?.message ?? error);
    if (/invalid_grant/i.test(detail)) {
      // The stored refresh token was revoked — app access removed at
      // myaccount.google.com, a password change, or the token was issued by
      // a different OAuth client than the one configured now. Retrying can
      // never succeed; only a fresh OAuth consent reconnects the account.
      throw new GmailError(
        "TOKEN_EXPIRED",
        "Your Gmail connection has expired or was revoked by Google. Please reconnect Gmail in Settings, then try again."
      );
    }
    throw new GmailError(
      "TOKEN_EXPIRED",
      `Failed to refresh Gmail token: ${detail}`
    );
  }
}

/**
 * Create MIME message for Gmail API
 */
function headerValue(value: string) {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/** RFC 2047 encode non-ASCII header values (subjects). */
function encodedHeader(value: string) {
  const clean = headerValue(value);
  return /^[\x20-\x7E]*$/.test(clean)
    ? clean
    : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function base64Lines(value: string | Buffer) {
  const content = Buffer.isBuffer(value) ? value.toString("base64") : Buffer.from(value, "utf8").toString("base64");
  return content.match(/.{1,76}/g)?.join("\r\n") ?? content;
}

export function createMimeMessage(message: EmailMessage): string {
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  // Generic boundary names only — nothing in the MIME structure should
  // reveal which tool sent the message.
  const outerBoundary = `----=_Part_${stamp}_outer`;
  const altBoundary = `----=_Part_${stamp}_alt`;
  const hasAttachments = Boolean(message.attachments && message.attachments.length > 0);
  const hasHtml = typeof message.html === "string" && message.html.trim().length > 0;
  const lines: string[] = [];

  // Headers
  lines.push(`To: ${headerValue(message.to)}`);
  if (message.cc && message.cc.length > 0) {
    lines.push(`Cc: ${message.cc.map(headerValue).join(", ")}`);
  }
  if (message.bcc && message.bcc.length > 0) {
    lines.push(`Bcc: ${message.bcc.map(headerValue).join(", ")}`);
  }
  if (message.replyTo) {
    lines.push(`Reply-To: ${headerValue(message.replyTo)}`);
  }
  lines.push(`Subject: ${encodedHeader(message.subject)}`);
  if (message.inReplyTo) {
    lines.push(`In-Reply-To: ${headerValue(message.inReplyTo)}`);
  }
  if (message.references && message.references.length > 0) {
    lines.push(`References: ${message.references.map(headerValue).join(" ")}`);
  }
  lines.push("MIME-Version: 1.0");

  if (hasAttachments) {
    lines.push(`Content-Type: multipart/mixed; boundary="${outerBoundary}"`);
  } else if (hasHtml) {
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
  } else {
    lines.push("Content-Type: text/plain; charset=utf-8");
  }
  lines.push("");

  const alternativeLines = () => {
    const parts: string[] = [];
    parts.push(`--${altBoundary}`);
    parts.push("Content-Type: text/plain; charset=utf-8");
    parts.push("Content-Transfer-Encoding: base64");
    parts.push("");
    parts.push(base64Lines(message.body));
    parts.push(`--${altBoundary}`);
    parts.push("Content-Type: text/html; charset=utf-8");
    parts.push("Content-Transfer-Encoding: base64");
    parts.push("");
    parts.push(base64Lines(message.html ?? ""));
    parts.push(`--${altBoundary}--`);
    return parts;
  };

  if (hasAttachments) {
    lines.push(`--${outerBoundary}`);
    if (hasHtml) {
      lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
      lines.push("");
      lines.push(...alternativeLines());
    } else {
      lines.push("Content-Type: text/plain; charset=utf-8");
      lines.push("Content-Transfer-Encoding: base64");
      lines.push("");
      lines.push(base64Lines(message.body));
    }
    for (const attachment of message.attachments!) {
      const safeFilename = headerValue(attachment.filename).replace(/["\\]/g, "_");
      const disposition = /^[\x20-\x7E]+$/.test(safeFilename)
        ? `attachment; filename="${safeFilename}"`
        : `attachment; filename*=UTF-8''${encodeURIComponent(safeFilename)}`;
      lines.push(`--${outerBoundary}`);
      lines.push(`Content-Type: ${attachment.mimeType}`);
      lines.push("Content-Transfer-Encoding: base64");
      lines.push(`Content-Disposition: ${disposition}`);
      lines.push("");
      lines.push(base64Lines(attachment.content));
    }
    lines.push(`--${outerBoundary}--`);
  } else if (hasHtml) {
    lines.push(...alternativeLines());
  } else {
    lines.push(message.body);
  }

  return lines.join("\r\n");
}

/**
 * Send email via Gmail API
 */
export async function sendGmailMessage(
  credentials: GmailCredentials,
  message: EmailMessage
): Promise<{ messageId: string; threadId: string }> {
  const oauth2Client = createOAuth2Client(credentials);
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });

  try {
    const mimeMessage = createMimeMessage(message);
    const encodedMessage = Buffer.from(mimeMessage)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const request: any = {
      userId: "me",
      requestBody: {
        raw: encodedMessage,
      },
    };

    if (message.threadId) {
      request.requestBody.threadId = message.threadId;
    }

    const response = await callGmail(credentials, "send", () => gmail.users.messages.send(request));

    if (!response.data.id || !response.data.threadId) {
      throw new GmailError(
        "SEND_FAILED",
        "Gmail API did not return message ID"
      );
    }

    return {
      messageId: response.data.id,
      threadId: response.data.threadId,
    };
  } catch (error: any) {
    if (error instanceof GmailError) throw error;

    const detail =
      error?.response?.data?.error?.message ??
      error?.response?.data?.error_description ??
      error?.message ??
      "";

    if (error.code === 401) {
      throw new GmailError(
        "INVALID_CREDENTIALS",
        "Gmail credentials are invalid or expired. Reconnect Gmail in Settings."
      );
    }

    if (error.code === 403) {
      if (/Gmail API has not been used|accessNotConfigured|is disabled/i.test(detail)) {
        throw new GmailError(
          "SEND_FAILED",
          "The Gmail API is not enabled for this Google Cloud project. Enable the Gmail API, then reconnect Gmail."
        );
      }
      if (/insufficient|scope|permission/i.test(detail)) {
        throw new GmailError(
          "INVALID_CREDENTIALS",
          "Gmail permissions are missing. Reconnect Gmail and allow send and read access."
        );
      }
      throw new GmailError(
        "INVALID_CREDENTIALS",
        `Gmail rejected the request${detail ? `: ${detail}` : "."}`
      );
    }

    if (error.code === 429 || isGmailQuotaError(error)) {
      throw new GmailError(
        "QUOTA_EXCEEDED",
        gmailQuotaMessage("send")
      );
    }

    throw new GmailError(
      "SEND_FAILED",
      `Failed to send email via Gmail: ${detail || error.message}`
    );
  }
}

/**
 * Get message status from Gmail
 */
export async function getMessageStatus(
  credentials: GmailCredentials,
  messageId: string
): Promise<{
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
}> {
  const oauth2Client = createOAuth2Client(credentials);
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });

  try {
    const response = await callGmail(credentials, "read", () => gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "metadata",
      metadataHeaders: ["Subject", "To", "From"],
    }));

    return {
      id: response.data.id!,
      threadId: response.data.threadId!,
      labelIds: response.data.labelIds || [],
      snippet: response.data.snippet || "",
    };
  } catch (error: any) {
    if (error instanceof GmailError) throw error;
    if (error.code === 401 || error.code === 403) {
      throw new GmailError(
        "INVALID_CREDENTIALS",
        "Gmail credentials are invalid or expired"
      );
    }

    throw new GmailError(
      "NETWORK_ERROR",
      `Failed to get message status: ${error.message}`
    );
  }
}

const THREAD_METADATA_HEADERS = [
  "From",
  "To",
  "Subject",
  "Date",
  "Message-ID",
  "References",
  "In-Reply-To",
  "Auto-Submitted",
  "X-Autoreply",
  "X-Automated-Reply",
  "Precedence",
  "List-Id",
  "X-Failed-Recipients",
  "Content-Type",
  "Return-Path"
];

/**
 * List messages in a thread
 */
export async function getThread(
  credentials: GmailCredentials,
  threadId: string
): Promise<any[]> {
  const oauth2Client = createOAuth2Client(credentials);
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });

  try {
    const response = await callGmail(credentials, "read", () => gmail.users.threads.get({
      userId: "me",
      id: threadId,
      format: "metadata",
      metadataHeaders: THREAD_METADATA_HEADERS
    }));

    return response.data.messages || [];
  } catch (error: any) {
    if (error instanceof GmailError) throw error;
    if (error.code === 401 || error.code === 403) {
      throw new GmailError(
        "INVALID_CREDENTIALS",
        "Gmail credentials are invalid or expired"
      );
    }

    throw new GmailError(
      "NETWORK_ERROR",
      `Failed to get thread: ${error.message}`
    );
  }
}

/**
 * Check if a thread has replies (for follow-up logic)
 */
export async function hasThreadReplies(
  credentials: GmailCredentials,
  threadId: string,
  originalMessageId: string
): Promise<boolean> {
  try {
    const messages = await getThread(credentials, threadId);
    return messages.length > 1 && messages.some(msg => msg.id !== originalMessageId);
  } catch (error) {
    console.error("Failed to check thread replies:", error);
    return false;
  }
}

function messageHeaderValue(headers: Array<{ name?: string | null; value?: string | null }> | undefined, name: string): string {
  const found = headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase());
  return found?.value?.trim() ?? "";
}

function emailAddressOf(fromHeader: string): string {
  const angle = /<([^>]+)>/.exec(fromHeader);
  return (angle?.[1] ?? fromHeader).trim().toLowerCase();
}

function isAutomatedMail(headers: Array<{ name?: string | null; value?: string | null }> | undefined): boolean {
  // Vacation responders and mailing-list/bulk mail are not a human reply —
  // they must never cancel (or fake-cancel) a follow-up.
  if (messageHeaderValue(headers, "X-Autoreply") || messageHeaderValue(headers, "X-Automated-Reply")) return true;
  const submitted = messageHeaderValue(headers, "Auto-Submitted").toLowerCase();
  if (submitted && submitted !== "no") return true;
  const precedence = messageHeaderValue(headers, "Precedence").toLowerCase();
  if (["bulk", "junk", "list"].includes(precedence)) return true;
  if (messageHeaderValue(headers, "List-Id")) return true;
  return false;
}

function isBounceMetadataMessage(message: any): boolean {
  const headers = (message?.payload?.headers ?? []) as Array<{ name?: string | null; value?: string | null }>;
  if (looksLikeBounceHeaders(headers)) return true;
  const snippet = String(message?.snippet ?? "");
  return /delivery status notification|undelivered mail returned to sender|mail delivery failed|address not found|mailer-daemon/i.test(snippet);
}

/**
 * Did this recipient reply to us since the original email was sent?
 * Two independent signals, either is enough:
 *  1. Thread: any other message in the Gmail thread of the original send
 *     (covers normal Re: replies, including the user replying themselves).
 *  2. Sender: any later INBOX message actually From this exact address
 *     (covers replies that start a brand-new thread). Automated mail
 *     (vacation responders, lists, bulk) doesn't count as a reply.
 * Fails open (false) on Gmail errors, matching hasThreadReplies.
 */
export async function hasRecipientReplied(
  credentials: GmailCredentials,
  input: { threadId?: string | null; originalMessageId?: string | null; recipientEmail: string; since: Date }
): Promise<boolean> {
  const recipient = input.recipientEmail.trim().toLowerCase();
  try {
    if (input.threadId && input.originalMessageId) {
      try {
        const threadMessages = await getThread(credentials, input.threadId);
        if (threadMessages.some((msg) => {
          if (msg.id === input.originalMessageId) return false;
          // Bounce notifications live in the same thread but are NOT replies.
          if (isBounceMetadataMessage(msg)) return false;
          const headers = (msg.payload?.headers ?? []) as Array<{ name?: string | null; value?: string | null }>;
          return !isAutomatedMail(headers);
        })) return true;
      } catch (error) {
        if (error instanceof GmailError && error.code === "QUOTA_EXCEEDED") return false;
        // Thread gone/unreadable (deleted mail, stale id) — fall through
        // to the sender check instead of giving up entirely.
      }
    }

    const oauth2Client = createOAuth2Client(credentials);
    const gmail = google.gmail({ version: "v1", auth: oauth2Client });
    const afterEpoch = Math.floor(input.since.getTime() / 1000);
    const list = await callGmail(credentials, "read", () => gmail.users.messages.list({
      userId: "me",
      q: `from:${recipient} after:${afterEpoch}`,
      maxResults: 5
    }));
    for (const stub of list.data.messages ?? []) {
      if (!stub?.id || stub.id === input.originalMessageId) continue;
      const detail = await callGmail(credentials, "read", () => gmail.users.messages.get({
        userId: "me",
        id: stub.id!,
        format: "metadata",
        metadataHeaders: [
          "From",
          "Subject",
          "Date",
          "Auto-Submitted",
          "X-Autoreply",
          "X-Automated-Reply",
          "Precedence",
          "List-Id",
          "Content-Type",
          "X-Failed-Recipients"
        ]
      }));
      const headers = detail.data.payload?.headers ?? [];
      if (isBounceMetadataMessage(detail.data)) continue;
      if (emailAddressOf(messageHeaderValue(headers, "From")) !== recipient) continue;
      if (!(detail.data.labelIds ?? []).includes("INBOX")) continue;
      const receivedAt = Number(detail.data.internalDate ?? 0);
      if (receivedAt && receivedAt <= input.since.getTime()) continue;
      if (isAutomatedMail(headers)) continue;
      return true;
    }
    return false;
  } catch (error) {
    console.warn("Failed to check recipient replies:", error instanceof Error ? error.message : error);
    return false;
  }
}

export interface InboxReplyMatch {
  senderEmail: string;
  messageId: string;
  threadId: string;
  from: string;
  receivedAt: Date;
}

const INBOX_REPLY_SEARCH_BATCH_SIZE = 12;
const INBOX_REPLY_SEARCH_MAX_RESULTS = 50;

/**
 * Build one Gmail search covering several candidate senders. Gmail's braces
 * syntax ORs the `from:` terms, replacing N separate list requests with one.
 */
export function buildInboxReplySearchQuery(emails: string[], afterEpoch: number): string {
  return `after:${afterEpoch} {${emails.map((email) => `from:${email}`).join(" ")}}`;
}

/**
 * Find real (non-automated) replies from many recipient addresses in one pass.
 * Senders are grouped into a handful of OR'd `from:` Gmail searches instead
 * of one search per address; metadata is read only for returned messages.
 * Replies that started a brand-new thread are covered because the search
 * looks at the sender rather than the original thread id.
 */
export async function findInboxRepliesBySender(
  credentials: GmailCredentials,
  senders: Array<{ email: string; since: Date }>,
  options?: { concurrency?: number; gmailClient?: ReturnType<typeof google.gmail> }
): Promise<InboxReplyMatch[]> {
  const gmail = options?.gmailClient ?? google.gmail({ version: "v1", auth: createOAuth2Client(credentials) });
  const results: InboxReplyMatch[] = [];
  const unique = new Map<string, Date>();
  for (const sender of senders) {
    const email = sender.email.trim().toLowerCase();
    if (!/^[^\s@{}()]+@[^\s@{}()]+\.[^\s@{}()]+$/.test(email)) continue;
    const previous = unique.get(email);
    if (!previous || sender.since.getTime() < previous.getTime()) unique.set(email, sender.since);
  }
  const entries = [...unique.entries()];
  if (entries.length === 0) return results;

  const batches: Array<{ emails: string[]; query: string }> = [];
  for (let index = 0; index < entries.length; index += INBOX_REPLY_SEARCH_BATCH_SIZE) {
    const chunk = entries.slice(index, index + INBOX_REPLY_SEARCH_BATCH_SIZE);
    const earliest = Math.min(...chunk.map(([, since]) => since.getTime()));
    const afterEpoch = Math.max(0, Math.floor((earliest - 60_000) / 1000));
    batches.push({
      emails: chunk.map(([email]) => email),
      query: buildInboxReplySearchQuery(chunk.map(([email]) => email), afterEpoch)
    });
  }

  let cursor = 0;
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 3, batches.length));

  async function checkBatch(batch: { emails: string[]; query: string }) {
    let response;
    try {
      response = await callGmail(credentials, "read", () => gmail.users.messages.list({
        userId: "me",
        q: batch.query,
        maxResults: INBOX_REPLY_SEARCH_MAX_RESULTS
      }));
    } catch (error) {
      if (error instanceof GmailError && error.code === "QUOTA_EXCEEDED") throw error;
      // One malformed/failed batch must not abort the whole inbox sync.
      return;
    }
    const resolved = new Set<string>();
    for (const stub of response.data.messages ?? []) {
      if (resolved.size >= batch.emails.length) break;
      if (!stub?.id) continue;
      try {
        const detail = await callGmail(credentials, "read", () => gmail.users.messages.get({
          userId: "me",
          id: stub.id!,
          format: "metadata",
          metadataHeaders: [
            "From",
            "Auto-Submitted",
            "X-Autoreply",
            "X-Automated-Reply",
            "Precedence",
            "List-Id"
          ]
        }));
        const labels = detail.data.labelIds ?? [];
        if (labels.includes("SPAM") || labels.includes("TRASH")) continue;
        if (isBounceMetadataMessage(detail.data)) continue;
        const headers = detail.data.payload?.headers ?? [];
        const fromEmail = emailAddressOf(messageHeaderValue(headers, "From"));
        const since = unique.get(fromEmail);
        if (!since) continue;
        if (isAutomatedMail(headers)) continue;
        const internal = Number(detail.data.internalDate ?? 0);
        const receivedAt = internal > 0
          ? new Date(internal)
          : new Date(messageHeaderValue(headers, "Date") || Date.now());
        if (!Number.isFinite(receivedAt.getTime())) continue;
        if (receivedAt.getTime() <= since.getTime() - 60_000) continue;
        results.push({
          senderEmail: fromEmail,
          messageId: stub.id,
          threadId: detail.data.threadId ?? stub.threadId ?? "",
          from: messageHeaderValue(headers, "From"),
          receivedAt
        });
        resolved.add(fromEmail);
      } catch (error) {
        if (error instanceof GmailError && error.code === "QUOTA_EXCEEDED") throw error;
        // One unreadable message must not hide the other search results.
      }
    }
  }

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor++];
        if (batch) await checkBatch(batch);
      }
    })
  );
  return results;
}

export interface GmailThreadMessage {
  id: string;
  threadId: string;
  rfcMessageId: string;
  references: string[];
  from: string;
  fromName: string;
  to: string;
  subject: string;
  snippet: string;
  body: string;
  receivedAt: string;
  isFromMe: boolean;
  isAutomated: boolean;
  isBounce: boolean;
  bounce: ParsedBounce | null;
}

function decodeGmailBody(data: string): string {
  try {
    return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function gmailPayloadText(payload: any): string {
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  const walk = (part: any) => {
    if (!part || typeof part !== "object") return;
    const mime = String(part.mimeType ?? "").toLowerCase();
    const data = part.body?.data;
    if (typeof data === "string" && data) {
      const decoded = decodeGmailBody(data);
      if (mime === "text/plain" && decoded.trim()) textParts.push(decoded);
      else if (mime === "text/html" && decoded.trim()) htmlParts.push(decoded);
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  };
  walk(payload);
  if (textParts.length > 0) return textParts.join("\n").replace(/\r\n/g, "\n").trim();
  if (htmlParts.length > 0) return htmlParts.map(htmlToPlainText).filter(Boolean).join("\n\n").trim();
  return "";
}

/** Delivery-status / embedded-original parts used only for bounce parsing. */
function gmailPayloadBounceText(payload: any): string {
  const parts: string[] = [];
  const walk = (part: any) => {
    if (!part || typeof part !== "object") return;
    const mime = String(part.mimeType ?? "").toLowerCase();
    const data = part.body?.data;
    if (typeof data === "string" && data) {
      const decoded = decodeGmailBody(data);
      if (
        decoded.trim()
        && (
          mime === "message/delivery-status"
          || mime === "message/rfc822"
          || mime === "text/rfc822-headers"
          || mime === "text/plain"
        )
      ) {
        parts.push(decoded);
      }
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  };
  walk(payload);
  return [...new Set(parts)].join("\n").replace(/\r\n/g, "\n").trim();
}

/**
 * Strip the quoted copy of our original email from a reply so the thread
 * reads like Gmail's collapsed quotes. Falls back to the full text when
 * stripping would remove everything.
 */
export function cleanReplyBody(raw: string): string {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  const lines = text.split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const trimmed = line.trim();
    if (/^On\s+.+\s+wrote:\s*$/i.test(trimmed)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed)) break;
    if (/^_{5,}\s*$/.test(trimmed)) break;
    if (/^>{1,}/.test(trimmed)) continue;
    // Gmail's mobile/desktop "From: ..." quote header followed by Sent/Date.
    if (
      /^From:\s+.+$/i.test(trimmed)
      && index + 1 < lines.length
      && /^(Sent|Date):\s+/i.test((lines[index + 1] ?? "").trim())
    ) {
      break;
    }
    kept.push(line.replace(/\s+$/, ""));
  }
  const cleaned = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return cleaned || text;
}

function parseGmailThreadMessage(message: any, accountEmail: string): GmailThreadMessage | null {
  if (!message?.id) return null;
  const headers = (message.payload?.headers ?? []) as Array<{ name?: string | null; value?: string | null }>;
  const from = messageHeaderValue(headers, "From");
  const fromEmail = emailAddressOf(from);
  const nameMatch = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/.exec(from);
  const internal = Number(message.internalDate ?? 0);
  const dateHeader = messageHeaderValue(headers, "Date");
  const parsedDate = internal > 0 ? new Date(internal) : new Date(dateHeader || Date.now());
  const receivedAt = Number.isFinite(parsedDate.getTime()) ? parsedDate : new Date();
  const body = gmailPayloadText(message.payload) || (typeof message.snippet === "string" ? message.snippet : "");
  const bounceText = [body, gmailPayloadBounceText(message.payload)].filter(Boolean).join("\n");
  const bounce = parseBounceContent({ headers, text: bounceText });
  return {
    id: message.id,
    threadId: message.threadId ?? "",
    rfcMessageId: messageHeaderValue(headers, "Message-ID"),
    references: messageHeaderValue(headers, "References").split(/\s+/).filter(Boolean),
    from,
    fromName: nameMatch?.[1]?.trim() ?? "",
    to: messageHeaderValue(headers, "To"),
    subject: messageHeaderValue(headers, "Subject"),
    snippet: typeof message.snippet === "string" ? message.snippet : "",
    body,
    receivedAt: receivedAt.toISOString(),
    isFromMe: fromEmail === accountEmail.trim().toLowerCase(),
    isAutomated: isAutomatedMail(headers) || Boolean(bounce),
    isBounce: Boolean(bounce),
    bounce
  };
}

/**
 * Extract a parsed bounce from a Gmail full-format message. The message must
 * have any delivery-status attachment bodies already decoded.
 */
export function extractBounceFromGmailMessage(message: any): ParsedBounce | null {
  if (!message?.id) return null;
  const headers = (message.payload?.headers ?? []) as EmailHeader[];
  const text = [
    gmailPayloadText(message.payload),
    gmailPayloadBounceText(message.payload),
    typeof message.snippet === "string" ? message.snippet : ""
  ].filter(Boolean).join("\n");
  return parseBounceContent({ headers, text });
}

async function hydrateBounceParts(
  gmail: ReturnType<typeof google.gmail>,
  credentials: GmailCredentials,
  message: any
): Promise<void> {
  const relevant = new Set([
    "message/delivery-status",
    "message/rfc822",
    "text/rfc822-headers",
    "text/plain",
    "text/html"
  ]);
  const walk = async (part: any) => {
    if (!part || typeof part !== "object") return;
    const mime = String(part.mimeType ?? "").toLowerCase();
    if (
      relevant.has(mime)
      && !part.body?.data
      && part.body?.attachmentId
      && message.id
    ) {
      try {
        const attachment = await callGmail(credentials, "read", () => gmail.users.messages.attachments.get({
          userId: "me",
          messageId: message.id,
          id: part.body.attachmentId
        }));
        if (attachment.data?.data) {
          part.body = { ...part.body, data: attachment.data.data };
        }
      } catch (error) {
        if (error instanceof GmailError && error.code === "QUOTA_EXCEEDED") throw error;
        // A missing attachment must not hide the rest of the bounce.
      }
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) await walk(child);
    }
  };
  await walk(message.payload);
}

export interface GmailBounceMatch {
  messageId: string;
  threadId: string;
  receivedAt: Date;
  from: string;
  subject: string;
  snippet: string;
  bounce: ParsedBounce;
}

/**
 * Search the mailbox for Delivery Status Notification / bounce messages
 * received since `since`. Covers Gmail/Google Workspace plus common
 * mailer-daemon / postmaster formats from other providers.
 */
export async function findBounceMessages(
  credentials: GmailCredentials,
  input: {
    since: Date;
    maxResults?: number;
    /** Cap full message reads per scan so one scan can't exhaust the quota. */
    maxReads?: number;
    /** Previously examined bounce-search message IDs to skip. */
    skipMessageIds?: Set<string>;
    /** Called after a message is successfully fetched and inspected. */
    onMessageExamined?: (messageId: string) => void;
    /** Injectable for mocked/read-only tests. */
    gmailClient?: ReturnType<typeof google.gmail>;
  }
): Promise<GmailBounceMatch[]> {
  const gmail = input.gmailClient ?? google.gmail({ version: "v1", auth: createOAuth2Client(credentials) });
  const afterEpoch = Math.max(0, Math.floor((input.since.getTime() - 60_000) / 1000));
  const query = `in:anywhere after:${afterEpoch} {from:mailer-daemon from:postmaster from:mail-delivery-subsystem from:"Mail Delivery Subsystem" subject:"Delivery Status Notification" subject:"Undelivered Mail" subject:"Mail delivery failed" subject:"Returned mail" subject:"Failure Notice" subject:"Delivery has failed"}`;
  const listed = await callGmail(credentials, "read", () => gmail.users.messages.list({
    userId: "me",
    q: query,
    maxResults: Math.max(1, Math.min(input.maxResults ?? 100, 200))
  }));
  const skip = input.skipMessageIds ?? new Set<string>();
  const maxReads = Math.max(1, input.maxReads ?? 25);
  const stubs = (listed.data.messages ?? [])
    .filter((stub) => Boolean(stub?.id) && !skip.has(stub.id!))
    .slice(0, maxReads);
  const results: GmailBounceMatch[] = [];
  const concurrency = Math.max(1, Math.min(4, stubs.length || 1));
  let cursor = 0;

  async function readStub(stub: { id?: string | null }) {
    if (!stub.id) return;
    try {
      const detail = await callGmail(credentials, "read", () => gmail.users.messages.get({
        userId: "me",
        id: stub.id!,
        format: "full"
      }));
      const labels = detail.data.labelIds ?? [];
      if (labels.includes("TRASH")) return;
      await hydrateBounceParts(gmail, credentials, detail.data);
      input.onMessageExamined?.(stub.id);
      const bounce = extractBounceFromGmailMessage(detail.data);
      if (!bounce || !bounce.permanent) return;
      const headers = (detail.data.payload?.headers ?? []) as EmailHeader[];
      const internal = Number(detail.data.internalDate ?? 0);
      const receivedAt = internal > 0
        ? new Date(internal)
        : new Date(messageHeaderValue(headers, "Date") || Date.now());
      if (!Number.isFinite(receivedAt.getTime())) return;
      if (receivedAt.getTime() < input.since.getTime() - 60_000) return;
      results.push({
        messageId: detail.data.id ?? stub.id,
        threadId: detail.data.threadId ?? "",
        receivedAt,
        from: messageHeaderValue(headers, "From"),
        subject: messageHeaderValue(headers, "Subject"),
        snippet: typeof detail.data.snippet === "string" ? detail.data.snippet : "",
        bounce
      });
    } catch (error) {
      if (error instanceof GmailError && error.code === "QUOTA_EXCEEDED") throw error;
      // One unreadable bounce must not abort the scan.
    }
  }

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < stubs.length) {
        const stub = stubs[cursor++];
        if (stub) await readStub(stub);
      }
    })
  );
  return results.sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

/**
 * Read a Gmail thread (plus any later inbox reply from the recipient in a
 * brand-new thread) with full message bodies. Used by the Follow-ups inbox
 * to render the conversation and show replies.
 *
 * Fails only when both the thread and the inbox lookup fail; either source
 * alone is enough to show something useful.
 */
export async function fetchThreadConversation(
  credentials: GmailCredentials,
  input: {
    accountEmail: string;
    threadId?: string | null;
    originalMessageId?: string | null;
    recipientEmail?: string | null;
    since: Date;
  }
): Promise<GmailThreadMessage[]> {
  const oauth2Client = createOAuth2Client(credentials);
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });
  const found = new Map<string, GmailThreadMessage>();
  let threadError: unknown = null;
  let inboxError: unknown = null;
  const sinceMs = input.since.getTime();
  const recipient = input.recipientEmail?.trim().toLowerCase() ?? "";
  let threadHasReply = false;
  const isQuotaError = (error: unknown) =>
    error instanceof GmailError && error.code === "QUOTA_EXCEEDED";

  if (input.threadId) {
    try {
      const response = await callGmail(credentials, "read", () => gmail.users.threads.get({
        userId: "me",
        id: input.threadId!,
        format: "full"
      }));
      for (const message of response.data.messages ?? []) {
        await hydrateBounceParts(gmail, credentials, message);
        const parsed = parseGmailThreadMessage(message, input.accountEmail);
        if (!parsed) continue;
        found.set(parsed.id, parsed);
        if (
          recipient
          && !parsed.isFromMe
          && !parsed.isBounce
          && !parsed.isAutomated
          && emailAddressOf(parsed.from) === recipient
          && new Date(parsed.receivedAt).getTime() >= sinceMs - 60_000
        ) {
          threadHasReply = true;
        }
      }
    } catch (error) {
      if (isQuotaError(error)) throw error;
      threadError = error;
    }
  }

  // Only search the whole inbox when the thread didn't already show their
  // reply. This saves a search (and often another metadata/full read) every
  // time a replied conversation is opened.
  if (recipient && !threadHasReply) {
    try {
      const afterEpoch = Math.floor(sinceMs / 1000);
      const list = await callGmail(credentials, "read", () => gmail.users.messages.list({
        userId: "me",
        q: `from:${recipient} after:${afterEpoch}`,
        maxResults: 10
      }));
      const extraThreadIds = new Set<string>();
      for (const stub of list.data.messages ?? []) {
        if (!stub?.id || found.has(stub.id)) continue;
        try {
          const detail = await callGmail(credentials, "read", () => gmail.users.messages.get({
            userId: "me",
            id: stub.id!,
            format: "full"
          }));
          await hydrateBounceParts(gmail, credentials, detail.data);
          const labels = detail.data.labelIds ?? [];
          if (!labels.includes("INBOX")) continue;
          const parsed = parseGmailThreadMessage(detail.data, input.accountEmail);
          if (!parsed || parsed.isFromMe || parsed.isAutomated) continue;
          if (emailAddressOf(parsed.from) !== recipient) continue;
          if (new Date(parsed.receivedAt).getTime() <= sinceMs) continue;
          found.set(parsed.id, parsed);
          // If their reply started a new thread, include our later replies
          // in that thread too so the conversation stays complete.
          if (parsed.threadId && (threadError || parsed.threadId !== input.threadId)) {
            extraThreadIds.add(parsed.threadId);
          }
        } catch (error) {
          if (isQuotaError(error)) throw error;
          // One unreadable inbox message should not hide the rest.
        }
      }
      for (const extraThreadId of extraThreadIds) {
        try {
          const response = await callGmail(credentials, "read", () => gmail.users.threads.get({
            userId: "me",
            id: extraThreadId,
            format: "full"
          }));
          for (const message of response.data.messages ?? []) {
            await hydrateBounceParts(gmail, credentials, message);
            const parsed = parseGmailThreadMessage(message, input.accountEmail);
            if (parsed) found.set(parsed.id, parsed);
          }
        } catch (error) {
          if (isQuotaError(error)) throw error;
          // The inbound reply itself still renders even if its thread fails.
        }
      }
    } catch (error) {
      if (isQuotaError(error)) throw error;
      inboxError = error;
    }
  }

  if (found.size === 0 && (threadError || inboxError)) {
    const error = threadError ?? inboxError;
    if (error instanceof GmailError) throw error;
    const message = error instanceof Error ? error.message : "Could not load this conversation from Gmail.";
    const code = (error as { code?: number; response?: { status?: number } } | null)?.code
      ?? (error as { response?: { status?: number } } | null)?.response?.status;
    if (code === 401 || code === 403) {
      throw new GmailError("INVALID_CREDENTIALS", "Gmail credentials are invalid or expired. Reconnect Gmail in Settings.");
    }
    throw new GmailError("NETWORK_ERROR", message);
  }

  return [...found.values()].sort(
    (a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime()
  );
}
