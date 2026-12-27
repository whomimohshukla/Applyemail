import { request } from "./api.js";
import type { EmailDraft } from "../types/research.js";

export type QuickPostEvidence = {
  title: string;
  url: string;
  content: string;
};

export type QuickPostAnalysis = {
  person: {
    fullName: string;
    position: string;
    linkedinUrl: string;
  };
  emails: string[];
  primaryEmail: string;
  phone: string;
  company: {
    name: string;
    website: string;
    domain: string;
    industry: string;
    description: string;
    location: string;
  };
  hiringRole: string;
  postSummary: string;
  evidence: QuickPostEvidence[];
  warnings: string[];
  modelId: string;
};

export type QuickDraftRequest = {
  personName: string;
  personPosition?: string;
  personLinkedinUrl?: string;
  email: string;
  phone?: string;
  companyName: string;
  website?: string;
  domain?: string;
  industry?: string;
  description?: string;
  location?: string;
  hiringRole?: string;
  postSummary?: string;
  postText?: string;
  evidence?: QuickPostEvidence[];
  recipientType?: string;
  modelId?: string;
};

export type QuickDraftResult = {
  leadId: string;
  contactId: string;
  company: {
    id: string;
    name: string;
    website: string | null;
    industry: string | null;
    description: string | null;
    location: string | null;
  };
  contact: {
    id: string;
    fullName: string;
    position: string | null;
    email: string | null;
    linkedinUrl: string | null;
    phoneNumber: string | null;
    recipientPersona?: import("./recipient-personas.js").RecipientPersonaInfo;
  };
  draft: EmailDraft;
  modelId: string;
};

export function analyzeQuickPost(postText: string, modelId?: string) {
  return request<{ analysis: QuickPostAnalysis }>("/research/quick/analyze", {
    method: "POST",
    body: JSON.stringify({ postText, ...(modelId ? { modelId } : {}) })
  });
}

export function createQuickDraft(input: QuickDraftRequest) {
  return request<QuickDraftResult>("/research/quick/draft", {
    method: "POST",
    body: JSON.stringify(input)
  });
}
