/**
 * Follow-ups inbox API client.
 * Separate section: every sent email with its follow-up state, replies and
 * actions to schedule / reschedule / send now / cancel the single follow-up.
 */

const API_BASE = "/api/v1";

async function parseResponse<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) {
    throw new Error(body?.error || fallback);
  }
  return body as T;
}

export interface InboxFollowUp {
  id: string;
  status: string;
  scheduledFor: string;
  sentAt: string | null;
  subject: string | null;
  body: string | null;
  cancelReason: string | null;
  canCancel: boolean;
  canEdit: boolean;
  canSendNow: boolean;
}

export type FollowUpState = "none" | "scheduled" | "sent" | "cancelled" | "skipped";

export interface InboxConversation {
  id: string;
  subject: string;
  snippet: string;
  body: string;
  sentAt: string;
  status: string;
  recipientEmail: string | null;
  gmailThreadId: string | null;
  contact: {
    id: string;
    fullName: string;
    email: string | null;
    emails: string[];
    position: string | null;
  };
  company: {
    id: string;
    name: string;
    website: string | null;
    industry: string | null;
  } | null;
  campaign: { id: string; name: string } | null;
  resumeAttached: boolean;
  resumeFileName: string | null;
  replied: boolean;
  repliedAt: string | null;
  bounced?: boolean;
  bouncedAt?: string | null;
  bounceReason?: string | null;
  bounceCode?: string | null;
  followUpState: FollowUpState;
  followUp: InboxFollowUp | null;
  canSchedule: boolean;
  lastActivityAt: string;
}

export interface InboxResponse {
  conversations: InboxConversation[];
  totals: {
    all: number;
    needsFollowUp: number;
    scheduled: number;
    sent: number;
    replied: number;
    cancelled: number;
    bounced?: number;
  };
  emailAccount: {
    connected: boolean;
    email: string | null;
  };
}

export interface ThreadTimelineItem {
  id: string;
  type: "original" | "followup" | "reply" | "bounce";
  direction: "out" | "in";
  subject: string;
  body: string;
  from: string | null;
  fromName?: string;
  to: string | null;
  at: string;
  resumeAttached?: boolean;
  resumeFileName?: string | null;
  snippet?: string;
}

export interface ThreadReply {
  id: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  receivedAt: string;
  body: string;
  snippet: string;
}

export interface ThreadResponse {
  conversation: InboxConversation;
  timeline: ThreadTimelineItem[];
  replies: ThreadReply[];
  gmailError: string | null;
}

export interface FollowUpDraft {
  subject: string;
  body: string;
  days: number;
}

export interface ReplyDraft {
  subject: string;
  body: string;
}

export interface SentReply {
  id: string;
  threadId: string;
  to: string;
  subject: string;
  body: string;
  sentAt: string;
}

export interface FollowUpActionInput {
  action: "schedule" | "send_now";
  days?: number;
  subject?: string;
  body?: string;
}

export interface SavedFollowUp {
  id: string;
  status: string;
  scheduledFor: string;
  sentAt: string | null;
  subject: string | null;
  body: string | null;
  cancelReason: string | null;
}

export interface InboxActivityItem {
  id: string;
  type: "reply_received" | "follow_up_sent" | "follow_up_scheduled" | "follow_up_closed" | "needs_follow_up";
  messageId: string;
  at: string;
  title: string;
  description: string;
  href: string;
}

export interface InboxActivityResponse {
  totals: InboxResponse["totals"];
  recent: InboxActivityItem[];
  actionable: InboxActivityItem[];
  generatedAt: string;
  emailAccount: { connected: boolean; email: string | null };
}

export async function getInboxActivity(): Promise<InboxActivityResponse> {
  const response = await fetch(`${API_BASE}/research/inbox/activity`, {
    credentials: "include"
  });
  return parseResponse<InboxActivityResponse>(response, "Could not load your activity.");
}

export async function getFollowUpInbox(options?: { refresh?: boolean }): Promise<InboxResponse> {
  const url = options?.refresh
    ? `${API_BASE}/research/inbox?refresh=1`
    : `${API_BASE}/research/inbox`;
  const response = await fetch(url, {
    credentials: "include"
  });
  return parseResponse<InboxResponse>(response, "Could not load your follow-ups.");
}

export async function getFollowUpThread(messageId: string): Promise<ThreadResponse> {
  const response = await fetch(`${API_BASE}/research/inbox/${encodeURIComponent(messageId)}`, {
    credentials: "include"
  });
  return parseResponse<ThreadResponse>(response, "Could not load this conversation.");
}

export async function generateFollowUpDraft(messageId: string): Promise<FollowUpDraft> {
  const response = await fetch(
    `${API_BASE}/research/inbox/${encodeURIComponent(messageId)}/follow-up/draft`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }
  );
  const data = await parseResponse<{ draft: FollowUpDraft }>(response, "Could not write a follow-up right now.");
  return data.draft;
}

export async function saveFollowUp(
  messageId: string,
  input: FollowUpActionInput
): Promise<{ followUp: SavedFollowUp }> {
  const response = await fetch(
    `${API_BASE}/research/inbox/${encodeURIComponent(messageId)}/follow-up`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }
  );
  return parseResponse<{ followUp: SavedFollowUp }>(response, "Could not save this follow-up.");
}

export async function generateReplyDraft(messageId: string): Promise<ReplyDraft> {
  const response = await fetch(
    `${API_BASE}/research/inbox/${encodeURIComponent(messageId)}/reply/draft`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }
  );
  const data = await parseResponse<{ draft: ReplyDraft }>(response, "Could not write a reply right now.");
  return data.draft;
}

export async function sendReply(
  messageId: string,
  input: { subject?: string; body: string }
): Promise<{ reply: SentReply }> {
  const response = await fetch(
    `${API_BASE}/research/inbox/${encodeURIComponent(messageId)}/reply`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }
  );
  return parseResponse<{ reply: SentReply }>(response, "Could not send this reply.");
}
