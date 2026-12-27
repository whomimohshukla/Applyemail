import { Building2, Clock3, Radio, RefreshCw, ShieldCheck } from "lucide-react";
import { Glyph } from "../Glyph.js";
import { formatCooldown, relativeTime, totalTypeCount } from "./feed-utils.js";
import type { FeedTypeCounts } from "../../lib/feed-api.js";

export function FeedHero({
  lastRefreshedAt,
  typeCounts,
  refreshing,
  cooldownSeconds
}: {
  lastRefreshedAt: string | null;
  typeCounts: FeedTypeCounts;
  refreshing: boolean;
  cooldownSeconds: number;
}) {
  const total = totalTypeCount(typeCounts);
  return (
    <section className="feed-intro" aria-labelledby="feed-hero-title">
      <div className="feed-intro-copy">
        <p className="feed-intro-eyebrow">
          <Glyph icon={Radio} size={12} strokeWidth={2.4} /> PUBLIC COMPANY FEED
        </p>
        <h1 id="feed-hero-title" className="feed-intro-title">
          Fresh companies. Real signals.
        </h1>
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
          {total > 0 ? (
            <span className="feed-intro-chip">
              <Glyph icon={Building2} size={12} /> {total} {total === 1 ? "company" : "companies"} in this view
            </span>
          ) : null}
          {refreshing ? (
            <span className="feed-intro-chip is-live" aria-live="polite">
              <Glyph icon={RefreshCw} size={12} className="animate-spin" /> Refreshing public sources…
            </span>
          ) : cooldownSeconds > 0 ? (
            <span className="feed-intro-chip" title="Refresh runs only when you ask, with a short cooldown to keep hosting free">
              <Glyph icon={Clock3} size={12} /> Next refresh in {formatCooldown(cooldownSeconds)}
            </span>
          ) : lastRefreshedAt ? (
            <span className="feed-intro-chip" title={new Date(lastRefreshedAt).toLocaleString()}>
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
    </section>
  );
}
