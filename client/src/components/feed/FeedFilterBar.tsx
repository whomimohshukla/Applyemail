import { RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { Glyph } from "../Glyph.js";
import {
  FEED_COMPANY_TYPES,
  feedCompanyTypeLabel,
  type FeedCompanyType,
  type FeedTab,
  type FeedTypeCounts
} from "../../lib/feed-api.js";
import { FEED_TABS, totalTypeCount } from "./feed-utils.js";

/**
 * Always-visible filter panel. Company-type chips wrap onto multiple rows
 * instead of hiding behind a scrollbar, so every filter is discoverable and
 * reachable on both desktop and mobile.
 */
export function FeedFilterBar({
  tab,
  companyType,
  onCompanyTypeChange,
  typeCounts,
  query,
  onResetFilters,
  onClearSearch,
  activeFilterCount,
  loadedCount,
  resultCount,
  loading
}: {
  tab: FeedTab;
  companyType: FeedCompanyType | null;
  onCompanyTypeChange: (type: FeedCompanyType | null) => void;
  typeCounts: FeedTypeCounts;
  query: string;
  onResetFilters: () => void;
  onClearSearch: () => void;
  activeFilterCount: number;
  loadedCount: number;
  resultCount: number;
  loading: boolean;
}) {
  const allCount = totalTypeCount(typeCounts);
  const activeTab = FEED_TABS.find((item) => item.id === tab);
  const hasFilters = activeFilterCount > 0;

  return (
    <section className="feed-filters" aria-label="Filter companies">
      <div className="feed-filters-head">
        <div className="feed-filters-title">
          <span className="feed-filters-icon">
            <Glyph icon={SlidersHorizontal} size={14} strokeWidth={2.1} />
          </span>
          <div>
            <h2>Filters</h2>
            <p>Choose a company type or narrow the feed by signal and search.</p>
          </div>
        </div>
        <div className="feed-filters-meta">
          <span className="feed-filters-count" aria-live="polite">
            {loading && resultCount === 0 ? (
              "Loading companies…"
            ) : (
              <>
                <strong>{resultCount}</strong> {resultCount === 1 ? "company" : "companies"}
                {loadedCount > 0 && loadedCount !== resultCount ? (
                  <span className="feed-filters-loaded"> · {loadedCount} loaded</span>
                ) : null}
              </>
            )}
          </span>
          {hasFilters ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="feed-filter-reset"
              title="Clear every feed filter"
            >
              <Glyph icon={RotateCcw} size={12} />
              Clear all
              <span className="feed-filter-count-dot">{activeFilterCount}</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="feed-filter-row">
        <span className="feed-filter-label">Company type</span>
        <div className="feed-type-chips" role="group" aria-label="Company type">
          <button
            type="button"
            onClick={() => onCompanyTypeChange(null)}
            aria-pressed={companyType === null}
            className={`feed-type-chip ${companyType === null ? "is-active" : ""}`}
          >
            <span className="feed-type-icon is-all" aria-hidden="true" />
            <span>All types</span>
            <span className="feed-type-count">{allCount}</span>
          </button>
          {FEED_COMPANY_TYPES.map((option) => {
            const count = typeCounts[option.id] ?? 0;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onCompanyTypeChange(option.id)}
                aria-pressed={companyType === option.id}
                className={`feed-type-chip ${companyType === option.id ? "is-active" : ""} ${count === 0 ? "is-empty" : ""}`}
              >
                <span className={`feed-type-icon is-${option.id}`} aria-hidden="true" />
                <span>{option.label}</span>
                <span className={`feed-type-count ${count === 0 ? "is-zero" : ""}`}>{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {hasFilters ? (
        <div className="feed-active-filters" aria-label="Active filters">
          <span className="feed-active-label">Active</span>
          {tab !== "latest" && activeTab ? (
            <span className="feed-active-chip">
              {activeTab.label}
            </span>
          ) : null}
          {companyType ? (
            <span className="feed-active-chip is-type">
              <span className={`feed-type-icon is-${companyType}`} aria-hidden="true" />
              {feedCompanyTypeLabel(companyType)}
            </span>
          ) : null}
          {query ? (
            <span className="feed-active-chip is-query">
              “{query}”
              <button
                type="button"
                onClick={onClearSearch}
                aria-label="Clear search query"
                className="feed-active-chip-clear"
              >
                <Glyph icon={X} size={11} />
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
