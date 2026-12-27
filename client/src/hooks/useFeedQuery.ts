import { useCallback, useEffect, useMemo, useState } from "react";
import type { FeedCompanyType, FeedTab } from "../lib/feed-api.js";
import {
  initialQueryFromUrl,
  initialTabFromUrl,
  initialTypeFromUrl
} from "../components/feed/feed-utils.js";

/**
 * Owns the feed's filter state and keeps it mirrored in the URL so a refresh
 * or shared link reopens the exact same tab, company type and search.
 */
export function useFeedQuery() {
  const [tab, setTab] = useState<FeedTab>(() => initialTabFromUrl());
  const [companyType, setCompanyType] = useState<FeedCompanyType | null>(() => initialTypeFromUrl());
  const [searchInput, setSearchInput] = useState(() => initialQueryFromUrl());
  const [query, setQuery] = useState(() => initialQueryFromUrl().trim().slice(0, 80));

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setQuery(searchInput.trim().slice(0, 80));
    }, 280);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== "latest") params.set("tab", tab);
    if (companyType) params.set("type", companyType);
    if (query) params.set("q", query);
    const next = params.toString() ? `/feed?${params.toString()}` : "/feed";
    window.history.replaceState(window.history.state, "", next);
  }, [companyType, query, tab]);

  const clearSearch = useCallback(() => {
    setSearchInput("");
    setQuery("");
  }, []);

  const resetFilters = useCallback(() => {
    setTab("latest");
    setCompanyType(null);
    setSearchInput("");
    setQuery("");
  }, []);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (tab !== "latest") count += 1;
    if (companyType) count += 1;
    if (searchInput.trim()) count += 1;
    return count;
  }, [companyType, searchInput, tab]);

  return {
    tab,
    setTab,
    companyType,
    setCompanyType,
    searchInput,
    setSearchInput,
    query,
    clearSearch,
    resetFilters,
    activeFilterCount
  };
}
