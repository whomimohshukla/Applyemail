import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Building2,
  Check,
  ExternalLink,
  Globe2,
  Laptop,
  Loader2,
  ShieldCheck,
  Users,
  X
} from "lucide-react";
import { CompanyLogo } from "../CompanyLogo.js";
import { Glyph } from "../Glyph.js";
import {
  feedCompanyTypeLabel,
  getFeedCompany,
  type PublicFeedCompany,
  type VerifyFeedResponse
} from "../../lib/feed-api.js";
import {
  formatDate,
  hostOf,
  linkedinCompanyHref,
  relativeTime,
  SIGNAL_STYLES,
  SOURCE_KIND_LABELS,
  websiteHrefOf
} from "./feed-utils.js";
import { LinkedInIcon } from "./LinkedInIcon.js";
import { VerifiedBadge } from "./FeedPost.js";

export function DetailDrawer({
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
  const websiteHref = company ? websiteHrefOf(company.website) : null;

  return createPortal(
    <div className="feed-drawer-root" role="presentation">
      <div className="feed-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        className="feed-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={company ? `${company.name} details` : "Company details"}
      >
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
                  <span className={`feed-type-badge is-${company.companyType}`}>
                    <span className={`feed-type-icon is-${company.companyType}`} aria-hidden="true" />
                    {feedCompanyTypeLabel(company.companyType)}
                  </span>
                  {company.verifiedBy ? <VerifiedBadge verifiedBy={company.verifiedBy} /> : null}
                  {company.remoteFriendly ? (
                    <span className="feed-meta-chip"><Glyph icon={Laptop} size={11} /> Remote-friendly</span>
                  ) : null}
                  {company.teamSize ? (
                    <span className="feed-meta-chip"><Glyph icon={Users} size={11} /> {company.teamSize} people</span>
                  ) : null}
                  {company.sourceCount > 0 ? (
                    <span className="feed-meta-chip">{company.sourceCount} {company.sourceCount === 1 ? "source" : "sources"}</span>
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
              {websiteHref ? (
                <a
                  href={websiteHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="feed-detail-btn is-link"
                >
                  <Glyph icon={Globe2} size={14} /> Website <Glyph icon={ArrowUpRight} size={12} />
                </a>
              ) : null}
              <a
                href={linkedinCompanyHref(company)}
                target="_blank"
                rel="noopener noreferrer"
                className="feed-detail-btn is-link"
                title={`Find ${company.name} on LinkedIn`}
              >
                <LinkedInIcon size={14} /> LinkedIn <Glyph icon={ArrowUpRight} size={12} />
              </a>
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
                        <span className="min-w-0 flex-1 truncate font-semibold text-[#2b2820]" title={source.name}>{source.name}</span>
                        <span className="shrink-0 text-[10.5px] text-[#8a8171]">{relativeTime(source.lastCheckedAt)}</span>
                        <Glyph icon={ArrowUpRight} size={12} className="shrink-0 text-[#8a8171]" />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[12px] leading-5 text-[#7a7264]">
                  Public source links appear after a refresh finds them for this company.
                </p>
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
