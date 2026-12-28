import { type ElementType, type ReactNode, useMemo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { Check, FileText, PenLine, Sparkles } from "lucide-react";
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

const WRITING_STEP_INTERVAL_MS = 2400;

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
  activeStep,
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
  const stepItems = steps ?? [];
  const [autoStep, setAutoStep] = useState(0);

  useEffect(() => {
    if (activeStep !== undefined || stepItems.length <= 1) return;
    const timer = window.setInterval(() => {
      setAutoStep((current) => Math.min(current + 1, stepItems.length - 1));
    }, WRITING_STEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [activeStep, stepItems.length]);

  const currentStep = stepItems.length > 0
    ? Math.min(activeStep ?? autoStep, stepItems.length - 1)
    : 0;
  const progress = stepItems.length > 0
    ? ((currentStep + 1) / stepItems.length) * 100
    : 40;

  return (
    <div className={`stream-writing ${className}`} role="status" aria-live="polite">
      <div className="flex items-start gap-3">
        <span
          className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-[#e1e6e3] bg-white text-[#33413b] shadow-[0_1px_2px_rgba(15,23,20,0.05)]"
          aria-hidden="true"
        >
          <PenLine size={15} strokeWidth={1.9} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold leading-5 tracking-[-0.01em] text-[#1f2328]">{title}</p>
              {subtitle && (
                <p className="mt-0.5 text-[11.5px] leading-[18px] text-[#626b66]">{subtitle}</p>
              )}
            </div>
            {stepItems.length > 0 && (
              <span className="shrink-0 pt-0.5 text-[11px] font-medium tabular-nums text-[#7a8580]">
                Step {currentStep + 1} of {stepItems.length}
              </span>
            )}
          </div>
          <div className="mt-2.5 flex items-start gap-2 rounded-[10px] border border-[#e7eaed] bg-[#f8faf9] px-3 py-2">
            <Sparkles size={13} className="mt-[3px] shrink-0 text-[#1e855b]" aria-hidden="true" />
            <StreamingStatus
              lines={lines}
              className="min-w-0 flex-1 text-[12px] font-medium leading-5 text-[#2f3532]"
              lineClassName="[overflow-wrap:anywhere]"
            />
          </div>
          <div className="mt-3 h-1 overflow-hidden rounded-full bg-[#e4e8e6]" aria-hidden="true">
            <span
              className="block h-full rounded-full bg-[#1e855b] transition-[width] duration-500 ease-out"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      </div>
      <div className="mt-3.5 grid gap-2" aria-hidden="true">
        {Array.from({ length: scribbleLines }).map((_, index) => (
          <span
            key={index}
            className="stream-scribble"
            style={{ width: `${[100, 94, 98, 86, 92, 70, 82, 60][index % 8]}%` }}
          />
        ))}
      </div>
      {stepItems.length > 0 && <WritingSteps steps={stepItems} currentStep={currentStep} />}
    </div>
  );
}

export function WritingSteps({ steps, currentStep }: { steps: string[]; currentStep: number }) {
  return (
    <ol className="mt-3.5 grid grid-cols-1 gap-y-2 text-[11.5px] leading-4 sm:grid-cols-2 sm:gap-x-3 sm:gap-y-2.5">
      {steps.map((label, index) => {
        const done = index < currentStep;
        const current = index === currentStep;
        return (
          <li key={label} className="flex min-w-0 items-start gap-2">
            <span
              className={`mt-px grid size-4 shrink-0 place-items-center rounded-full ${
                done ? "bg-[#e6f2ec] text-[#1e855b]" : current ? "text-[#1e855b]" : "text-[#b3bbb6]"
              }`}
              aria-hidden="true"
            >
              {done ? (
                <Check size={11} strokeWidth={2.8} />
              ) : current ? (
                <span className="compose-draft-ring size-3.5 rounded-full border-[1.5px] border-current border-t-transparent" />
              ) : (
                <span className="size-3 rounded-full border border-current" />
              )}
            </span>
            <span
              className={`min-w-0 ${
                done
                  ? "text-[#55605a]"
                  : current
                    ? "font-medium text-[#1f2328]"
                    : "text-[#8a938e]"
              }`}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}


export type WritingDraftCompose = {
  recipient?: {
    name?: string | null;
    email?: string | null;
  };
  company?: string | null;
  roleLabel?: string | null;
  resumeName?: string | null;
};

/**
 * Full-screen "AI is writing your draft" state designed like a calm,
 * Gmail-style compose window: recipient and subject rows, a neutral body
 * placeholder, and a restrained progress strip below. One accent colour only;
 * no decorative gradients or confetti.
 */
export function WritingOverlay({
  open,
  eyebrow = "AI DRAFT",
  title,
  subtitle,
  lines,
  steps,
  activeStep,
  footnote = "Nothing sends automatically — you'll review and edit the draft before sending.",
  compose
}: {
  open: boolean;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  lines: string[];
  steps?: string[];
  activeStep?: number;
  footnote?: string;
  /** Optional compose-window details (recipient, company, role, resume). */
  compose?: WritingDraftCompose;
}) {
  const stepsKey = (steps ?? []).join("\u0001");
  const stepItems = useMemo(() => (stepsKey ? stepsKey.split("\u0001") : []), [stepsKey]);
  const [autoStep, setAutoStep] = useState(0);

  useEffect(() => {
    if (!open) {
      setAutoStep(0);
      return;
    }
    if (activeStep !== undefined || stepItems.length <= 1) return;
    const timer = window.setInterval(() => {
      setAutoStep((current) => Math.min(current + 1, stepItems.length - 1));
    }, WRITING_STEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [activeStep, open, stepItems.length, stepsKey]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  const currentStep = stepItems.length > 0
    ? Math.min(activeStep ?? autoStep, stepItems.length - 1)
    : 0;
  const progress = stepItems.length > 0
    ? ((currentStep + 1) / stepItems.length) * 100
    : 40;

  const recipientName = compose?.recipient?.name?.trim() ?? "";
  const recipientEmail = compose?.recipient?.email?.trim() ?? "";
  const recipientPrimary = recipientName || recipientEmail || "Recipient";
  const contextLine = [compose?.company?.trim(), compose?.roleLabel?.trim()].filter(Boolean).join(" · ");
  const supportingLine = contextLine || subtitle || "";
  const resumeName = compose?.resumeName?.trim() ?? "";

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid place-items-center overflow-y-auto bg-[#0d1712]/55 px-4 py-5 backdrop-blur-[6px] sm:py-8"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      aria-busy="true"
    >
      <div className="relative my-auto w-full max-w-[600px] overflow-hidden rounded-[20px] border border-[#e1e6e4] bg-white text-[#202124] shadow-[0_32px_80px_-24px_rgba(9,20,16,0.55),0_12px_28px_-16px_rgba(9,20,16,0.35)]">
        {/* Compose header */}
        <div className="flex items-center justify-between gap-4 border-b border-[#e7eaed] bg-[#f8faf9] px-5 py-3.5 sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-[#e1e6e3] bg-white text-[#33413b] shadow-[0_1px_2px_rgba(15,23,20,0.05)]"
              aria-hidden="true"
            >
              <PenLine size={16} strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              {eyebrow && (
                <p className="text-[9.5px] font-semibold uppercase tracking-[0.16em] text-[#7a8580]">
                  {eyebrow}
                </p>
              )}
              <h2 className="mt-0.5 text-[16px] font-semibold leading-6 tracking-[-0.015em] text-[#1f2328] [overflow-wrap:anywhere] sm:text-[17px]">
                {title}
              </h2>
              {supportingLine && (
                <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-[18px] text-[#626b66]">
                  {supportingLine}
                </p>
              )}
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#e1e6e3] bg-white px-2.5 py-1 text-[11px] font-medium text-[#4b5751] shadow-[0_1px_2px_rgba(15,23,20,0.04)]">
            <span className="compose-draft-dot size-1.5 rounded-full bg-[#1e855b]" aria-hidden="true" />
            Drafting
          </span>
        </div>

        {/* Gmail-style recipient + subject rows */}
        <div className="flex items-start gap-3 border-b border-[#edf0f2] px-5 py-2.5 sm:px-6">
          <span className="w-12 shrink-0 pt-px text-[12px] font-medium leading-5 text-[#7a8580]">To</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] leading-5">
            <span className="truncate font-medium text-[#202124]">{recipientPrimary}</span>
            {recipientName && recipientEmail && (
              <span className="truncate text-[12px] text-[#707973]">&lt;{recipientEmail}&gt;</span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3 border-b border-[#edf0f2] px-5 py-2.5 sm:px-6">
          <span className="w-12 shrink-0 text-[12px] font-medium leading-5 text-[#7a8580]">Subject</span>
          <span className="compose-draft-skeleton h-2.5 w-[46%] max-w-[230px]" aria-hidden="true" />
          <span className="sr-only">Subject will be generated</span>
        </div>

        {/* Message body placeholder */}
        <div className="px-5 py-5 sm:px-6 sm:py-6" aria-hidden="true">
          <div className="flex flex-col gap-2.5">
            <span className="compose-draft-skeleton h-2.5 w-[34%]" />
            <div className="mt-1.5 flex flex-col gap-2.5">
              <span className="compose-draft-skeleton h-2.5 w-[96%]" />
              <span className="compose-draft-skeleton h-2.5 w-[88%]" />
              <span className="compose-draft-skeleton h-2.5 w-[62%]" />
            </div>
            <div className="mt-1.5 flex flex-col gap-2.5">
              <span className="compose-draft-skeleton h-2.5 w-[93%]" />
              <span className="compose-draft-skeleton h-2.5 w-[82%]" />
              <span className="compose-draft-skeleton h-2.5 w-[44%]" />
            </div>
            <div className="mt-1.5 flex flex-col gap-2.5">
              <span className="compose-draft-skeleton h-2.5 w-[28%]" />
            </div>
          </div>
        </div>

        {/* Current activity + steps */}
        <div className="border-t border-[#e7eaed] bg-[#f9faf9] px-5 py-4 sm:px-6 sm:py-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <Sparkles size={14} className="mt-[3px] shrink-0 text-[#1e855b]" aria-hidden="true" />
              <StreamingStatus
                lines={lines}
                className="min-w-0 flex-1 text-[12.5px] font-medium leading-5 text-[#2f3532]"
                lineClassName="[overflow-wrap:anywhere]"
              />
            </div>
            {stepItems.length > 0 && (
              <span className="shrink-0 pt-0.5 text-[11px] font-medium tabular-nums text-[#7a8580]">
                Step {currentStep + 1} of {stepItems.length}
              </span>
            )}
          </div>

          <div className="mt-3 h-1 overflow-hidden rounded-full bg-[#e4e8e6]" aria-hidden="true">
            <span
              className="block h-full rounded-full bg-[#1e855b] transition-[width] duration-500 ease-out"
              style={{ width: `${progress}%` }}
            />
          </div>

          {stepItems.length > 0 && <WritingSteps steps={stepItems} currentStep={currentStep} />}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-[#e9eceb] pt-3">
            <p className="text-[11px] leading-[18px] text-[#68716c]">{footnote}</p>
            {resumeName && (
              <p className="flex min-w-0 items-center gap-1.5 text-[11px] leading-[18px] text-[#7a8580]">
                <FileText size={11} className="shrink-0" aria-hidden="true" />
                <span className="max-w-[220px] truncate">{resumeName}</span>
              </p>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
