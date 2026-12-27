import { Menu, RefreshCw, Search, X } from "lucide-react";
import { Glyph } from "../Glyph.js";
import { LogoMark, Wordmark } from "../Logo.js";
import type { FeedTab } from "../../lib/feed-api.js";
import { FEED_TABS, relativeTime } from "./feed-utils.js";

export function FeedAppBar({
  navigate,
  onOpenMenu,
  tab,
  onTabChange,
  searchInput,
  onSearchInputChange,
  onClearSearch,
  refreshing,
  loading,
  onRefresh,
  lastRefreshedAt
}: {
  navigate: (path: string) => void;
  onOpenMenu: () => void;
  tab: FeedTab;
  onTabChange: (tab: FeedTab) => void;
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  onClearSearch: () => void;
  refreshing: boolean;
  loading: boolean;
  onRefresh: () => void;
  lastRefreshedAt: string | null;
}) {
  const refreshTitle = refreshing
    ? "Refreshing public sources…"
    : lastRefreshedAt
      ? `Refresh from public sources — last checked ${relativeTime(lastRefreshedAt)}`
      : "Refresh from public sources — runs only when you ask";

  return (
    <header className="feed-appbar">
      <div className="feed-appbar-inner">
        <div className="feed-appbar-left">
          <button
            type="button"
            className="feed-menu-btn"
            onClick={onOpenMenu}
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

        <div className="feed-tabs" role="group" aria-label="Filter companies by signal">
          {FEED_TABS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={tab === item.id}
                title={item.hint}
                onClick={() => onTabChange(item.id)}
                className={`feed-tab ${tab === item.id ? "is-active" : ""}`}
              >
                <Glyph icon={Icon} size={13} strokeWidth={2.1} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="feed-appbar-tools">
          <div className="feed-search">
            <Glyph icon={Search} size={15} className="feed-search-icon" />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => onSearchInputChange(event.target.value)}
              placeholder="Search companies, industries, places…"
              aria-label="Search the Company Feed"
              maxLength={80}
              className="feed-search-input"
            />
            {searchInput ? (
              <button
                type="button"
                onClick={onClearSearch}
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
            onClick={onRefresh}
            disabled={loading || refreshing}
            aria-label={refreshing ? "Refreshing public company sources" : "Refresh public company sources"}
            title={refreshTitle}
          >
            <Glyph icon={RefreshCw} size={15} className={loading || refreshing ? "animate-spin" : ""} />
            <span className="feed-refresh-label">{refreshing ? "Refreshing" : "Refresh"}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
