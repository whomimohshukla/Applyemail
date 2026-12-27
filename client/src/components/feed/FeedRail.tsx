import { ChevronRight, Radio, ShieldCheck, SlidersHorizontal, TrendingUp } from "lucide-react";
import { Glyph } from "../Glyph.js";
import {
  FEED_COMPANY_TYPES,
  feedCompanyTypeLabel,
  type FeedCompanyType,
  type FeedTypeCounts
} from "../../lib/feed-api.js";
import { RAIL_SOURCES, totalTypeCount } from "./feed-utils.js";

export type FeedViewStats = {
  loaded: number;
  hiring: number;
  funding: number;
  remote: number;
};

export function FeedRail({
  stats,
  typeCounts,
  companyType,
  onCompanyTypeChange,
  navigate,
  variant = "sidebar"
}: {
  stats: FeedViewStats;
  typeCounts: FeedTypeCounts;
  companyType: FeedCompanyType | null;
  onCompanyTypeChange: (type: FeedCompanyType | null) => void;
  navigate: (path: string) => void;
  variant?: "sidebar" | "inline";
}) {
  const total = totalTypeCount(typeCounts);
  const maxCount = Math.max(1, ...FEED_COMPANY_TYPES.map((option) => typeCounts[option.id] ?? 0));

  return (
    <aside
      className={`feed-rail ${variant === "inline" ? "is-inline" : "is-sidebar"}`}
      aria-label="About the Company Feed"
    >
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
            <span className="feed-stat-value">{stats.loaded}</span>
            <span className="feed-stat-label">Companies</span>
          </div>
          <div className="feed-stat is-green">
            <span className="feed-stat-value">{stats.hiring}</span>
            <span className="feed-stat-label">Hiring</span>
          </div>
          <div className="feed-stat is-gold">
            <span className="feed-stat-value">{stats.funding}</span>
            <span className="feed-stat-label">Funding</span>
          </div>
          <div className="feed-stat is-coral">
            <span className="feed-stat-value">{stats.remote}</span>
            <span className="feed-stat-label">Remote</span>
          </div>
        </div>
        <p className="feed-rail-note">
          {total} {total === 1 ? "company matches" : "companies match"} your current filters. Keep scrolling and the next batch loads automatically.
        </p>
      </section>

      <section className="feed-rail-card feed-rail-mix">
        <div className="feed-rail-head">
          <span className="feed-rail-head-icon is-green"><Glyph icon={SlidersHorizontal} size={15} /></span>
          <div>
            <h2>Company mix</h2>
            <p>Tap a type to filter the feed</p>
          </div>
        </div>
        <div className="feed-mix-list" role="group" aria-label="Company types in this view">
          {companyType ? (
            <button
              type="button"
              onClick={() => onCompanyTypeChange(null)}
              className="feed-mix-all"
            >
              <span>Show all types</span>
              <span>{total}</span>
            </button>
          ) : null}
          {FEED_COMPANY_TYPES.map((option) => {
            const count = typeCounts[option.id] ?? 0;
            const active = companyType === option.id;
            const width = count > 0 ? Math.max(6, Math.round((count / maxCount) * 100)) : 0;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onCompanyTypeChange(option.id)}
                disabled={count === 0 && !active}
                aria-pressed={active}
                className={`feed-mix-row ${active ? "is-active" : ""}`}
                title={`Filter by ${feedCompanyTypeLabel(option.id)} (${count})`}
              >
                <span className="feed-mix-label">
                  <span className={`feed-type-icon is-${option.id}`} aria-hidden="true" />
                  <span>{feedCompanyTypeLabel(option.id)}</span>
                </span>
                <span className="feed-mix-track" aria-hidden="true">
                  <span
                    className={`feed-mix-fill is-${option.id}`}
                    style={{ width: `${width}%` }}
                  />
                </span>
                <span className="feed-mix-count">{count}</span>
              </button>
            );
          })}
        </div>
        <p className="feed-rail-note">Company type is inferred from public industry and description data.</p>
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
  );
}
