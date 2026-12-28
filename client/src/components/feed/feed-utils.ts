import type { LucideIcon } from "lucide-react";
import {
  ArrowUpRight,
  Briefcase,
  Laptop,
  Newspaper,
  Sparkles,
  TrendingUp
} from "lucide-react";
import {
  parseFeedCompanyType,
  type FeedCompanyType,
  type FeedTab,
  type FeedTypeCounts,
  type PublicFeedCompany,
  type PublicFeedSignal,
  type PublicFeedSource
} from "../../lib/feed-api.js";

export type FeedTabMeta = {
  id: FeedTab;
  label: string;
  hint: string;
  icon: LucideIcon;
};

export const FEED_TABS: FeedTabMeta[] = [
  { id: "latest", label: "All", hint: "Every stored public company", icon: Newspaper },
  { id: "hiring", label: "Hiring", hint: "Companies with an active hiring signal", icon: Briefcase },
  { id: "funding", label: "Funding", hint: "Companies with a recent funding signal", icon: TrendingUp },
  { id: "new", label: "New", hint: "Companies added in the last 45 days", icon: Sparkles },
  { id: "remote", label: "Remote", hint: "Remote-friendly companies and roles", icon: Laptop }
];

export const SIGNAL_STYLES: Record<PublicFeedSignal["type"], {
  label: string;
  accent: string;
  pill: string;
  bar: string;
  box: string;
  mark: string;
  icon: LucideIcon;
}> = {
  HIRING: {
    label: "Hiring",
    accent: "#1e855b",
    pill: "border-[#a0e8c3] bg-[#dff5e9] text-[#176849]",
    bar: "bg-[#1e855b]",
    box: "border-[#bfe8d1] bg-[#effaf3]",
    mark: "bg-[#1e855b] text-white",
    icon: Briefcase
  },
  SEED_FUNDING: {
    label: "Funding",
    accent: "#d99b1f",
    pill: "border-[#efce7e] bg-[#fcefcc] text-[#7e6119]",
    bar: "bg-[#e2ae36]",
    box: "border-[#f0d9a0] bg-[#fff8e6]",
    mark: "bg-[#d99b1f] text-white",
    icon: TrendingUp
  },
  REMOTE: {
    label: "Remote",
    accent: "#f55b43",
    pill: "border-[#f8a496] bg-[#fde0db] text-[#9e200f]",
    bar: "bg-[#f55b43]",
    box: "border-[#f8c4ba] bg-[#fff2ef]",
    mark: "bg-[#f55b43] text-white",
    icon: Laptop
  },
  NEW_COMPANY: {
    label: "New",
    accent: "#26a665",
    pill: "border-[#b1eecd] bg-[#e3f8ec] text-[#176849]",
    bar: "bg-[#26a665]",
    box: "border-[#c7eed9] bg-[#f1fbf5]",
    mark: "bg-[#26a665] text-white",
    icon: Sparkles
  },
  EXPANSION: {
    label: "Expanding",
    accent: "#615c50",
    pill: "border-[#d5ccbc] bg-[#f2ede2] text-[#4c463b]",
    bar: "bg-[#615c50]",
    box: "border-[#e2dbcf] bg-[#faf7f0]",
    mark: "bg-[#615c50] text-white",
    icon: ArrowUpRight
  }
};

export const SOURCE_KIND_LABELS: Record<PublicFeedSource["kind"], string> = {
  YC: "Y Combinator",
  JOBS_FEED: "Jobs feed",
  CAREERS_PAGE: "Careers page",
  SEC_EDGAR: "SEC EDGAR",
  FUNDING_NEWS: "Funding news",
  RESEARCHED: "Research",
  WEB_SEARCH: "Web search",
  COMPANY_SITE: "Company site"
};

export const RAIL_SOURCES = [
  { name: "Y Combinator directory", note: "Public company facts, stored and reused", tone: "is-yc" },
  { name: "Remotive + Arbeitnow", note: "Remote and local job listings", tone: "is-jobs" },
  { name: "SEC EDGAR Form D", note: "Conservative funding filings", tone: "is-sec" },
  { name: "Career pages", note: "schema.org JobPosting JSON-LD", tone: "is-careers" },
  { name: "Researched companies", note: "Shared public facts only, opt-out respected", tone: "is-research" }
];

export function hostOf(website?: string | null) {
  if (!website) return "";
  try {
    return new URL(website.startsWith("http") ? website : `https://${website}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function websiteHrefOf(website?: string | null) {
  if (!website) return null;
  const value = website.trim();
  if (!value) return null;
  try {
    const url = new URL(value.startsWith("http") ? value : `https://${value}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Open a company's public LinkedIn presence. Uses an exact company page when a
 * public source provides one; otherwise opens a LinkedIn company search for the
 * company name so the link is always useful without guessing a slug or exposing
 * any user-owned data.
 */
export function linkedinCompanyHref(company: PublicFeedCompany): string {
  const candidates = [
    ...(company.sources ?? []).map((source) => source.url),
    company.logoUrl ?? ""
  ];
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      const host = url.hostname.replace(/^www\./, "").toLowerCase();
      if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
        if (/^\/company\/[^/]+/i.test(url.pathname)) return url.toString();
      }
    } catch {
      // Ignore malformed public source URLs.
    }
  }
  return `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(company.name)}`;
}

export function relativeTime(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff <= 0) return "just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatDate(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

export function primarySignalOf(company: PublicFeedCompany): PublicFeedSignal | null {
  const priority: PublicFeedSignal["type"][] = ["HIRING", "SEED_FUNDING", "REMOTE", "NEW_COMPANY", "EXPANSION"];
  for (const type of priority) {
    const found = company.signals.find((signal) => signal.type === type);
    if (found) return found;
  }
  return company.signals[0] ?? null;
}

export function initialTabFromUrl(): FeedTab {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  return FEED_TABS.some((item) => item.id === tab) ? tab as FeedTab : "latest";
}

export function initialTypeFromUrl(): FeedCompanyType | null {
  return parseFeedCompanyType(new URLSearchParams(window.location.search).get("type"));
}

export function initialQueryFromUrl(): string {
  return new URLSearchParams(window.location.search).get("q") ?? "";
}

export function totalTypeCount(counts: FeedTypeCounts): number {
  return Object.values(counts).reduce((sum, value) => sum + value, 0);
}

export function formatCooldown(seconds: number): string {
  if (seconds >= 60) return `${Math.max(1, Math.ceil(seconds / 60))}m`;
  return `${Math.max(1, seconds)}s`;
}

export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
