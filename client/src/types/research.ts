export type ResumeLinks = {
  portfolio: string;
  github: string;
  linkedin: string;
  website: string;
  twitter?: string;
  facebook?: string;
  instagram?: string;
  youtube?: string;
  blog?: string;
  medium?: string;
  devto?: string;
  dribbble?: string;
  behance?: string;
  codepen?: string;
  stackoverflow?: string;
  kaggle?: string;
  leetcode?: string;
};

export type ResumeProfile = {
  fullName: string;
  headline: string;
  currentRole?: string;
  email?: string;
  phone?: string;
  summary: string;
  skills: string[];
  roles: string[];
  industries: string[];
  achievements: string[];
  projects: string[];
  location: string;
  yearsExperience: number | null;
  links?: ResumeLinks;
};

export type ResearchFilters = {
  maxTeamSize: number | null;
  industries: string[];
  locations: string[];
  remoteFriendly: boolean;
  resultLimit: number;
};

export type ResumeRecord = {
  fileName: string;
  profile: ResumeProfile;
  suggestedPrompt: string;
  updatedAt: string;
};

export type ResearchModel = {
  id: string;
  label: string;
  provider: string;
};

export type EvidenceSource = {
  title: string;
  url: string;
  content: string;
};

export type CompanyFounder = {
  name: string;
  role: string;
  linkedinUrl: string | null;
};

export type CompanyEnrichment = {
  logoUrl: string | null;
  fundingStage: string | null;
  fundingTotal: string | null;
  investors: string[];
  ycBatch: string | null;
  ycUrl: string | null;
  wellfoundUrl: string | null;
  linkedinUrl: string | null;
  twitterUrl: string | null;
  crunchbaseUrl: string | null;
  careersUrl: string | null;
  jobBoardUrls: string[];
  founders: CompanyFounder[];
  foundedYear: number | null;
  technologies: string[];
  hiringSignals: string | null;
  matchReasons: string[];
};

export type CompanyLeadStatus = "NEW" | "WATCHING" | "CONTACTED" | "DISMISSED";

export type CompanyLead = {
  id: string;
  name: string;
  website: string | null;
  description: string | null;
  industry: string | null;
  location: string | null;
  teamSize: number | null;
  remoteFriendly: boolean | null;
  fitReason: string | null;
  score: number | null;
  evidence: EvidenceSource[] | null;
  enrichment?: CompanyEnrichment | null;
  /** RESEARCH = resume/prompt research; FEED = saved from the public Feed. */
  origin?: "RESEARCH" | "FEED";
  publicCompanyId?: string | null;
  publicCompany?: { id: string; slug: string } | null;
  status: CompanyLeadStatus;
  timesFound: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type ResearchCompany = {
  id: string;
  name: string;
  website: string;
  description: string;
  industry: string;
  location: string;
  teamSize: number | null;
  remoteFriendly: boolean | null;
  fitReason: string;
  score: number;
  evidence: EvidenceSource[];
  enrichment?: CompanyEnrichment | null;
  leadId: string | null;
  seenBefore: boolean;
  lead: { id: string; status: CompanyLeadStatus } | null;
};

export type ResearchRun = {
  id: string;
  prompt: string;
  filters: ResearchFilters;
  modelId: string;
  status: "PENDING" | "COMPLETED" | "FAILED";
  error: string | null;
  createdAt: string;
  companies: ResearchCompany[];
};

export type ResearchRunSummary = Omit<ResearchRun, "companies"> & {
  companyCount: number;
};

export type OutreachContact = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  emails?: string[];
  emailVerified: boolean;
  emailSource: string;
  position: string | null;
  linkedinUrl: string | null;
  phoneNumber: string | null;
  confidence: number | null;
  sourceProvider: string;
  sourceData?: Record<string, unknown> | null;
  emailLocked?: boolean;
  recipientPersona?: import("../lib/recipient-personas.js").RecipientPersonaInfo;
  createdAt: string;
};

export type FollowUpRecord = {
  id: string;
  messageId: string;
  subject: string | null;
  body: string | null;
  scheduledFor: string;
  status: "PENDING" | "SCHEDULED" | "SENT" | "CANCELLED" | "SKIPPED";
  sentAt: string | null;
  cancelReason: string | null;
};

export type OutreachMessageRecord = {
  id: string;
  contactId: string;
  subject: string;
  body: string;
  status: string;
  sentAt: string | null;
  createdAt: string;
  updatedAt?: string;
  metadata?: Record<string, unknown> | null;
  contact: { id: string; fullName: string; email: string | null };
  followUps: FollowUpRecord[];
};

export type CompanyDetail = {
  lead: CompanyLead;
  prompt: string;
  modelId: string | null;
  contacts: OutreachContact[];
  messages: OutreachMessageRecord[];
  emailAccount: { email: string; needsRefresh: boolean } | null;
  premium: boolean;
  emailLocked: boolean;
  contactOutConfigured: boolean;
  contactOutSandbox: boolean;
  resumeFileName: string | null;
  resumeHasOriginalFile: boolean;
  warnings?: string[];
  discovered?: number;
  emailsFound?: number;
};

export type EmailDraft = {
  subject: string;
  body: string;
  coverLetter: string;
  followUpSubject: string;
  followUpBody: string;
};
