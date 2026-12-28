import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, RefreshCw } from "lucide-react";
import { Glyph } from "../Glyph.js";
import { formatCooldown, relativeTime } from "./feed-utils.js";

const SHOW_AFTER_PX = 280;
const BOTTOM_TOLERANCE_PX = 96;

type ScrollState = {
  visible: boolean;
  atBottom: boolean;
};

/**
 * Floating quick controls for the long infinite feed: always-available refresh
 * plus one-tap jumps to the bottom and back to the top. On narrow screens the
 * top app bar scrolls away, so this dock keeps the essential actions reachable
 * wherever the reader is in the stream.
 */
export function FeedQuickNav({
  itemCount,
  refreshing,
  cooldownSeconds,
  loading,
  lastRefreshedAt,
  onRefresh,
  hidden = false
}: {
  itemCount: number;
  refreshing: boolean;
  cooldownSeconds: number;
  loading: boolean;
  lastRefreshedAt: string | null;
  onRefresh: () => void;
  hidden?: boolean;
}) {
  const [scrollState, setScrollState] = useState<ScrollState>({
    visible: false,
    atBottom: false
  });
  const scrollStateRef = useRef<ScrollState>(scrollState);

  useEffect(() => {
    const update = () => {
      const y = window.scrollY;
      const root = document.documentElement;
      const maxScroll = Math.max(0, root.scrollHeight - window.innerHeight);
      const next: ScrollState = {
        visible: y > SHOW_AFTER_PX,
        atBottom: maxScroll - y <= BOTTOM_TOLERANCE_PX
      };
      const previous = scrollStateRef.current;
      if (previous.visible === next.visible && previous.atBottom === next.atBottom) return;
      scrollStateRef.current = next;
      setScrollState(next);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [itemCount]);

  const scrollBehavior = useCallback((): ScrollBehavior => (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
  ), []);

  const scrollToTop = useCallback(() => {
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }, [scrollBehavior]);

  const scrollToBottom = useCallback(() => {
    window.scrollTo({
      top: document.documentElement.scrollHeight,
      behavior: scrollBehavior()
    });
  }, [scrollBehavior]);

  if (hidden || !scrollState.visible) return null;

  const coolingDown = cooldownSeconds > 0 && !refreshing;
  const busy = refreshing || loading;
  const refreshLabel = refreshing
    ? "Refreshing"
    : coolingDown
      ? `Wait ${formatCooldown(cooldownSeconds)}`
      : "Refresh";
  const refreshTitle = refreshing
    ? "Refreshing public sources…"
    : coolingDown
      ? `Next manual refresh available in ${formatCooldown(cooldownSeconds)}`
      : lastRefreshedAt
        ? `Refresh from public sources — last checked ${relativeTime(lastRefreshedAt)}`
        : "Refresh from public sources — runs only when you ask";

  return (
    <div
      className="feed-quick-nav"
      role="toolbar"
      aria-label="Feed navigation and refresh"
      aria-orientation="horizontal"
    >
      <button
        type="button"
        className={`feed-quick-refresh ${refreshing ? "is-refreshing" : ""} ${coolingDown ? "is-cooldown" : ""}`}
        onClick={onRefresh}
        disabled={loading || refreshing || coolingDown}
        aria-label={refreshing ? "Refreshing public company sources" : coolingDown ? `Next refresh available in ${formatCooldown(cooldownSeconds)}` : "Refresh public company sources"}
        title={refreshTitle}
      >
        <Glyph icon={RefreshCw} size={15} className={busy ? "animate-spin" : ""} />
        <span className="feed-quick-refresh-label">{refreshLabel}</span>
      </button>
      <span className="feed-quick-divider" aria-hidden="true" />
      <button
        type="button"
        className="feed-quick-icon"
        onClick={scrollToBottom}
        disabled={scrollState.atBottom}
        aria-label="Scroll to bottom of the feed"
        title="Go to the bottom"
      >
        <Glyph icon={ArrowDown} size={18} strokeWidth={2.1} />
      </button>
      <button
        type="button"
        className="feed-quick-icon is-top"
        onClick={scrollToTop}
        aria-label="Back to top of the feed"
        title="Back to top"
      >
        <Glyph icon={ArrowUp} size={18} strokeWidth={2.1} />
      </button>
    </div>
  );
}
