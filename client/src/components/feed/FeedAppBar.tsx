import { Menu, Search, X } from "lucide-react";
import { Glyph } from "../Glyph.js";
import { LogoMark, Wordmark } from "../Logo.js";
import type { FeedTab } from "../../lib/feed-api.js";
import { FEED_TABS } from "./feed-utils.js";

export function FeedAppBar({
  navigate,
  onOpenMenu,
  tab,
  onTabChange,
  searchInput,
  onSearchInputChange,
  onClearSearch,
  refreshing,
  loading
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
}) {
  const busy = refreshing || loading;

  return (
    <header className="feed-appbar">
      <span className={`feed-progress-bar ${busy ? "is-active" : ""}`} aria-hidden="true" />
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
                data-tab={item.id}
              >
                <Glyph icon={Icon} size={13} strokeWidth={2.1} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="feed-appbar-tools">
          <div className="feed-search" role="search">
            <Glyph icon={Search} size={16} className="feed-search-icon" />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => onSearchInputChange(event.target.value)}
              placeholder="Search companies…"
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
        </div>
      </div>
    </header>
  );
}
