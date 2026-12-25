import { api, meRequest, TIMEOUT, type ResumeAsset, uploadResumeFile } from "./client";
import type {
  BillingSummary,
  Campaign,
  CampaignStats,
  CampaignTemplateDraft,
  CompanyDetail,
  CompanyLead,
  Contact,
  EmailAccountStatus,
  EmailDraft,
  QuickDraftRequest,
  QuickDraftResult,
  QuickPostAnalysis,
  ResearchFilters,
  ResearchModel,
  ResearchRun,
  ResearchRunSummary,
  ResumeProfile,
  ResumeRecord,
  SentHistory,
  User
} from "./types";

export const authApi = {
  me: () => meRequest<{ user: User }>(),
  sendCode: (input: { intent: "login" | "signup"; email: string; name?: string }) =>
    api.post<{ message: string }>("/auth/email/code", input),
  verifyCode: (input: { email: string; code: string }) =>
    api.post<{ user: User; sessionCookie?: string }>("/auth/email/verify", input),
  logout: () => api.post<{ message?: string }>("/auth/logout")
};

export const researchApi = {
  models: () => api.get<{ models: ResearchModel[]; aiConfigured: boolean; searchConfigured: boolean }>("/research/models"),
  resume: () => api.get<{ resume: ResumeRecord | null }>("/research/resume"),
  saveProfile: (profile: ResumeProfile) =>
    api.patch<{ resume: ResumeRecord }>("/research/resume/profile", profile),
  uploadResume: (asset: ResumeAsset, modelId: string) =>
    uploadResumeFile<{ resume: ResumeRecord }>(asset, modelId),
  preferences: () => api.get<{ preferences: ResearchFilters }>("/research/preferences"),
  savePreferences: (filters: ResearchFilters) =>
    api.put<{ preferences: ResearchFilters }>("/research/preferences", filters),
  run: (input: { prompt: string; modelId: string; filters: ResearchFilters }) =>
    api.post<{ run: ResearchRun; stages?: unknown[] }>("/research/run", input, TIMEOUT.research),
  runs: () => api.get<{ runs: ResearchRunSummary[] }>("/research/runs"),
  runById: (runId: string) => api.get<{ run: ResearchRun }>(`/research/runs/${encodeURIComponent(runId)}`)
};

export const leadsApi = {
  list: () => api.get<{ leads: CompanyLead[] }>("/research/leads"),
  detail: (leadId: string) => api.get<CompanyDetail>(`/research/leads/${encodeURIComponent(leadId)}`),
  setStatus: (leadId: string, status: CompanyLead["status"]) =>
    api.patch<{ lead: CompanyLead }>(`/research/leads/${encodeURIComponent(leadId)}`, { status }),
  discover: (leadId: string, input: { modelId?: string; maxContacts?: number } = {}) =>
    api.post<CompanyDetail & { discovered: number; emailsFound: number; warnings?: string[] }>(
      `/research/leads/${encodeURIComponent(leadId)}/discover`,
      input,
      TIMEOUT.ai
    ),
  findEmail: (leadId: string, contactId: string, input: { email?: string; emails?: string[]; primary?: string } = {}) =>
    api.post<{ contact: Contact; detail: CompanyDetail }>(
      `/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/email`,
      input,
      TIMEOUT.ai
    ),
  savePhone: (leadId: string, contactId: string, phone: string) =>
    api.post<{ contact: Contact; detail: CompanyDetail }>(
      `/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/phone`,
      { phone }
    ),
  draft: (leadId: string, contactId: string, modelId?: string, context?: string) =>
    api.post<{ draft: EmailDraft; modelId: string }>(
      `/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/draft`,
      { ...(modelId ? { modelId } : {}), ...(context?.trim() ? { context: context.trim() } : {}) },
      TIMEOUT.ai
    ),
  polish: (
    leadId: string,
    contactId: string,
    input: {
      subject: string;
      body: string;
      followUpSubject?: string;
      followUpBody?: string;
      tone: "warm" | "professional" | "concise" | "direct";
      length: "keep" | "shorter" | "much-shorter";
      instructions?: string;
      modelId?: string;
    }
  ) =>
    api.post<{ draft: EmailDraft; modelId: string }>(
      `/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/polish`,
      input,
      TIMEOUT.ai
    ),
  send: (
    leadId: string,
    contactId: string,
    input: {
      subject: string;
      body: string;
      coverLetter?: string;
      followUpSubject?: string;
      followUpBody?: string;
      followUpDays?: number;
    }
  ) =>
    api.post<{ message: unknown; followUp: unknown }>(
      `/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/send`,
      input,
      TIMEOUT.ai
    )
};

export const quickSendApi = {
  analyze: (postText: string, modelId?: string) =>
    api.post<{ analysis: QuickPostAnalysis }>(
      "/research/quick/analyze",
      { postText, ...(modelId ? { modelId } : {}) },
      TIMEOUT.ai
    ),
  draft: (input: QuickDraftRequest) => api.post<QuickDraftResult>("/research/quick/draft", input, TIMEOUT.ai)
};

