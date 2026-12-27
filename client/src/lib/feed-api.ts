import { request } from "./api.js";

export type FeedTab = "latest" | "hiring" | "funding" | "new" | "remote";

export const FEED_COMPANY_TYPES = [
  { id: "b2b", label: "B2B / SaaS" },
  { id: "fintech", label: "Fintech" },
  { id: "healthcare", label: "Healthcare" },
  { id: "proptech", label: "PropTech" },
  { id: "industrials", label: "Industrials" },
  { id: "consumer", label: "Consumer" },
  { id: "education", label: "Education" },
  { id: "services", label: "Services & consulting" },
  { id: "other", label: "Other" }
] as const;

export type FeedCompanyType = (typeof FEED_COMPANY_TYPES)[number]["id"];

export function feedCompanyTypeLabel(type: FeedCompanyType | string | null | undefined): string {
  return FEED_COMPANY_TYPES.find((option) => option.id === type)?.label ?? "Other";
}

export function parseFeedCompanyType(raw: string | null | undefined): FeedCompanyType | null {
  const value = raw?.trim().toLowerCase();
  if (!value) return null;
  return FEED_COMPANY_TYPES.some((option) => option.id === value)
    ? value as FeedCompanyType
    : null;
}

export type PublicFeedSignal = {
  id: string;
  type: "HIRING" | "SEED_FUNDING" | "REMOTE" | "NEW_COMPANY" | "EXPANSION";
  title: string;
  summary: string | null;
  sourceUrl: string;
  sourceName: string | null;
  observedAt: string;
  expiresAt: string | null;
};

export type PublicFeedSource = {
  id: string;
  kind: "YC" | "JOBS_FEED" | "CAREERS_PAGE" | "SEC_EDGAR" | "FUNDING_NEWS" | "RESEARCHED" | "WEB_SEARCH" | "COMPANY_SITE";
  name: string;
  url: string;
  lastCheckedAt: string;
};

export type PublicFeedCompany = {
  id: string;
  slug: string;
  name: string;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  industry: string | null;
  companyType: FeedCompanyType;
  location: string | null;
  teamSize: number | null;
  remoteFriendly: boolean;
  sourceCount: number;
  verifiedBy: string | null;
  lastVerifiedAt: string | null;
  lastSignalAt: string | null;
  newestAt: string;
  createdAt: string;
  signals: PublicFeedSignal[];
  sources?: PublicFeedSource[];
  profileUrl?: string;
};

export type FeedTypeCounts = Record<FeedCompanyType, number>;

export type FeedListResponse = {
  items: PublicFeedCompany[];
  nextCursor: string | null;
  hasMore: boolean;
  tab: FeedTab;
  type: FeedCompanyType | null;
  typeCounts: FeedTypeCounts;
  query: string;
  lastRefreshedAt: string | null;
};

export type VerifyFeedResponse = {
  verifiedBy: string | null;
  alreadyVerified: boolean;
};

export type FeedRefreshResponse = {
  status: "queued" | "running" | "cooldown";
  retryAfterSeconds: number;
};

export type FeedRefreshStatus = {
  state: "idle" | "queued" | "running" | "completed" | "failed";
  running: boolean;
  trigger: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastRefreshedAt: string | null;
  error: string | null;
  result: {
    rawCandidates: number;
    extracted: number;
    verified: number;
    published: number;
    review: number;
    rejected: number;
    createdCompanies: number;
    createdSignals: number;
    updatedSignals: number;
    backfillPublished: number;
    failures: number;
    errors: number;
  } | null;
  retryAfterSeconds: number;
};

const API_BASE = "/api/v1";

async function feedFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers
    }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    const error = new Error(body?.error ?? "Could not load the Company Feed.") as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return response.json() as Promise<T>;
}

export function listFeed(input: {
  tab?: FeedTab;
  type?: FeedCompanyType | null;
  q?: string;
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
}): Promise<FeedListResponse> {
  const params = new URLSearchParams();
  if (input.tab) params.set("tab", input.tab);
  if (input.type) params.set("type", input.type);
  if (input.q?.trim()) params.set("q", input.q.trim());
  if (input.cursor) params.set("cursor", input.cursor);
  if (input.limit) params.set("limit", String(input.limit));
  const query = params.toString();
  return feedFetch<FeedListResponse>(`/feed${query ? `?${query}` : ""}`, { signal: input.signal });
}

export function getFeedCompany(identifier: string, signal?: AbortSignal): Promise<{ company: PublicFeedCompany }> {
  return feedFetch<{ company: PublicFeedCompany }>(`/feed/companies/${encodeURIComponent(identifier)}`, { signal });
}

export function verifyFeedCompany(identifier: string): Promise<VerifyFeedResponse> {
  return request<VerifyFeedResponse>(`/feed/companies/${encodeURIComponent(identifier)}/verify`, {
    method: "POST",
    body: JSON.stringify({ type: "COMPANY_INFO" })
  });
}

export function saveFeedCompany(identifier: string): Promise<{ saved: boolean; leadId: string; existed: boolean }> {
  return request<{ saved: boolean; leadId: string; existed: boolean }>(
    `/feed/companies/${encodeURIComponent(identifier)}/save`,
    { method: "POST" }
  );
}

export function refreshFeed(): Promise<FeedRefreshResponse> {
  return feedFetch<FeedRefreshResponse>("/feed/refresh", { method: "POST" });
}

export function getFeedRefreshStatus(signal?: AbortSignal): Promise<FeedRefreshStatus> {
  return feedFetch<FeedRefreshStatus>("/feed/refresh/status", { signal });
}

export function getFeedPreferences(): Promise<{ publicFeedOptOut: boolean }> {
  return request<{ publicFeedOptOut: boolean }>("/users/me/feed-preferences");
}

export function updateFeedPreferences(publicFeedOptOut: boolean): Promise<{ publicFeedOptOut: boolean }> {
  return request<{ publicFeedOptOut: boolean }>("/users/me/feed-preferences", {
    method: "PATCH",
    body: JSON.stringify({ publicFeedOptOut })
  });
}
