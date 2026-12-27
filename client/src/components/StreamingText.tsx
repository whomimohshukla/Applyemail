import { type ElementType, type ReactNode, useMemo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { useWordStream, type UseWordStreamOptions } from "../hooks/useWordStream.js";

type StreamingTextProps = {
  text: string;
  /** Show the word-by-word reveal. When false, renders the full text. */
  active?: boolean;
  /** Element to render (span, p, div...). Defaults to span. */
  as?: ElementType;
  className?: string;
  /** Show the blinking typing caret while words are still arriving. */
  caret?: boolean;
  /** Blink caret on/off; pass false while a status line is already finished. */
  msPerWord?: number;
  maxDurationMs?: number;
  startDelayMs?: number;
  resetKey?: UseWordStreamOptions["resetKey"];
  onComplete?: () => void;
  children?: ReactNode;
};

/** Text that writes itself in word-by-word, with a typing caret while active. */
export function StreamingText({
  text,
  active = true,
  as: Component = "span",
  className,
  caret = true,
  msPerWord,
  maxDurationMs,
  startDelayMs,
  resetKey,
  onComplete,
  children
}: StreamingTextProps) {
  const { displayed, done } = useWordStream(text, {
    enabled: active,
    msPerWord,
    maxDurationMs,
    startDelayMs,
    resetKey,
    onComplete
  });
  return (
    <Component className={className} data-streaming={active && !done ? "true" : undefined}>
      {displayed}
      {active && !done && caret && <span className="stream-caret" aria-hidden="true" />}
      {done ? children : null}
    </Component>
  );
}

/**
 * Loading/writing state that types status lines one word at a time instead
 * of showing a spinner. Cycles through the supplied lines while the request
 * is in flight.
 */
export function StreamingStatus({
  lines,
  intervalMs = 2000,
  className = "",
  lineClassName = "",
  prefix,
  caret = true
}: {
  lines: string[];
  intervalMs?: number;
  className?: string;
  lineClassName?: string;
  prefix?: ReactNode;
  caret?: boolean;
}) {
  const linesKey = lines.join("\u0001");
  const items = useMemo(() => linesKey ? linesKey.split("\u0001") : [""], [linesKey]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
    if (items.length <= 1) return;
    const timer = window.setInterval(() => {
      setIndex((current) => (current + 1) % items.length);
    }, Math.max(intervalMs, 900));
    return () => window.clearInterval(timer);
  }, [linesKey, items.length, intervalMs]);

  const line = items[Math.min(index, items.length - 1)] ?? "";
  return (
    <span className={className} aria-live="polite" aria-atomic="true">
      {prefix}
      <StreamingText
        key={`${index}:${line}`}
        text={line}
        active
        caret={caret}
        className={lineClassName}
        maxDurationMs={Math.min(1800, Math.max(700, intervalMs - 250))}
        msPerWord={22}
      />
    </span>
  );
}

/**
 * A paper-like "the email is being written" surface: typed status line plus
 * progressively drawn writing lines. Replaces spinners/skeletons while an
 * AI draft or polish is being produced.
 */
export function WritingSheet({
  title,
  subtitle,
  lines,
  steps,
  activeStep = 0,
  className = "",
  scribbleLines = 6
}: {
  title: string;
  subtitle?: string;
  lines: string[];
  steps?: string[];
  activeStep?: number;
  className?: string;
  scribbleLines?: number;
}) {
  return (
    <div className={`stream-writing ${className}`} role="status" aria-live="polite">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#26a16e] text-white shadow-sm" aria-hidden="true">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
            <path d="M4 20h4l10.5-10.5a2.12 2.12 0 0 0-3-3L5 17v3Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            <path d="M13.5 6.5l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-neutral-900">{title}</p>
          {subtitle && <p className="mt-0.5 text-xs leading-5 text-neutral-500">{subtitle}</p>}
          <div className="mt-2.5 rounded-xl border border-[#d9ebe0] bg-white/80 px-3 py-2">
            <StreamingStatus
              lines={lines}
              className="flex items-baseline gap-1 text-[12px] font-medium leading-5 text-[#1d7552]"
              prefix={<span className="text-[10px] uppercase tracking-[0.12em] text-[#6b8f7e]">Writing</span>}
            />
          </div>
        </div>
      </div>
      <div className="mt-3.5 grid gap-1.5" aria-hidden="true">
        {Array.from({ length: scribbleLines }).map((_, index) => (
          <span
            key={index}
            className="stream-scribble"
            style={{
              width: `${[100, 94, 98, 86, 92, 70, 82, 60][index % 8]}%`,
              animationDelay: `${index * 140}ms`
            }}
          />
        ))}
      </div>
      {steps && steps.length > 0 && (
        <ol className="mt-3.5 grid gap-2 sm:grid-cols-2">
          {steps.map((label, index) => {
            const done = index < activeStep;
            const current = index === activeStep;
            return (
              <li
                key={label}
                className={`flex min-w-0 items-start gap-2.5 text-[11px] font-medium leading-5 transition-colors sm:text-xs ${
                  done ? "text-[#1d7552]" : current ? "text-neutral-900" : "text-neutral-400"
                }`}
              >
                <span
                  className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ${
                    done
                      ? "bg-[#26a16e] text-white"
                      : current
                        ? "border-2 border-[#26a665] text-[#1d7552]"
                        : "border border-neutral-300 bg-white"
                  }`}
                  aria-hidden="true"
                >
                  {done ? (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none">
                      <path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : current ? (
                    <span className="size-1.5 rounded-full bg-current" />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1">{label}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}


/**
 * Full-screen writing overlay for generation flows (Quick Send drafting,
 * polish, etc.) that replaces spinner overlays with a typed status card.
 */
export function WritingOverlay({
  open,
  eyebrow = "WRITING",
  title,
  subtitle,
  lines,
  steps,
  activeStep = 0,
  footnote = "Keep this tab open — this usually takes a few seconds.",
  scribbleLines = 6
}: {
  open: boolean;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  lines: string[];
  steps?: string[];
  activeStep?: number;
  footnote?: string;
  scribbleLines?: number;
}) {
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid place-items-center overflow-y-auto px-4 py-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={title}
    >
      <div className="absolute inset-0 bg-[#041814]/82 backdrop-blur-[10px]" aria-hidden="true" />
      <div className="relative my-auto w-full max-w-[520px] rounded-[26px] border border-white/10 bg-[#fbfdfb] p-4 text-neutral-900 shadow-[0_50px_130px_-40px_rgba(0,0,0,0.95)] sm:p-5">
        <div className="mb-3 flex items-center gap-2 px-1">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#cfe8da] bg-[#f0f8f3] px-3 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.22em] text-[#218a5f]">
            <span className="size-1.5 animate-pulse rounded-full bg-[#26a16e]" />
            {eyebrow}
          </span>
        </div>
        <WritingSheet
          title={title}
          subtitle={subtitle}
          lines={lines}
          steps={steps}
          activeStep={activeStep}
          scribbleLines={scribbleLines}
        />
        <p className="mt-3 px-1 text-center text-[10.5px] leading-4 text-neutral-500">{footnote}</p>
      </div>
    </div>,
    document.body
  );
}
