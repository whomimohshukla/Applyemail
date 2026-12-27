/**
 * Campaigns API Client
 * All campaign-related API calls
 */

const API_BASE = '/api/v1';

/** Turn a failed response into an Error that also carries the HTTP status. */
async function toApiError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  const error = new Error(body?.error ?? fallback) as Error & { status?: number };
  error.status = response.status;
  return error;
}

export interface CampaignMessage {
  id: string;
  contactId: string;
  campaignId: string | null;
  subject: string;
  body: string;
  status: string;
  sentAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  error?: string | null;
  metadata?: {
    includeResume?: boolean;
    resumeFileName?: string | null;
    renderedBody?: string;
    followUp?: { subject?: string; body?: string } | null;
  } | null;
  followUps?: Array<{
    id: string;
    status: string;
    scheduledFor: string;
    sentAt?: string | null;
    subject?: string | null;
    body?: string | null;
    cancelReason?: string | null;
  }>;
}

export interface CampaignCompany {
  id: string;
  name: string;
  website?: string | null;
  industry?: string | null;
  location?: string | null;
}

export interface Campaign {
  id: string;
  name: string;
  subject: string;
  templateBody: string;
  status: 'DRAFT' | 'SCHEDULED' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'CANCELLED';
  includeResume: boolean;
  delayBetweenEmails: number;
  followUpEnabled: boolean;
  followUpDays: number;
  followUpTemplate?: string;
  targetCount: number;
  sentCount: number;
  replyCount: number;
  createdAt: string;
  startedAt?: string;
  /** First recipient's company — campaigns are always single-company. */
  company?: CampaignCompany | null;
  contacts?: Array<{
    id: string;
    status: string;
    sentAt?: string | null;
    contact: {
      id: string;
      fullName: string;
      email: string | null;
      emails?: string[];
      position?: string | null;
      companyLeadId?: string | null;
      companyLead?: CampaignCompany | null;
    };
  }>;
  messages?: CampaignMessage[];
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

export interface BulkRecipientRequest {
  email: string;
  name?: string;
  company?: string;
}

export interface CreateCampaignRequest {
  name: string;
  subject: string;
  templateBody: string;
  includeResume?: boolean;
  delayBetweenEmails?: number;
  followUpEnabled?: boolean;
  followUpDays?: number;
  followUpTemplate?: string;
  contactIds: string[];
  /** Paste-a-list recipients; the server finds or creates their contacts/companies. */
  bulkRecipients?: BulkRecipientRequest[];
}

export async function createCampaign(data: CreateCampaignRequest): Promise<{ success: boolean; campaign: Campaign }> {
  const response = await fetch(`${API_BASE}/campaigns`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to create campaign');
  }

  return response.json();
}

export async function getCampaigns(status?: string): Promise<{ campaigns: Campaign[] }> {
  const params = status ? `?status=${status}` : '';
  const response = await fetch(`${API_BASE}/campaigns${params}`, {
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to fetch campaigns');
  }

  return response.json();
}

export async function getCampaign(campaignId: string): Promise<{ campaign: Campaign; stats: CampaignStats }> {
  const response = await fetch(`${API_BASE}/campaigns/${campaignId}`, {
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to fetch campaign');
  }

  return response.json();
}

export async function startCampaign(campaignId: string): Promise<{ success: boolean; campaign: Campaign }> {
  const response = await fetch(`${API_BASE}/campaigns/${campaignId}/start`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to start campaign');
  }

  return response.json();
}

export async function pauseCampaign(campaignId: string): Promise<{ success: boolean; campaign: Campaign }> {
  const response = await fetch(`${API_BASE}/campaigns/${campaignId}/pause`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to pause campaign');
  }

  return response.json();
}

export async function cancelCampaign(campaignId: string): Promise<{ success: boolean }> {
  const response = await fetch(`${API_BASE}/campaigns/${campaignId}/cancel`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to cancel campaign');
  }

  return response.json();
}

export async function getCampaignStats(campaignId: string): Promise<CampaignStats> {
  const response = await fetch(`${API_BASE}/campaigns/${campaignId}/stats`, {
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to fetch campaign stats');
  }

  return response.json();
}

export async function deleteCampaign(campaignId: string): Promise<{ success: boolean }> {
  const response = await fetch(`${API_BASE}/campaigns/${campaignId}`, {
    method: 'DELETE',
    credentials: 'include',
  });

  if (!response.ok) {
    throw await toApiError(response, 'Failed to delete campaign');
  }

  return response.json();
}

export interface SentFollowUp {
  id: string;
  status: string;
  scheduledFor: string;
  sentAt: string | null;
  subject: string | null;
  body: string | null;
  cancelReason: string | null;
}

export interface SentMessage {
  id: string;
  subject: string;
  body: string;
  status: string;
  sentAt: string;
  bodyIncludesSignature: boolean;
  recipientEmail: string | null;
  bounceReason?: string | null;
  campaign: { id: string; name: string; status: string } | null;
  resumeAttached: boolean;
  resumeFileName: string | null;
  coverLetterAttached: boolean;
  followUp: SentFollowUp | null;
}

export interface SentContact {
  id: string;
  fullName: string;
  email: string | null;
  emails: string[];
  position: string | null;
  messages: SentMessage[];
  lastSentAt: string;
}

export interface SentCompany {
  id: string;
  name: string;
  website: string | null;
  industry: string | null;
  contacts: SentContact[];
  messageCount: number;
  lastSentAt: string;
}

export interface SentHistory {
  companies: SentCompany[];
  totals: {
    messages: number;
    companies: number;
    people: number;
    resumes: number;
    replies: number;
  };
}

export async function getSentHistory(): Promise<SentHistory> {
  const response = await fetch(`${API_BASE}/campaigns/sent`, {
    credentials: 'include',
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Failed to load sent emails');
  }

  return response.json();
}

export async function cancelScheduledFollowUp(followUpId: string): Promise<void> {
  const response = await fetch(`${API_BASE}/research/follow-ups/${encodeURIComponent(followUpId)}/cancel`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Could not cancel this follow-up.');
  }
}

export interface CampaignTemplateDraft {
  subject: string;
  body: string;
  followUpSubject: string;
  followUpBody: string;
}

export async function generateCampaignTemplate(input: {
  leadId: string;
  contactId: string;
  modelId?: string;
  recipientType?: string;
}): Promise<{ modelId: string; companyName: string; draft: CampaignTemplateDraft }> {
  const response = await fetch(`${API_BASE}/campaigns/draft-template`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Could not write the campaign email');
  }

  return response.json();
}

export async function generateRecipientMessage(
  campaignId: string,
  contactId: string,
  modelId?: string,
  recipientType?: string
): Promise<{ modelId: string; draft: CampaignTemplateDraft }> {
  const response = await fetch(
    `${API_BASE}/campaigns/${campaignId}/contacts/${contactId}/message/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ modelId, ...(recipientType ? { recipientType } : {}) }),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Could not write this email');
  }

  return response.json();
}

export async function saveRecipientMessage(
  campaignId: string,
  contactId: string,
  input: {
    subject: string;
    body: string;
    followUpSubject?: string;
    followUpBody?: string;
  }
): Promise<{ message: CampaignMessage }> {
  const response = await fetch(
    `${API_BASE}/campaigns/${campaignId}/contacts/${contactId}/message`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(input),
    }
  );

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Could not save this email');
  }

  return response.json();
}
