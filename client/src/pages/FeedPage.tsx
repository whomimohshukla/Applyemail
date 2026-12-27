import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Briefcase,
  Building2,
  Check,
  ChevronRight,
  Clock3,
  ExternalLink,
  Globe2,
  Laptop,
  Loader2,
  MapPin,
  Menu,
  Radio,
  RefreshCw,
  Search,
  SearchX,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  X
} from "lucide-react";
import { CompanyLogo } from "../components/CompanyLogo.js";
import { Glyph } from "../components/Glyph.js";
import { LogoMark, Wordmark } from "../components/Logo.js";
import { useWorkspaceShell } from "../components/WorkspaceShell.js";
import { toast } from "../lib/feedback.js";
import {
  FEED_COMPANY_TYPES,
  feedCompanyTypeLabel,
  getFeedCompany,
  getFeedRefreshStatus,
  listFeed,
  parseFeedCompanyType,
  refreshFeed,
  saveFeedCompany,
  verifyFeedCompany,
  type FeedCompanyType,
  type FeedRefreshStatus,
  type FeedTab,
  type FeedTypeCounts,
  type PublicFeedCompany,
  type PublicFeedSignal,
  type PublicFeedSource,
  type VerifyFeedResponse
} from "../lib/feed-api.js";

const TABS: Array<{ id: FeedTab; label: string }> = [
  { id: "latest", label: "All" },
  { id: "hiring", label: "Hiring" },
  { id: "funding", label: "Funding" },
  { id: "remote", label: "Remote" }
];

const SIGNAL_STYLES: Record<PublicFeedSignal["type"], {
  label: string;
  pill: string;
  bar: string;
  box: string;
  mark: string;
  icon: typeof Briefcase;
}> = {
  HIRING: {
    label: "Hiring",
    pill: "border-[#a0e8c3] bg-[#dff5e9] text-[#176849]",
    bar: "bg-[#1e855b]",
    box: "border-[#bfe8d1] bg-[#effaf3]",
    mark: "bg-[#1e855b] text-white",
    icon: Briefcase
  },
  SEED_FUNDING: {
    label: "Funding",
    pill: "border-[#efce7e] bg-[#fcefcc] text-[#7e6119]",
    bar: "bg-[#e2ae36]",
    box: "border-[#f0d9a0] bg-[#fff8e6]",
    mark: "bg-[#d99b1f] text-white",
    icon: TrendingUp
  },
  REMOTE: {
    label: "Remote",
    pill: "border-[#f8a496] bg-[#fde0db] text-[#9e200f]",
    bar: "bg-[#f55b43]",
    box: "border-[#f8c4ba] bg-[#fff2ef]",
    mark: "bg-[#f55b43] text-white",
    icon: Laptop
  },
  NEW_COMPANY: {
    label: "New",
    pill: "border-[#b1eecd] bg-[#e3f8ec] text-[#176849]",
    bar: "bg-[#26a665]",
    box: "border-[#c7eed9] bg-[#f1fbf5]",
    mark: "bg-[#26a665] text-white",
    icon: Sparkles
  },
  EXPANSION: {
    label: "Expanding",
    pill: "border-[#d5ccbc] bg-[#f2ede2] text-[#4c463b]",
    bar: "bg-[#615c50]",
    box: "border-[#e2dbcf] bg-[#faf7f0]",
    mark: "bg-[#615c50] text-white",
    icon: ArrowUpRight
  }
};

const FALLBACK_BARS = ["bg-[#1e855b]", "bg-[#f55b43]", "bg-[#e2ae36]", "bg-[#26a665]", "bg-[#2b6655]"];

const SOURCE_KIND_LABELS: Record<PublicFeedSource["kind"], string> = {
  YC: "Y Combinator",
  JOBS_FEED: "Jobs feed",
  CAREERS_PAGE: "Careers page",
  SEC_EDGAR: "SEC EDGAR",
  FUNDING_NEWS: "Funding news",
  RESEARCHED: "Research",
  WEB_SEARCH: "Web search",
  COMPANY_SITE: "Company site"
};

const RAIL_SOURCES = [
  { name: "Y Combinator directory", note: "Public company facts, stored and reused", tone: "is-yc" },
  { name: "Remotive + Arbeitnow", note: "Remote and local job listings", tone: "is-jobs" },
  { name: "SEC EDGAR Form D", note: "Conservative funding filings", tone: "is-sec" },
  { name: "Career pages", note: "schema.org JobPosting JSON-LD", tone: "is-careers" },
  { name: "Researched companies", note: "Shared public facts only, opt-out respected", tone: "is-research" }
];

function hashName(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997;
  return Math.abs(hash);
}

function fallbackBar(name: string) {
  return FALLBACK_BARS[hashName(name) % FALLBACK_BARS.length]!;
}

