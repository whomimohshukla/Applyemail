import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "../lib/feedback.js";
import {
  getFeedRefreshStatus,
  refreshFeed,
  saveFeedCompany,
  verifyFeedCompany,
  type FeedRefreshStatus,
  type PublicFeedCompany,
  type VerifyFeedResponse
} from "../lib/feed-api.js";
import { abortableDelay } from "../components/feed/feed-utils.js";

const REFRESH_POLL_INTERVAL_MS = 2500;
const REFRESH_WAIT_LIMIT_MS = 5 * 60 * 1000;

/**
 * Poll a running refresh until it settles or the wait limit expires. Returns
 * null when the caller aborted or the job is still running at the deadline.
 */
async function waitForFeedRefreshSettlement(
  controller: AbortController
): Promise<FeedRefreshStatus | null> {
  const deadline = Date.now() + REFRESH_WAIT_LIMIT_MS;
  while (!controller.signal.aborted && Date.now() < deadline) {
    await abortableDelay(REFRESH_POLL_INTERVAL_MS, controller.signal);
    if (controller.signal.aborted) return null;
    try {
      const status = await getFeedRefreshStatus(controller.signal);
      if (!status.running && status.state !== "queued" && status.state !== "running") {
        return status;
      }
    } catch (pollError) {
      if (pollError instanceof DOMException && pollError.name === "AbortError") return null;
      // Transient status errors: keep polling until the deadline.
    }
  }
  return null;
}

/**
 * Save, verify and manual-refresh actions with their in-flight state. Kept
 * separate from list loading so components only receive the actions they use.
 */
