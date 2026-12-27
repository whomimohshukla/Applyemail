import { useCallback, useEffect, useRef, useState } from "react";
import {
  FEED_COMPANY_TYPES,
  listFeed,
  type FeedCompanyType,
  type FeedTab,
  type FeedTypeCounts,
  type PublicFeedCompany
} from "../lib/feed-api.js";

function emptyTypeCounts(): FeedTypeCounts {
  return Object.fromEntries(
    FEED_COMPANY_TYPES.map((option) => [option.id, 0])
  ) as FeedTypeCounts;
}

/**
 * Fetches the cached feed catalog, keeps cursor pagination and exposes the
 * sentinel ref for automatic "load more" as the reader scrolls.
 */
export function useFeedCatalog(options: {
  tab: FeedTab;
  companyType: FeedCompanyType | null;
  query: string;
}) {
  const { tab, companyType, query } = options;
  const [items, setItems] = useState<PublicFeedCompany[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [loadMoreError, setLoadMoreError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [typeCounts, setTypeCounts] = useState<FeedTypeCounts>(emptyTypeCounts);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);

  const requestToken = useRef(0);
  const loadingMoreRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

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
  }, [companyType, query, reloadKey, tab]);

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
        if (result.lastRefreshedAt) setLastRefreshedAt(result.lastRefreshedAt);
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

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const retryLoadMore = useCallback(() => {
    setLoadMoreError("");
    loadMore();
  }, [loadMore]);

  const updateCompanyVerified = useCallback((companyId: string, verifiedBy: string | null) => {
    if (!verifiedBy) return;
    setItems((current) => current.map((item) => (
      item.id === companyId ? { ...item, verifiedBy } : item
    )));
  }, []);

  return {
    items,
    nextCursor,
    hasMore,
    loading,
    loadingMore,
    error,
    loadMoreError,
    typeCounts,
    lastRefreshedAt,
    sentinelRef,
    reload,
    retryLoadMore,
    updateCompanyVerified
  };
}