function hostOf(website?: string | null) {
  if (!website) return "";
  try {
    return new URL(website.startsWith("http") ? website : `https://${website}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function relativeTime(value: string | null | undefined) {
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

function formatDate(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function primarySignalOf(company: PublicFeedCompany): PublicFeedSignal | null {
  const priority: PublicFeedSignal["type"][] = ["HIRING", "SEED_FUNDING", "REMOTE", "NEW_COMPANY", "EXPANSION"];
  for (const type of priority) {
    const found = company.signals.find((signal) => signal.type === type);
    if (found) return found;
  }
  return company.signals[0] ?? null;
}

function initialTabFromUrl(): FeedTab {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  return TABS.some((item) => item.id === tab) ? tab as FeedTab : "latest";
}

function initialTypeFromUrl(): FeedCompanyType | null {
  return parseFeedCompanyType(new URLSearchParams(window.location.search).get("type"));
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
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

function SkeletonPosts({ count = 4 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="feed-post feed-skeleton" aria-hidden="true">
          <span className="feed-skeleton-bar" />
          <div className="feed-post-head">
            <span className="feed-skeleton-logo" />
            <div className="min-w-0 flex-1 space-y-2">
              <span className="feed-skeleton-line w-1/2" />
              <span className="feed-skeleton-line w-1/3" />
            </div>
            <span className="feed-skeleton-pill" />
          </div>
          <div className="feed-post-content">
            <span className="feed-skeleton-line w-full" />
            <span className="feed-skeleton-line w-[88%]" />
            <span className="feed-skeleton-block" />
          </div>
          <div className="feed-skeleton-footer">
            <span className="feed-skeleton-line w-1/5" />
            <span className="feed-skeleton-line w-1/5" />
            <span className="feed-skeleton-line w-1/5" />
          </div>
        </div>
      ))}
    </>
  );
}

function VerifiedBadge({ verifiedBy, compact = false }: { verifiedBy: string | null; compact?: boolean }) {
  if (!verifiedBy) return null;
  return (
    <span className={`feed-verified-badge ${compact ? "is-compact" : ""}`}>
      <Glyph icon={ShieldCheck} size={compact ? 12 : 13} strokeWidth={2.2} />
      Verified by {verifiedBy} people
    </span>
  );
}

function CompanyPost({
  company,
  index,
  saved,
  verified,
  saving,
  verifying,
  onOpen,
  onSave,
  onVerify
}: {
  company: PublicFeedCompany;
  index: number;
  saved: boolean;
  verified: boolean;
  saving: boolean;
  verifying: boolean;
  onOpen: (company: PublicFeedCompany) => void;
  onSave: (company: PublicFeedCompany) => void;
  onVerify: (company: PublicFeedCompany) => void;
}) {
  const primary = primarySignalOf(company);
  const style = primary ? SIGNAL_STYLES[primary.type] : null;
  const SignalIcon = style?.icon ?? Sparkles;
  const domain = hostOf(company.website);
  const bar = style?.bar ?? fallbackBar(company.name);
  const newest = relativeTime(company.newestAt || company.lastVerifiedAt);
  const subtitleParts = [company.industry, company.location].filter(Boolean);
  const otherSignals = company.signals.filter((signal) => signal.id !== primary?.id);
  const websiteHref = company.website
    ? (company.website.startsWith("http") ? company.website : `https://${company.website}`)
    : null;

  return (
    <article
      className="feed-post group"
      style={{ "--feed-delay": `${Math.min(index, 8) * 45}ms` } as React.CSSProperties}
    >
      <span className={`feed-post-accent ${bar}`} aria-hidden="true" />

      <header className="feed-post-head">
        <button
          type="button"
          onClick={() => onOpen(company)}
          className="feed-post-avatar-btn"
          aria-label={`Open details for ${company.name}`}
        >
          <CompanyLogo
            name={company.name}
            website={company.website}
            logoUrl={company.logoUrl}
            size="lg"
            className="!rounded-2xl"
          />
        </button>
        <div className="feed-post-identity">
          <button
            type="button"
            onClick={() => onOpen(company)}
            className="feed-post-name"
            title={`Open details for ${company.name}`}
          >
            {company.name}
          </button>
          <p className="feed-post-sub">
            {subtitleParts.length > 0 ? subtitleParts.join(" · ") : domain || "Public company"}
          </p>
          <div className="feed-post-inline-badges">
            {company.verifiedBy ? <VerifiedBadge verifiedBy={company.verifiedBy} compact /> : null}
            {company.teamSize ? (
              <span className="feed-meta-chip">
                <Glyph icon={Users} size={11} /> {company.teamSize} {company.teamSize === 1 ? "person" : "people"}
              </span>
            ) : null}
            {company.remoteFriendly ? (
              <span className="feed-meta-chip">
                <Glyph icon={Laptop} size={11} /> Remote-friendly
              </span>
            ) : null}
            {company.location && subtitleParts.length === 0 ? (
              <span className="feed-meta-chip">
                <Glyph icon={MapPin} size={11} /> {company.location}
              </span>
            ) : null}
          </div>
        </div>
        <div className="feed-post-head-right">
          {style && primary ? (
            <span className={`feed-type-pill ${style.pill}`}>
              <Glyph icon={style.icon} size={11} strokeWidth={2.3} />
              {style.label}
            </span>
          ) : null}
          {newest ? (
            <span className="feed-post-time">
              <Glyph icon={Clock3} size={11} /> {newest}
            </span>
          ) : null}
        </div>
      </header>

      <div className="feed-post-content">
        {company.description ? (
          <p className="feed-post-desc">{company.description}</p>
        ) : null}

        {primary && style ? (
          <div className={`feed-signal-box ${style.box}`}>
            <span className={`feed-signal-mark ${style.mark}`} aria-hidden="true">
              <Glyph icon={SignalIcon} size={17} strokeWidth={2.1} />
            </span>
            <div className="feed-signal-copy">
              <p className="feed-signal-kicker">{style.label} signal</p>
              <p className="feed-signal-title">{primary.title}</p>
              {primary.summary ? <p className="feed-signal-summary">{primary.summary}</p> : null}
              <div className="feed-signal-foot">
                <span className="feed-signal-source">{primary.sourceName || "Public source"}</span>
                <span aria-hidden="true">·</span>
                <span>{relativeTime(primary.observedAt)}</span>
                <a
                  href={primary.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="feed-signal-link"
                  onClick={(event) => event.stopPropagation()}
                >
                  View source <Glyph icon={ExternalLink} size={11} strokeWidth={2} />
                </a>
              </div>
            </div>
          </div>
        ) : null}

        {otherSignals.length > 0 ? (
          <div className="feed-more-signals">
            <span className="feed-more-signals-label">Also active</span>
            {otherSignals.slice(0, 3).map((signal) => {
              const otherStyle = SIGNAL_STYLES[signal.type];
              return (
                <a
                  key={signal.id}
                  href={signal.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`feed-mini-signal ${otherStyle.pill}`}
                  title={signal.title}
                >
                  <Glyph icon={otherStyle.icon} size={10} />
                  {otherStyle.label}
                </a>
              );
            })}
          </div>
        ) : null}

        {!company.description && !primary ? (
          <div className="feed-quiet-note">
            <Glyph icon={ShieldCheck} size={15} />
            <p>Listed from public company records. No personal data is included.</p>
          </div>
        ) : null}
      </div>

      <footer className="feed-post-actions">
        <button
          type="button"
          onClick={() => onSave(company)}
          disabled={saving}
          aria-pressed={saved}
          className={`feed-action-btn ${saved ? "is-saved" : ""}`}
          title={saved ? "Saved to your companies" : "Save to your companies"}
        >
          {saving ? (
            <Glyph icon={Loader2} size={15} className="animate-spin" />
          ) : saved ? (
            <Glyph icon={BookmarkCheck} size={15} />
          ) : (
            <Glyph icon={Bookmark} size={15} />
          )}
          <span>{saved ? "Saved" : "Save"}</span>
        </button>
        <button
          type="button"
          onClick={() => onVerify(company)}
          disabled={verifying || verified}
          aria-pressed={verified}
          className={`feed-action-btn ${verified ? "is-verified" : ""}`}
          title={verified ? "You verified this company" : "Verify this company anonymously"}
        >
          {verifying ? (
            <Glyph icon={Loader2} size={15} className="animate-spin" />
          ) : (
            <Glyph icon={verified ? Check : ShieldCheck} size={15} />
          )}
          <span>{verified ? "Verified" : "Verify"}</span>
        </button>
        <button
          type="button"
          onClick={() => onOpen(company)}
          className="feed-action-btn"
          title="Open company details"
        >
          <Glyph icon={ChevronRight} size={15} />
          <span>Details</span>
        </button>
        {websiteHref ? (
          <a
            href={websiteHref}
            target="_blank"
            rel="noopener noreferrer"
            className="feed-action-btn is-link"
            title={`Open ${domain || company.name}`}
          >
            <Glyph icon={Globe2} size={15} />
            <span>Website</span>
            <Glyph icon={ArrowUpRight} size={12} />
          </a>
        ) : primary ? (
          <a
            href={primary.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="feed-action-btn is-link"
            title="Open signal source"
          >
            <Glyph icon={ExternalLink} size={15} />
            <span>Source</span>
          </a>
        ) : null}
      </footer>
    </article>
  );
}

function DetailDrawer({
  companyId,
  saved,
  verified,
  saving,
  verifying,
  onClose,
  onSave,
  onVerify
}: {
  companyId: string;
  saved: boolean;
  verified: boolean;
  saving: boolean;
  verifying: boolean;
  onClose: () => void;
  onSave: (company: PublicFeedCompany) => Promise<void>;
  onVerify: (company: PublicFeedCompany) => Promise<VerifyFeedResponse | null>;
}) {
  const [company, setCompany] = useState<PublicFeedCompany | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setCompany(null);
    getFeedCompany(companyId, controller.signal)
      .then((result) => setCompany(result.company))
      .catch((loadError) => {
        if (loadError instanceof DOMException && loadError.name === "AbortError") return;
        setError(loadError instanceof Error ? loadError.message : "Could not load company details.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [companyId]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => closeRef.current?.focus(), 20);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  async function handleVerify() {
    if (!company) return;
    const result = await onVerify(company);
    if (result) {
      setCompany((current) => current ? {
        ...current,
        verifiedBy: result.verifiedBy ?? current.verifiedBy
      } : current);
    }
  }

  const domain = company ? hostOf(company.website) : "";

  return createPortal(
    <div className="feed-drawer-root" role="presentation">
      <div className="feed-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="feed-drawer" role="dialog" aria-modal="true" aria-label={company ? `${company.name} details` : "Company details"}>
        <header className="feed-drawer-head">
          <div className="feed-drawer-heading">
            <span className="feed-drawer-head-icon"><Glyph icon={Building2} size={16} /></span>
            <div>
              <p className="feed-drawer-eyebrow">Company profile</p>
              <p className="feed-drawer-head-sub">Public facts only · no personal data</p>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="feed-drawer-close"
            aria-label="Close company details"
          >
            <Glyph icon={X} size={17} />
          </button>
        </header>

        {loading ? (
          <div className="grid gap-3 p-5">
            <div className="flex items-center gap-3">
              <span className="feed-skeleton-logo" />
              <div className="flex-1 space-y-2">
                <span className="feed-skeleton-line w-2/3" />
                <span className="feed-skeleton-line w-2/5" />
              </div>
            </div>
            <span className="feed-skeleton-line w-full" />
            <span className="feed-skeleton-line w-[85%]" />
            <span className="feed-skeleton-block" />
          </div>
        ) : error ? (
          <div className="p-5">
            <div className="alert alert-error" role="alert">{error}</div>
            <button type="button" onClick={onClose} className="btn-ghost btn-sm mt-3">Close</button>
          </div>
        ) : company ? (
          <div className="feed-drawer-body">
            <div className="feed-drawer-company">
              <CompanyLogo
                name={company.name}
                website={company.website}
                logoUrl={company.logoUrl}
                size="xl"
                className="!rounded-2xl"
              />
              <div className="min-w-0 flex-1">
                <h2 className="feed-drawer-title">{company.name}</h2>
                <p className="mt-1 text-[12px] font-medium text-[#7a7264]">
                  {[company.industry, company.location].filter(Boolean).join(" · ") || domain || "Public company"}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <span className="feed-meta-chip">
                    <Glyph icon={Building2} size={11} /> {feedCompanyTypeLabel(company.companyType)}
                  </span>
                  {company.verifiedBy ? <VerifiedBadge verifiedBy={company.verifiedBy} /> : null}
                  {company.remoteFriendly ? (
                    <span className="feed-meta-chip"><Glyph icon={Laptop} size={11} /> Remote-friendly</span>
                  ) : null}
                  {company.teamSize ? (
                    <span className="feed-meta-chip"><Glyph icon={Users} size={11} /> {company.teamSize} people</span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void onSave(company)}
                disabled={saving}
                className={`feed-detail-btn ${saved ? "is-saved" : ""}`}
              >
                <Glyph icon={saving ? Loader2 : saved ? BookmarkCheck : Bookmark} size={14} className={saving ? "animate-spin" : ""} />
                {saved ? "Saved to companies" : "Save to companies"}
              </button>
              <button
                type="button"
                onClick={() => void handleVerify()}
                disabled={verifying || verified}
                className={`feed-detail-btn ${verified ? "is-verified" : ""}`}
              >
                <Glyph icon={verifying ? Loader2 : verified ? Check : ShieldCheck} size={14} className={verifying ? "animate-spin" : ""} />
                {verified ? "You verified this" : "Verify anonymously"}
              </button>
              {company.website ? (
                <a
                  href={company.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="feed-detail-btn is-link"
                >
                  <Glyph icon={Globe2} size={14} /> Website <Glyph icon={ArrowUpRight} size={12} />
                </a>
              ) : null}
            </div>

            {company.description ? (
              <p className="mt-4 text-[13.5px] leading-6 text-[#4e483d]">{company.description}</p>
            ) : null}

            <section className="mt-6">
              <h3 className="feed-drawer-section-title">Signals</h3>
              {company.signals.length === 0 ? (
                <p className="mt-2 text-[12px] leading-5 text-[#7a7264]">
                  No active signals right now. This is the verified public company profile.
                </p>
              ) : (
                <div className="mt-2 grid gap-2">
                  {company.signals.map((signal) => {
                    const style = SIGNAL_STYLES[signal.type];
                    return (
                      <div key={signal.id} className={`feed-signal-box ${style.box} !mt-0`}>
                        <span className={`feed-signal-mark ${style.mark}`} aria-hidden="true">
                          <Glyph icon={style.icon} size={16} strokeWidth={2.1} />
                        </span>
                        <div className="feed-signal-copy">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`feed-type-pill ${style.pill}`}>{style.label}</span>
                            <span className="text-[10.5px] font-medium text-[#8a8171]">{relativeTime(signal.observedAt)}</span>
                          </div>
                          <p className="feed-signal-title mt-1.5">{signal.title}</p>
                          {signal.summary ? <p className="feed-signal-summary">{signal.summary}</p> : null}
                          <div className="feed-signal-foot">
                            <span>{signal.sourceName || "Public source"}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatDate(signal.observedAt)}</span>
                            <a
                              href={signal.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="feed-signal-link"
                            >
                              View <Glyph icon={ExternalLink} size={11} />
                            </a>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="mt-6">
              <h3 className="feed-drawer-section-title">Public sources</h3>
              {company.sources && company.sources.length > 0 ? (
                <ul className="mt-2 grid gap-1.5">
                  {company.sources.map((source) => (
                    <li key={source.id}>
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="feed-source-row"
                      >
                        <span className="feed-source-kind">{SOURCE_KIND_LABELS[source.kind] ?? "Source"}</span>
                        <span className="min-w-0 flex-1 truncate font-semibold text-[#2b2820]">{source.name}</span>
                        <span className="shrink-0 text-[10.5px] text-[#8a8171]">{relativeTime(source.lastCheckedAt)}</span>
                        <Glyph icon={ArrowUpRight} size={12} className="shrink-0 text-[#8a8171]" />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[12px] leading-5 text-[#7a7264]">Public source links appear after a refresh finds them for this company.</p>
              )}
            </section>

            <div className="feed-privacy-note mt-6">
              <Glyph icon={ShieldCheck} size={16} />
              <p>
                Verified counts are rounded and anonymous. ApplyEmail never shows who verified a company or any personal data.
              </p>
            </div>
          </div>
        ) : null}
      </aside>
    </div>,
    document.body
  );
}

export function FeedPage({ navigate }: { navigate: (path: string) => void }) {
  const shell = useWorkspaceShell();
  const [tab, setTab] = useState<FeedTab>(() => initialTabFromUrl());
  const [companyType, setCompanyType] = useState<FeedCompanyType | null>(() => initialTypeFromUrl());
  const [searchInput, setSearchInput] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  const [query, setQuery] = useState(() => (new URLSearchParams(window.location.search).get("q") ?? "").trim());

  const [items, setItems] = useState<PublicFeedCompany[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [loadMoreError, setLoadMoreError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [typeCounts, setTypeCounts] = useState<FeedTypeCounts>(() =>
    Object.fromEntries(FEED_COMPANY_TYPES.map((option) => [option.id, 0])) as FeedTypeCounts
  );
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [verifiedIds, setVerifiedIds] = useState<Set<string>>(new Set());
  const [savingId, setSavingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [drawerCompany, setDrawerCompany] = useState<PublicFeedCompany | null>(null);

  const requestToken = useRef(0);
  const loadingMoreRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const refreshRunAbort = useRef<AbortController | null>(null);
  const refreshInFlightRef = useRef(false);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setQuery(searchInput.trim().slice(0, 80));
    }, 320);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== "latest") params.set("tab", tab);
    if (companyType) params.set("type", companyType);
    if (query) params.set("q", query);
    const next = params.toString() ? `/feed?${params.toString()}` : "/feed";
    window.history.replaceState(window.history.state, "", next);
  }, [companyType, tab, query]);

  useEffect(() => () => {
    refreshRunAbort.current?.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const token = requestToken.current + 1;
    requestToken.current = token;
    loadingMoreRef.current = false;
    setLoading(true);
    setError("");
    setLoadMoreError("");
    setItems([]);
    setNextCursor(null);
    setHasMore(false);
    setLoadingMore(false);

    listFeed({ tab, type: companyType, q: query, signal: controller.signal })
      .then((result) => {
        if (token !== requestToken.current) return;
        setItems(result.items);
        setNextCursor(result.nextCursor);
        setHasMore(result.hasMore);
        setTypeCounts(result.typeCounts);
        setLastRefreshedAt(result.lastRefreshedAt);
      })
      .catch((loadError) => {
        if (loadError instanceof DOMException && loadError.name === "AbortError") return;
        if (token !== requestToken.current) return;
        setError(loadError instanceof Error ? loadError.message : "Could not load the Company Feed.");
      })
      .finally(() => {
        if (token === requestToken.current) setLoading(false);
      });

    return () => controller.abort();
  }, [companyType, tab, query, reloadKey]);

  const loadMore = useCallback(() => {
    if (loading || !hasMore || !nextCursor || loadingMoreRef.current) return;
    const token = requestToken.current;
    const cursor = nextCursor;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError("");
    listFeed({ tab, type: companyType, q: query, cursor })
      .then((result) => {
        if (token !== requestToken.current) return;
        setItems((current) => {
          const seen = new Set(current.map((item) => item.id));
          return [...current, ...result.items.filter((item) => !seen.has(item.id))];
        });
        setNextCursor(result.nextCursor);
        setHasMore(result.hasMore);
      })
      .catch((loadError) => {
        if (token !== requestToken.current) return;
        setLoadMoreError(loadError instanceof Error ? loadError.message : "Could not load more companies.");
      })
      .finally(() => {
        if (token !== requestToken.current) return;
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, [companyType, hasMore, loading, nextCursor, query, tab]);

  useEffect(() => {
    if (!hasMore || loading || loadMoreError) return;
    const node = sentinelRef.current;
    if (typeof IntersectionObserver !== "undefined" && node) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) loadMore();
        },
        { rootMargin: "700px 0px" }
      );
      observer.observe(node);
      return () => observer.disconnect();
    }
    const onScroll = () => {
      if (!node) return;
      if (node.getBoundingClientRect().top <= window.innerHeight + 700) loadMore();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [hasMore, loadMore, loadMoreError, loading]);

  const handleOpen = useCallback((company: PublicFeedCompany) => {
    setDrawerCompany(company);
    setDetailId(company.id);
  }, []);

  const handleCloseDrawer = useCallback(() => {
    setDetailId(null);
    setDrawerCompany(null);
  }, []);

  const handleSave = useCallback(async (company: PublicFeedCompany) => {
    if (savedIds.has(company.id) || savingId) return;
    setSavingId(company.id);
    try {
      const result = await saveFeedCompany(company.id);
      setSavedIds((current) => new Set(current).add(company.id));
      toast.success(result.existed ? "Already in your companies" : "Saved from Feed", {
        description: result.existed
          ? "Open Companies to find it in your researched or Saved from Feed lists."
          : "Find it under Saved from Feed on the Companies page."
      });
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : "Could not save this company.");
    } finally {
      setSavingId(null);
    }
  }, [savedIds, savingId]);

  const handleVerify = useCallback(async (company: PublicFeedCompany): Promise<VerifyFeedResponse | null> => {
    if (verifiedIds.has(company.id) || verifyingId) return null;
    setVerifyingId(company.id);
    try {
      const result = await verifyFeedCompany(company.id);
      setVerifiedIds((current) => new Set(current).add(company.id));
      if (result.verifiedBy) {
        setItems((current) => current.map((item) => (
          item.id === company.id ? { ...item, verifiedBy: result.verifiedBy } : item
        )));
      }
      if (result.alreadyVerified) {
        toast.info("You've already verified this company.");
      } else if (result.verifiedBy) {
        toast.success("Thanks — your verification was counted anonymously.");
      } else {
        toast.success("Thanks — your verification was counted anonymously.", {
          description: "The public count appears once a few people confirm the same company."
        });
      }
      return result;
    } catch (verifyError) {
      toast.error(verifyError instanceof Error ? verifyError.message : "Could not verify this company.");
      return null;
    } finally {
      setVerifyingId(null);
    }
  }, [verifyingId, verifiedIds]);

  const handleRefreshFeed = useCallback(async () => {
    if (refreshInFlightRef.current || refreshing) return;
    const controller = new AbortController();
    refreshRunAbort.current?.abort();
    refreshRunAbort.current = controller;
    refreshInFlightRef.current = true;
    setRefreshing(true);
    try {
      const outcome = await refreshFeed();
      if (outcome.status === "cooldown") {
        const minutes = Math.max(1, Math.ceil(outcome.retryAfterSeconds / 60));
        toast.info("The feed was refreshed recently.", {
          description: `You can ask again in about ${minutes} min. Showing the latest stored companies.`
        });
        setReloadKey((value) => value + 1);
        return;
      }
      if (outcome.status === "running") {
        toast.info("A refresh is already running.", {
          description: "We'll reload the feed as soon as it finishes."
        });
      } else {
        toast.info("Refreshing public company sources…", {
          description: "Hiring, funding and remote signals are checked and stored. This can take a minute."
        });
      }

      const deadline = Date.now() + 120_000;
      let finalStatus: FeedRefreshStatus | null = null;
      while (!controller.signal.aborted && Date.now() < deadline) {
        await abortableDelay(2500, controller.signal);
        if (controller.signal.aborted) return;
        try {
          const status = await getFeedRefreshStatus(controller.signal);
          if (!status.running && status.state !== "queued" && status.state !== "running") {
            finalStatus = status;
            break;
          }
        } catch (pollError) {
          if (pollError instanceof DOMException && pollError.name === "AbortError") return;
          // Transient status errors: keep polling until the deadline.
        }
      }
      if (controller.signal.aborted) return;

      setReloadKey((value) => value + 1);
      if (finalStatus?.state === "completed") {
        const created = finalStatus.result?.createdCompanies ?? 0;
        const published = finalStatus.result?.published ?? 0;
        toast.success("Company Feed refreshed", {
          description: published > 0 || created > 0
            ? `${published} public update${published === 1 ? "" : "s"} across ${created} new compan${created === 1 ? "y" : "ies"}.`
            : "Public sources checked. Stored companies are up to date."
        });
      } else if (finalStatus?.state === "failed") {
        toast.error("Feed refresh failed", {
          description: finalStatus.error ?? "Please try again shortly."
        });
      } else {
        toast.info("Refresh is still running", {
          description: "Stored companies are shown for now — refresh again in a minute to see new results."
        });
      }
    } catch (refreshError) {
      if (refreshError instanceof DOMException && refreshError.name === "AbortError") return;
      toast.error(refreshError instanceof Error ? refreshError.message : "Could not start a feed refresh.");
    } finally {
      if (refreshRunAbort.current === controller) refreshRunAbort.current = null;
      refreshInFlightRef.current = false;
      setRefreshing(false);
    }
  }, [refreshing]);

  const hasActiveFilters = tab !== "latest" || companyType !== null || Boolean(searchInput.trim());
  const detailCompany = useMemo(() => {
    if (!detailId) return null;
    return drawerCompany?.id === detailId ? drawerCompany : items.find((item) => item.id === detailId) ?? drawerCompany;
  }, [detailId, drawerCompany, items]);

  const viewStats = useMemo(() => {
    let hiring = 0;
    let funding = 0;
    let remote = 0;
    for (const item of items) {
      if (item.signals.some((signal) => signal.type === "HIRING")) hiring += 1;
      if (item.signals.some((signal) => signal.type === "SEED_FUNDING")) funding += 1;
      if (item.remoteFriendly || item.signals.some((signal) => signal.type === "REMOTE")) remote += 1;
    }
    return { loaded: items.length, hiring, funding, remote };
  }, [items]);

  return (
    <main className="feed-page workspace-ui">
      <header className="feed-appbar">
        <div className="feed-appbar-inner">
          <div className="feed-appbar-left">
            <button
              type="button"
              className="feed-menu-btn"
              onClick={() => shell?.openNavigation()}
              aria-label="Open workspace navigation"
              title="Open navigation"
            >
              <Glyph icon={Menu} size={20} strokeWidth={2} />
            </button>
            <button
              type="button"
              className="feed-brand"
              onClick={() => navigate("/feed")}
              aria-label="Company Feed"
            >
              <LogoMark size={32} />
              <Wordmark className="feed-brand-word" />
            </button>
            <span className="feed-live-chip">
              <span className="feed-live-dot" aria-hidden="true" />
              PUBLIC FEED
            </span>
          </div>

          <div className="feed-tabs" role="tablist" aria-label="Feed filters">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`feed-tab ${tab === item.id ? "is-active" : ""}`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="feed-appbar-tools">
            <div className="feed-search">
              <Glyph icon={Search} size={15} className="feed-search-icon" />
              <input
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search companies, industries, places…"
                aria-label="Search the Company Feed"
                maxLength={80}
                className="feed-search-input"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={() => setSearchInput("")}
                  aria-label="Clear search"
                  className="feed-search-clear"
                >
                  <Glyph icon={X} size={13} />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className={`feed-refresh-btn ${refreshing ? "is-refreshing" : ""}`}
              onClick={() => void handleRefreshFeed()}
              disabled={loading || refreshing}
              aria-label={refreshing ? "Refreshing public company sources" : "Refresh public company sources"}
              title={refreshing ? "Refreshing public sources…" : "Refresh from public sources — runs only when you ask"}
            >
              <Glyph icon={RefreshCw} size={16} className={loading || refreshing ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
      </header>

      <div className="feed-layout">
        <section className="feed-stream" aria-label="Company feed">
          <div className="feed-intro">
            <div className="feed-intro-copy">
              <p className="feed-intro-eyebrow">
                <Glyph icon={Radio} size={12} strokeWidth={2.4} /> PUBLIC COMPANY FEED
              </p>
              <h1 className="feed-intro-title">Fresh companies. Real signals.</h1>
              <p className="feed-intro-sub">
                Discover what&rsquo;s hiring, raising and going remote — stored from public sources for
                fast browsing, refreshed only when you ask, and verified by people without exposing personal data.
              </p>
              <div className="feed-intro-chips">
                <span className="feed-intro-chip">
                  <Glyph icon={RefreshCw} size={12} /> Refreshes only when you ask
                </span>
                <span className="feed-intro-chip">
                  <Glyph icon={ShieldCheck} size={12} /> Privacy-safe verification
                </span>
                {lastRefreshedAt ? (
                  <span className="feed-intro-chip">
                    <Glyph icon={Clock3} size={12} /> Updated {relativeTime(lastRefreshedAt)}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="feed-intro-art" aria-hidden="true">
              <span className="feed-intro-orb feed-intro-orb-a" />
              <span className="feed-intro-orb feed-intro-orb-b" />
              <span className="feed-intro-orb feed-intro-orb-c" />
              <span className="feed-intro-mark">
                <Glyph icon={Building2} size={38} strokeWidth={1.7} />
              </span>
            </div>
          </div>

          <div className="feed-type-filter" role="group" aria-label="Filter by company type">
            <span className="feed-type-filter-label">Company type</span>
            <div className="feed-type-chips">
              <button
                type="button"
                onClick={() => setCompanyType(null)}
                aria-pressed={companyType === null}
                className={`feed-type-chip ${companyType === null ? "is-active" : ""}`}
              >
                All types
              </button>
              {FEED_COMPANY_TYPES.map((option) => {
                const count = typeCounts[option.id] ?? 0;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setCompanyType(option.id)}
                    aria-pressed={companyType === option.id}
                    className={`feed-type-chip ${companyType === option.id ? "is-active" : ""}`}
                  >
                    {option.label}
                    {count > 0 ? <span className="feed-type-count">{count}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>

          {loading ? (
            <div className="feed-stream-list" aria-busy="true" aria-label="Loading companies">
              <SkeletonPosts count={4} />
            </div>
          ) : error && items.length === 0 ? (
            <div className="feed-state-card" role="alert">
              <span className="feed-state-icon is-error"><Glyph icon={RefreshCw} size={22} /></span>
              <h2>We couldn&rsquo;t load the Company Feed</h2>
              <p>{error}</p>
              <button type="button" onClick={() => setReloadKey((value) => value + 1)} className="btn-primary btn-sm mt-4">
                <Glyph icon={RefreshCw} size={13} /> Try again
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="feed-state-card">
              <span className="feed-state-icon"><Glyph icon={SearchX} size={22} /></span>
              <h2>{query ? `No companies match “${query}”` : "No companies in this view yet"}</h2>
              <p>
                {query || tab !== "latest" || companyType !== null
                  ? "Try a shorter search, another company type, or switch back to All to see every public company."
                  : "Ask for a refresh to pull public companies from the sources above. Companies are stored once and shared with everyone."}
              </p>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => {
                    setTab("latest");
                    setCompanyType(null);
                    setSearchInput("");
                    setQuery("");
                  }}
                  className="btn-primary btn-sm mt-4"
                >
                  Clear filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRefreshFeed()}
                  disabled={refreshing}
                  className="btn-ghost btn-sm mt-4"
                >
                  <Glyph icon={RefreshCw} size={13} className={refreshing ? "animate-spin" : ""} />
                  {refreshing ? "Refreshing public sources…" : "Refresh from public sources"}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="feed-stream-list">
                {items.map((company, index) => (
                  <CompanyPost
                    key={company.id}
                    company={company}
                    index={index}
                    saved={savedIds.has(company.id)}
                    verified={verifiedIds.has(company.id)}
                    saving={savingId === company.id}
                    verifying={verifyingId === company.id}
                    onOpen={handleOpen}
                    onSave={(target) => void handleSave(target)}
                    onVerify={(target) => void handleVerify(target)}
                  />
                ))}
                {loadingMore ? <SkeletonPosts count={2} /> : null}
              </div>

              {loadMoreError ? (
                <div className="feed-more-status is-error" role="alert">
                  <span>{loadMoreError}</span>
                  <button type="button" onClick={() => { setLoadMoreError(""); loadMore(); }} className="feed-retry-btn">
                    <Glyph icon={RefreshCw} size={13} /> Retry
                  </button>
                </div>
              ) : loadingMore ? (
                <div className="feed-more-status" aria-live="polite">
                  <Glyph icon={Loader2} size={15} className="animate-spin" /> Finding more companies…
                </div>
              ) : hasMore ? (
                <div ref={sentinelRef} className="feed-sentinel" aria-hidden="true" />
              ) : (
                <div className="feed-more-status is-end">
                  <Glyph icon={Check} size={14} /> You&rsquo;re all caught up — refresh anytime to look for new companies
                </div>
              )}
            </>
          )}
        </section>

        <aside className="feed-rail" aria-label="About the Company Feed">
          <section className="feed-rail-card feed-rail-stats">
            <div className="feed-rail-head">
              <span className="feed-rail-head-icon is-pine"><Glyph icon={TrendingUp} size={15} /></span>
              <div>
                <h2>In this view</h2>
                <p>Loaded on your screen right now</p>
              </div>
            </div>
            <div className="feed-stat-grid">
              <div className="feed-stat">
                <span className="feed-stat-value">{viewStats.loaded}</span>
                <span className="feed-stat-label">Companies</span>
              </div>
              <div className="feed-stat is-green">
                <span className="feed-stat-value">{viewStats.hiring}</span>
                <span className="feed-stat-label">Hiring</span>
              </div>
              <div className="feed-stat is-gold">
                <span className="feed-stat-value">{viewStats.funding}</span>
                <span className="feed-stat-label">Funding</span>
              </div>
              <div className="feed-stat is-coral">
                <span className="feed-stat-value">{viewStats.remote}</span>
                <span className="feed-stat-label">Remote</span>
              </div>
            </div>
            <p className="feed-rail-note">Keep scrolling — the next batch loads automatically.</p>
          </section>

          <section className="feed-rail-card">
            <div className="feed-rail-head">
              <span className="feed-rail-head-icon is-gold"><Glyph icon={Radio} size={15} /></span>
              <div>
                <h2>Public sources</h2>
                <p>Pulled when you ask, stored for fast reuse</p>
              </div>
            </div>
            <ul className="feed-source-list">
              {RAIL_SOURCES.map((source) => (
                <li key={source.name}>
                  <span className={`feed-source-dot ${source.tone}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="feed-source-name">{source.name}</span>
                    <span className="feed-source-note">{source.note}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="feed-rail-card feed-rail-privacy">
            <div className="feed-rail-head">
              <span className="feed-rail-head-icon is-green"><Glyph icon={ShieldCheck} size={15} /></span>
              <div>
                <h2>Verified by people</h2>
                <p>Anonymous, rounded and never personal</p>
              </div>
            </div>
            <p className="feed-rail-body">
              Counts only appear after at least three people confirm the same company, then display as
              <strong> 3+, 5+, 10+, 25+, 50+</strong> or <strong>100+</strong>. Names are never shown.
            </p>
            <button type="button" onClick={() => navigate("/settings")} className="feed-rail-link">
              Privacy settings <Glyph icon={ChevronRight} size={14} />
            </button>
          </section>
        </aside>
      </div>

      {detailId && detailCompany ? (
        <DetailDrawer
          companyId={detailId}
          saved={savedIds.has(detailId)}
          verified={verifiedIds.has(detailId)}
          saving={savingId === detailId}
          verifying={verifyingId === detailId}
          onClose={handleCloseDrawer}
          onSave={handleSave}
          onVerify={handleVerify}
        />
      ) : null}
    </main>
  );
}
