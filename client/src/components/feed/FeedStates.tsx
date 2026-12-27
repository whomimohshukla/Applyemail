import type { ReactNode, RefObject } from "react";
import { Check, Loader2, RefreshCw } from "lucide-react";
import { Glyph } from "../Glyph.js";

export function SkeletonPosts({ count = 4 }: { count?: number }) {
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

export function FeedStateCard({
  icon,
  tone = "default",
  title,
  children,
  action
}: {
  icon: ReactNode;
  tone?: "default" | "error";
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="feed-state-card" role={tone === "error" ? "alert" : undefined}>
      <span className={`feed-state-icon ${tone === "error" ? "is-error" : ""}`}>{icon}</span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action ? <div className="feed-state-action">{action}</div> : null}
    </div>
  );
}

export function FeedStreamFooter({
  sentinelRef,
  loadingMore,
  loadMoreError,
  hasMore,
  onRetry
}: {
  sentinelRef: RefObject<HTMLDivElement>;
  loadingMore: boolean;
  loadMoreError: string;
  hasMore: boolean;
  onRetry: () => void;
}) {
  if (loadMoreError) {
    return (
      <div className="feed-more-status is-error" role="alert">
        <span>{loadMoreError}</span>
        <button type="button" onClick={onRetry} className="feed-retry-btn">
          <Glyph icon={RefreshCw} size={13} /> Retry
        </button>
      </div>
    );
  }
  if (loadingMore) {
    return (
      <div className="feed-more-status" aria-live="polite">
        <Glyph icon={Loader2} size={15} className="animate-spin" /> Finding more companies…
      </div>
    );
  }
  if (hasMore) {
    return <div ref={sentinelRef} className="feed-sentinel" aria-hidden="true" />;
  }
  return (
    <div className="feed-more-status is-end">
      <Glyph icon={Check} size={14} /> You&rsquo;re all caught up — refresh anytime to look for new companies
    </div>
  );
}
