import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** True when the user asked the OS/browser to reduce motion. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(query.matches);
    onChange();
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

/** Split text into words while keeping each word's trailing whitespace/newlines. */
export function tokenizeStreamWords(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

export type UseWordStreamOptions = {
  /** When false the whole text is shown immediately (e.g. after streaming ends). */
  enabled?: boolean;
  /** Fixed ms per word. When omitted an adaptive speed keeps long text under maxDurationMs. */
  msPerWord?: number;
  minMsPerWord?: number;
  maxMsPerWord?: number;
  maxDurationMs?: number;
  startDelayMs?: number;
  /** Change this to replay the animation even when the text is identical. */
  resetKey?: string | number | boolean | null;
  onComplete?: () => void;
};

/**
 * Reveals text one word at a time. Used for assistant answers, generated
 * and polished emails, and status copy so waiting looks like writing instead
 * of a spinner/skeleton. Respects prefers-reduced-motion.
 */
export function useWordStream(text: string, options: UseWordStreamOptions = {}) {
  const {
    enabled = true,
    msPerWord,
    minMsPerWord = 14,
    maxMsPerWord = 55,
    maxDurationMs = 3200,
    startDelayMs = 0,
    resetKey = null,
    onComplete
  } = options;
  const reduced = usePrefersReducedMotion();
  const tokens = useMemo(() => tokenizeStreamWords(text), [text]);
  const active = enabled && !reduced && tokens.length > 0;
  const [visibleCount, setVisibleCount] = useState(active ? 0 : tokens.length);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (!enabled || reduced) {
      setVisibleCount(tokens.length);
      return;
    }
    setVisibleCount(0);
    if (tokens.length === 0) return;
    const interval = msPerWord ?? Math.max(
      minMsPerWord,
      Math.min(maxMsPerWord, Math.round(maxDurationMs / Math.max(tokens.length, 1)))
    );
    let count = 0;
    let intervalId: number | undefined;
    let delayId: number | undefined;
    const start = () => {
      intervalId = window.setInterval(() => {
        count = Math.min(tokens.length, count + 1);
        setVisibleCount(count);
        if (count >= tokens.length) {
          if (intervalId !== undefined) window.clearInterval(intervalId);
          intervalId = undefined;
          onCompleteRef.current?.();
        }
      }, interval);
    };
    if (startDelayMs > 0) delayId = window.setTimeout(start, startDelayMs);
    else start();
    return () => {
      if (delayId !== undefined) window.clearTimeout(delayId);
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
    // resetKey intentionally re-runs the reveal when the same draft is rewritten.
  }, [text, tokens, enabled, reduced, msPerWord, minMsPerWord, maxMsPerWord, maxDurationMs, startDelayMs, resetKey]);

  const displayed = active ? tokens.slice(0, visibleCount).join("") : text;
  const done = !active || visibleCount >= tokens.length;
  const skip = useCallback(() => {
    setVisibleCount(tokens.length);
    onCompleteRef.current?.();
  }, [tokens.length]);

  return {
    displayed,
    done,
    active,
    skip,
    progress: tokens.length > 0 ? Math.min(1, visibleCount / tokens.length) : 1
  };
}
