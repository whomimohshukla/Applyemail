import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, SearchX } from "lucide-react";
import { Glyph } from "../components/Glyph.js";
import { useWorkspaceShell } from "../components/WorkspaceShell.js";
import { useFeedActions } from "../hooks/useFeedActions.js";
import { useFeedCatalog } from "../hooks/useFeedCatalog.js";
import { useFeedQuery } from "../hooks/useFeedQuery.js";
import type { PublicFeedCompany } from "../lib/feed-api.js";
import { DetailDrawer } from "../components/feed/DetailDrawer.js";
import { FeedAppBar } from "../components/feed/FeedAppBar.js";
import { FeedBottomNav } from "../components/feed/FeedBottomNav.js";
import { FeedFilterBar } from "../components/feed/FeedFilterBar.js";
import { FeedHero } from "../components/feed/FeedHero.js";
import { FeedQuickNav } from "../components/feed/FeedQuickNav.js";
import { CompanyPost } from "../components/feed/FeedPost.js";
import { FeedRail, type FeedViewStats } from "../components/feed/FeedRail.js";
import {
  FeedStateCard,
  FeedStreamFooter,
  SkeletonPosts
} from "../components/feed/FeedStates.js";
import { totalTypeCount } from "../components/feed/feed-utils.js";

export function FeedPage({ navigate }: { navigate: (path: string) => void }) {
  const shell = useWorkspaceShell();
  const queryState = useFeedQuery();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [drawerCompany, setDrawerCompany] = useState<PublicFeedCompany | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);
  const queryKeyRef = useRef("");

  const catalog = useFeedCatalog({
    tab: queryState.tab,
    companyType: queryState.companyType,
    query: queryState.query
  });

  const actions = useFeedActions({
    onVerified: catalog.updateCompanyVerified,
    onFeedStale: catalog.reload
  });

  const handleOpen = useCallback((company: PublicFeedCompany) => {
    setDrawerCompany(company);
    setDetailId(company.id);
  }, []);

  const handleCloseDrawer = useCallback(() => {
    setDetailId(null);
    setDrawerCompany(null);
  }, []);

  const detailCompany = useMemo(() => {
    if (!detailId) return null;
    return drawerCompany?.id === detailId
      ? drawerCompany
      : catalog.items.find((item) => item.id === detailId) ?? drawerCompany;
  }, [catalog.items, detailId, drawerCompany]);

  const viewStats = useMemo<FeedViewStats>(() => {
    let hiring = 0;
    let funding = 0;
    let remote = 0;
    for (const item of catalog.items) {
      if (item.signals.some((signal) => signal.type === "HIRING")) hiring += 1;
      if (item.signals.some((signal) => signal.type === "SEED_FUNDING")) funding += 1;
      if (item.remoteFriendly || item.signals.some((signal) => signal.type === "REMOTE")) remote += 1;
    }
    return { loaded: catalog.items.length, hiring, funding, remote };
  }, [catalog.items]);

  const resultCount = queryState.companyType
    ? catalog.typeCounts[queryState.companyType] ?? 0
    : totalTypeCount(catalog.typeCounts);

  // When a filter changes while the reader is deep in the stream, glide back
  // to the top of the results instead of leaving them stranded mid-page.
  useEffect(() => {
    const key = `${queryState.tab}|${queryState.companyType ?? "all"}|${queryState.query}`;
    if (!queryKeyRef.current) {
      queryKeyRef.current = key;
      return;
    }
    if (queryKeyRef.current === key) return;
    queryKeyRef.current = key;
    const node = resultsRef.current;
    if (!node) return;
    const appbar = document.querySelector<HTMLElement>(".feed-appbar");
    const sticky = appbar ? window.getComputedStyle(appbar).position === "sticky" : false;
    const offset = (sticky && appbar ? appbar.offsetHeight : 0) + 12;
    const top = Math.max(0, node.getBoundingClientRect().top + window.scrollY - offset);
    if (window.scrollY <= top + 4) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
  }, [queryState.companyType, queryState.query, queryState.tab]);

  const emptyTitle = queryState.query
    ? `No companies match “${queryState.query}”`
    : "No companies in this view yet";

  return (
    <main className="feed-page workspace-ui">
      <FeedAppBar
        navigate={navigate}
        onOpenMenu={() => shell?.openNavigation()}
        tab={queryState.tab}
        onTabChange={queryState.setTab}
        searchInput={queryState.searchInput}
        onSearchInputChange={queryState.setSearchInput}
        onClearSearch={queryState.clearSearch}
        refreshing={actions.refreshing}
        cooldownSeconds={actions.cooldownSeconds}
        loading={catalog.loading}
        onRefresh={() => void actions.refresh()}
        lastRefreshedAt={catalog.lastRefreshedAt}
      />

      <div className="feed-layout">
        <section ref={resultsRef} className="feed-stream" id="feed-results" aria-label="Company feed">
          <FeedHero
            lastRefreshedAt={catalog.lastRefreshedAt}
            typeCounts={catalog.typeCounts}
            refreshing={actions.refreshing}
            cooldownSeconds={actions.cooldownSeconds}
          />

          <FeedFilterBar
            tab={queryState.tab}
            companyType={queryState.companyType}
            onCompanyTypeChange={queryState.setCompanyType}
            typeCounts={catalog.typeCounts}
            query={queryState.query}
            onResetFilters={queryState.resetFilters}
            onClearSearch={queryState.clearSearch}
            activeFilterCount={queryState.activeFilterCount}
            loadedCount={catalog.items.length}
            resultCount={resultCount}
            loading={catalog.loading}
          />

          <details className="feed-rail-disclosure">
            <summary>Feed overview, sources &amp; privacy</summary>
            <div className="feed-rail-disclosure-body">
              <FeedRail
                stats={viewStats}
                typeCounts={catalog.typeCounts}
                companyType={queryState.companyType}
                onCompanyTypeChange={queryState.setCompanyType}
                navigate={navigate}
                variant="inline"
              />
            </div>
          </details>

          {catalog.loading ? (
            <div className="feed-stream-list" aria-busy="true" aria-label="Loading companies">
              <SkeletonPosts count={4} />
            </div>
          ) : catalog.error && catalog.items.length === 0 ? (
            <FeedStateCard
              tone="error"
              icon={<Glyph icon={RefreshCw} size={22} />}
              title="We couldn’t load the Company Feed"
              action={
                <button
                  type="button"
                  onClick={catalog.reload}
                  className="btn-primary btn-sm"
                >
                  <Glyph icon={RefreshCw} size={13} /> Try again
                </button>
              }
            >
              {catalog.error}
            </FeedStateCard>
          ) : catalog.items.length === 0 ? (
            <FeedStateCard
              icon={<Glyph icon={SearchX} size={22} />}
              title={emptyTitle}
              action={queryState.activeFilterCount > 0 ? (
                <button
                  type="button"
                  onClick={queryState.resetFilters}
                  className="btn-primary btn-sm"
                >
                  Clear filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void actions.refresh()}
                  disabled={actions.refreshing}
                  className="btn-ghost btn-sm"
                >
                  <Glyph icon={RefreshCw} size={13} className={actions.refreshing ? "animate-spin" : ""} />
                  {actions.refreshing ? "Refreshing public sources…" : "Refresh from public sources"}
                </button>
              )}
            >
              {queryState.query || queryState.tab !== "latest" || queryState.companyType !== null
                ? "Try a shorter search, another company type, or clear filters to see every public company."
                : "Ask for a refresh to pull public companies from the sources in the sidebar. Companies are stored once and shared for fast browsing."}
            </FeedStateCard>
          ) : (
            <>
              <div className="feed-stream-list">
                {catalog.items.map((company, index) => (
                  <CompanyPost
                    key={company.id}
                    company={company}
                    index={index}
                    saved={actions.savedIds.has(company.id)}
                    verified={actions.verifiedIds.has(company.id)}
                    saving={actions.savingId === company.id}
                    verifying={actions.verifyingId === company.id}
                    onOpen={handleOpen}
                    onSave={(target) => void actions.saveCompany(target)}
                    onVerify={(target) => void actions.verifyCompany(target)}
                  />
                ))}
                {catalog.loadingMore ? <SkeletonPosts count={2} /> : null}
              </div>

              <FeedStreamFooter
                sentinelRef={catalog.sentinelRef}
                loadingMore={catalog.loadingMore}
                loadMoreError={catalog.loadMoreError}
                hasMore={catalog.hasMore}
                onRetry={catalog.retryLoadMore}
              />
            </>
          )}
        </section>

        <FeedRail
          stats={viewStats}
          typeCounts={catalog.typeCounts}
          companyType={queryState.companyType}
          onCompanyTypeChange={queryState.setCompanyType}
          navigate={navigate}
          variant="sidebar"
        />
      </div>

      <FeedQuickNav
        itemCount={catalog.items.length}
        refreshing={actions.refreshing}
        cooldownSeconds={actions.cooldownSeconds}
        loading={catalog.loading}
        lastRefreshedAt={catalog.lastRefreshedAt}
        onRefresh={() => void actions.refresh()}
        hidden={Boolean(detailId)}
      />

      <FeedBottomNav
        navigate={navigate}
        onOpenMenu={() => shell?.openNavigation()}
        hidden={Boolean(detailId)}
      />

      {detailId && detailCompany ? (
        <DetailDrawer
          companyId={detailId}
          saved={actions.savedIds.has(detailId)}
          verified={actions.verifiedIds.has(detailId)}
          saving={actions.savingId === detailId}
          verifying={actions.verifyingId === detailId}
          onClose={handleCloseDrawer}
          onSave={actions.saveCompany}
          onVerify={actions.verifyCompany}
        />
      ) : null}
    </main>
  );
}
