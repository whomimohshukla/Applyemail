import {
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronRight,
  Clock3,
  Database,
  ExternalLink,
  Globe2,
  Laptop,
  Loader2,
  MapPin,
  ShieldCheck,
  Sparkles,
  Users
} from "lucide-react";
import { CompanyLogo } from "../CompanyLogo.js";
import { Glyph } from "../Glyph.js";
import { feedCompanyTypeLabel, type PublicFeedCompany } from "../../lib/feed-api.js";
import {
  hostOf,
  linkedinCompanyHref,
  primarySignalOf,
  relativeTime,
  SIGNAL_STYLES,
  websiteHrefOf
} from "./feed-utils.js";
import { LinkedInIcon } from "./LinkedInIcon.js";

const FALLBACK_ACCENTS = ["#1e855b", "#f55b43", "#d99b1f", "#26a665", "#2b6655"];

function hashName(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997;
  return Math.abs(hash);
}

function fallbackAccent(name: string) {
  return FALLBACK_ACCENTS[hashName(name) % FALLBACK_ACCENTS.length]!;
}

export function VerifiedBadge({
  verifiedBy,
  compact = false
}: {
  verifiedBy: string | null;
  compact?: boolean;
}) {
  if (!verifiedBy) return null;
  return (
    <span className={`feed-verified-badge ${compact ? "is-compact" : ""}`}>
      <Glyph icon={ShieldCheck} size={compact ? 12 : 13} strokeWidth={2.2} />
      Verified by {verifiedBy} people
    </span>
  );
}

export function CompanyPost({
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
  const bar = style?.bar ?? "bg-[#2b6655]";
  const accent = style?.accent ?? fallbackAccent(company.name);
  const newest = relativeTime(company.newestAt || company.lastVerifiedAt);
  const newestTitle = company.newestAt || company.lastVerifiedAt
    ? new Date(company.newestAt || company.lastVerifiedAt || "").toLocaleString()
    : undefined;
  const subtitleParts = [company.industry, company.location].filter(Boolean);
  const otherSignals = company.signals.filter((signal) => signal.id !== primary?.id);
  const websiteHref = websiteHrefOf(company.website);

  return (
    <article
      className="feed-post group"
      style={{
        "--feed-delay": `${Math.min(index, 8) * 45}ms`,
        "--feed-accent": accent
      } as React.CSSProperties}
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
            <span className={`feed-type-badge is-${company.companyType}`}>
              <span className={`feed-type-icon is-${company.companyType}`} aria-hidden="true" />
              {feedCompanyTypeLabel(company.companyType)}
            </span>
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
            {company.sourceCount > 0 ? (
              <span className="feed-meta-chip">
                <Glyph icon={Database} size={11} /> {company.sourceCount} {company.sourceCount === 1 ? "source" : "sources"}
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
            <time className="feed-post-time" title={newestTitle} dateTime={company.newestAt || company.lastVerifiedAt || undefined}>
              <Glyph icon={Clock3} size={11} /> {newest}
            </time>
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
            {otherSignals.map((signal) => {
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
        <a
          href={linkedinCompanyHref(company)}
          target="_blank"
          rel="noopener noreferrer"
          className="feed-action-btn is-link is-linkedin"
          title={`Find ${company.name} on LinkedIn`}
        >
          <LinkedInIcon size={15} />
          <span>LinkedIn</span>
        </a>
      </footer>
    </article>
  );
}