export const contactsApi = {
  list: (filters: { companyLeadId?: string; email?: string; position?: string; hasEmail?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (filters.companyLeadId) params.set("companyLeadId", filters.companyLeadId);
    if (filters.email) params.set("email", filters.email);
    if (filters.position) params.set("position", filters.position);
    if (filters.hasEmail !== undefined) params.set("hasEmail", String(filters.hasEmail));
    const query = params.toString();
    return api.get<{ contacts: Contact[] }>(`/contacts/search${query ? `?${query}` : ""}`);
  },
  detail: (contactId: string) => api.get<{ contact: Contact; company: unknown }>(`/contacts/${encodeURIComponent(contactId)}`),
  setPrimaryEmail: (contactId: string, email: string) =>
    api.patch<{ contact: Contact }>(`/contacts/${encodeURIComponent(contactId)}/primary-email`, { email })
};

export const campaignsApi = {
  list: (status?: string) =>
    api.get<{ campaigns: Campaign[] }>(`/campaigns${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  detail: (campaignId: string) =>
    api.get<{ campaign: Campaign; stats: CampaignStats; premium: boolean }>(
      `/campaigns/${encodeURIComponent(campaignId)}`
    ),
  create: (input: {
    name: string;
    subject: string;
    templateBody: string;
    includeResume?: boolean;
    delayBetweenEmails?: number;
    followUpEnabled?: boolean;
    followUpDays?: number;
    followUpTemplate?: string;
    contactIds: string[];
  }) => api.post<{ success: boolean; campaign: Campaign }>("/campaigns", input),
  update: (
    campaignId: string,
    input: {
      name?: string;
      subject?: string;
      templateBody?: string;
      includeResume?: boolean;
      delayBetweenEmails?: number;
      followUpEnabled?: boolean;
      followUpDays?: number;
      followUpTemplate?: string | null;
    }
  ) => api.patch<{ campaign: Campaign }>(`/campaigns/${encodeURIComponent(campaignId)}`, input),
  start: (campaignId: string) =>
    api.post<{ success: boolean; campaign: Campaign }>(`/campaigns/${encodeURIComponent(campaignId)}/start`),
  pause: (campaignId: string) =>
    api.post<{ success: boolean; campaign: Campaign }>(`/campaigns/${encodeURIComponent(campaignId)}/pause`),
  cancel: (campaignId: string) => api.post<{ success: boolean }>(`/campaigns/${encodeURIComponent(campaignId)}/cancel`),
  remove: (campaignId: string) => api.delete<{ success: boolean }>(`/campaigns/${encodeURIComponent(campaignId)}`),
  stats: (campaignId: string) => api.get<CampaignStats>(`/campaigns/${encodeURIComponent(campaignId)}/stats`),
  sent: () => api.get<SentHistory>("/campaigns/sent", TIMEOUT.ai),
  draftTemplate: (input: { leadId: string; contactId: string; modelId?: string }) =>
    api.post<{ modelId: string; companyName: string; draft: CampaignTemplateDraft }>(
      "/campaigns/draft-template",
      input,
      TIMEOUT.ai
    ),
  generateRecipient: (campaignId: string, contactId: string, modelId?: string) =>
    api.post<{ modelId: string; draft: CampaignTemplateDraft }>(
      `/campaigns/${encodeURIComponent(campaignId)}/contacts/${encodeURIComponent(contactId)}/message/generate`,
      { ...(modelId ? { modelId } : {}) },
      TIMEOUT.ai
    ),
  saveRecipient: (
    campaignId: string,
    contactId: string,
    input: { subject: string; body: string; followUpSubject?: string; followUpBody?: string }
  ) =>
    api.put<{ message: unknown }>(
      `/campaigns/${encodeURIComponent(campaignId)}/contacts/${encodeURIComponent(contactId)}/message`,
      input
    ),
  sendTest: (messageId: string) =>
    api.post<{ success: boolean; message: string }>(
      `/campaigns/messages/${encodeURIComponent(messageId)}/send`,
      undefined,
      TIMEOUT.ai
    )
};

export const billingApi = {
  summary: () => api.get<BillingSummary>("/billing/summary"),
  checkout: () => api.post<{ id: string; amount: number; demo: boolean }>("/billing/checkout"),
  cancel: () => api.post<BillingSummary>("/billing/cancel")
};

export const integrationsApi = {
  email: () => api.get<EmailAccountStatus>("/integrations/email", TIMEOUT.short),
  gmailAuthUrl: () =>
    api.get<{ success: boolean; authUrl: string; mobile: boolean }>("/integrations/gmail/auth", TIMEOUT.short),
  disconnect: () => api.post<{ success: boolean }>("/integrations/email/disconnect"),
  refresh: () => api.post<{ success: boolean }>("/integrations/email/refresh"),
  contactOutKey: () => api.get<{ apiKey: string | null }>("/integrations/contactout/key"),
  saveContactOutKey: (apiKey: string) => api.post<{ success: boolean }>("/integrations/contactout/key", { apiKey })
};

export const userApi = {
  updateName: (name: string) => api.patch<{ user: User }>("/users/me", { name }),
  deleteAccount: () => api.delete<undefined>("/users/me")
};

export const assistantApi = {
  chat: (messages: { role: "user" | "assistant"; content: string }[]) =>
    api.post<{ reply: string; model: string }>("/assistant/chat", { messages }, TIMEOUT.ai)
};