export function useFeedActions(options: {
  onVerified: (companyId: string, verifiedBy: string | null) => void;
  onFeedStale: () => void;
}) {
  const { onVerified, onFeedStale } = options;
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [verifiedIds, setVerifiedIds] = useState<Set<string>>(new Set());
  const [savingId, setSavingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());

  const refreshRunAbort = useRef<AbortController | null>(null);
  const refreshInFlightRef = useRef(false);

  useEffect(() => () => {
    refreshRunAbort.current?.abort();
  }, []);

  useEffect(() => {
    if (!cooldownUntil) return;
    setClockNow(Date.now());
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  useEffect(() => {
    if (cooldownUntil && clockNow >= cooldownUntil) setCooldownUntil(null);
  }, [clockNow, cooldownUntil]);

  const cooldownSeconds = cooldownUntil
    ? Math.max(0, Math.ceil((cooldownUntil - clockNow) / 1000))
    : 0;

  const startCooldown = useCallback((seconds: number) => {
    if (seconds <= 0) return;
    const until = Date.now() + seconds * 1000;
    setCooldownUntil((current) => Math.max(current ?? 0, until));
    setClockNow(Date.now());
  }, []);

  const saveCompany = useCallback(async (company: PublicFeedCompany) => {
    if (savedIds.has(company.id) || savingId) return;
    setSavingId(company.id);
    try {
      const result = await saveFeedCompany(company.id);
      setSavedIds((current) => new Set(current).add(company.id));
      toast.success(result.existed ? "Already in your companies" : "Saved from Feed", {
        description: result.existed
          ? "Open Companies to find it in your researched or Saved from Feed lists."
          : "Find it under Saved from Feed on the Companies page."
      });
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : "Could not save this company.");
    } finally {
      setSavingId(null);
    }
  }, [savedIds, savingId]);

  const verifyCompany = useCallback(async (company: PublicFeedCompany): Promise<VerifyFeedResponse | null> => {
    if (verifiedIds.has(company.id) || verifyingId) return null;
    setVerifyingId(company.id);
    try {
      const result = await verifyFeedCompany(company.id);
      setVerifiedIds((current) => new Set(current).add(company.id));
      if (result.verifiedBy) onVerified(company.id, result.verifiedBy);
      if (result.alreadyVerified) {
        toast.info("You've already verified this company.");
      } else if (result.verifiedBy) {
        toast.success("Thanks — your verification was counted anonymously.");
      } else {
        toast.success("Thanks — your verification was counted anonymously.", {
          description: "The public count appears once a few people confirm the same company."
        });
      }
      return result;
    } catch (verifyError) {
      toast.error(verifyError instanceof Error ? verifyError.message : "Could not verify this company.");
      return null;
    } finally {
      setVerifyingId(null);
    }
  }, [onVerified, verifiedIds, verifyingId]);

  const applyRefreshOutcome = useCallback((finalStatus: FeedRefreshStatus | null) => {
    if (finalStatus?.retryAfterSeconds && finalStatus.retryAfterSeconds > 0) {
      startCooldown(finalStatus.retryAfterSeconds);
    }
    onFeedStale();
    if (finalStatus?.state === "completed") {
      const created = finalStatus.result?.createdCompanies ?? 0;
      const published = finalStatus.result?.published ?? 0;
      toast.success("Company Feed refreshed", {
        description: published > 0 || created > 0
          ? `${published} public update${published === 1 ? "" : "s"} across ${created} new compan${created === 1 ? "y" : "ies"}.`
          : "Public sources checked. Stored companies are up to date."
      });
    } else if (finalStatus?.state === "failed") {
      toast.error("Feed refresh failed", {
        description: finalStatus.error ?? "Please try again shortly."
      });
    } else {
      toast.info("Refresh is still running in the background", {
        description: "Stored companies are shown for now. The feed reloads automatically when the refresh finishes, or open Feed again in a few minutes."
      });
    }
  }, [onFeedStale, startCooldown]);

  // Re-attach to a refresh that is already running when the feed opens (for
  // example after a reload or returning later): keep the busy state accurate
  // and automatically reload the stream as soon as it completes.
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    (async () => {
      try {
        const status = await getFeedRefreshStatus(controller.signal);
        if (!active || controller.signal.aborted) return;
        if (status.retryAfterSeconds > 0) startCooldown(status.retryAfterSeconds);
        if (!status.running && status.state !== "queued" && status.state !== "running") return;
        if (refreshInFlightRef.current) return;
        refreshRunAbort.current = controller;
        refreshInFlightRef.current = true;
        setRefreshing(true);
        const finalStatus = await waitForFeedRefreshSettlement(controller);
        if (!active || controller.signal.aborted) return;
        applyRefreshOutcome(finalStatus);
      } catch (statusError) {
        if (statusError instanceof DOMException && statusError.name === "AbortError") return;
        // Best-effort: the manual refresh action still surfaces any error.
      } finally {
        if (active && refreshRunAbort.current === controller) {
          refreshRunAbort.current = null;
          refreshInFlightRef.current = false;
          setRefreshing(false);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
      if (refreshRunAbort.current === controller) {
        refreshRunAbort.current = null;
        refreshInFlightRef.current = false;
      }
    };
  }, [applyRefreshOutcome, startCooldown]);

  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current || refreshing || cooldownSeconds > 0) return;
    const controller = new AbortController();
    refreshRunAbort.current?.abort();
    refreshRunAbort.current = controller;
    refreshInFlightRef.current = true;
    setRefreshing(true);
    try {
      const outcome = await refreshFeed();
      if (outcome.retryAfterSeconds > 0) startCooldown(outcome.retryAfterSeconds);
      if (outcome.status === "cooldown") {
        const minutes = Math.max(1, Math.ceil(outcome.retryAfterSeconds / 60));
        toast.info("The feed was refreshed recently.", {
          description: `You can ask again in about ${minutes} min. Showing the latest stored companies.`
        });
        onFeedStale();
        return;
      }
      if (outcome.status === "running") {
        toast.info("A refresh is already running.", {
          description: "We'll reload the feed as soon as it finishes."
        });
      } else {
        toast.info("Refreshing public company sources…", {
          description: "Hiring, funding and remote signals are checked and stored. This can take a minute."
        });
      }

      const finalStatus = await waitForFeedRefreshSettlement(controller);
      if (controller.signal.aborted) return;
      applyRefreshOutcome(finalStatus);
    } catch (refreshError) {
      if (refreshError instanceof DOMException && refreshError.name === "AbortError") return;
      toast.error(refreshError instanceof Error ? refreshError.message : "Could not start a feed refresh.");
    } finally {
      if (refreshRunAbort.current === controller) refreshRunAbort.current = null;
      refreshInFlightRef.current = false;
      setRefreshing(false);
    }
  }, [applyRefreshOutcome, cooldownSeconds, onFeedStale, refreshing, startCooldown]);

  return {
    savedIds,
    verifiedIds,
    savingId,
    verifyingId,
    refreshing,
    cooldownSeconds,
    saveCompany,
    verifyCompany,
    refresh
  };
}
