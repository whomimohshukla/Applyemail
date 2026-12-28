import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, Send, Sparkles, type LucideIcon } from "lucide-react";
import { StreamingText, WritingSteps } from "./StreamingText.js";

const DEFAULT_STEPS = [
  "Preparing your message",
  "Attaching your resume",
  "Sending from your Gmail",
  "Scheduling the follow-up"
];

export type SendingOverlayDetail = {
  label: string;
  value: string;
};

/**
 * Calm, Gmail-inspired progress window for sending an email or running a
 * short background task. Uses the same neutral compose-window language as the
 * AI drafting state: optional recipient/subject rows, a single progress strip
 * and a compact checklist.
 */
export function SendingOverlay({
  open,
  title = "Sending your email",
  subtitle,
  steps = DEFAULT_STEPS,
  eyebrow = "SENDING",
  statusLabel = "In progress",
  icon: Icon = Send,
  stepIntervalMs = 1100,
  footnote = "Keep this tab open — this usually takes a few seconds.",
  rows,
  attachmentName
}: {
  open: boolean;
  title?: string;
  subtitle?: string;
  steps?: string[];
  eyebrow?: string;
  /** Short badge next to the header, e.g. "Sending", "Reading". */
  statusLabel?: string;
  icon?: LucideIcon;
  stepIntervalMs?: number;
  footnote?: string;
  /** Optional Gmail-style summary rows (To, Subject, etc.). */
  rows?: SendingOverlayDetail[];
  /** Optional attachment file name shown in the footer. */
  attachmentName?: string | null;
}) {
  const [stage, setStage] = useState(0);
  const stepLabels = steps.length > 0 ? steps : DEFAULT_STEPS;
  const stepCount = stepLabels.length;
  const activeStep = Math.min(stage, stepCount - 1);

  useEffect(() => {
    if (!open) {
      setStage(0);
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Advance the visible step while the request is still in flight.
    setStage(0);
    const timer = window.setInterval(() => {
      setStage((current) => Math.min(current + 1, stepCount - 1));
    }, stepIntervalMs);
    return () => {
      window.clearInterval(timer);
      document.body.style.overflow = previous;
    };
  }, [open, stepCount, stepIntervalMs]);

  if (!open) return null;

  const progress = ((activeStep + 1) / stepCount) * 100;
  const stepLabel = stepLabels[activeStep] ?? stepLabels[0] ?? "";

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid place-items-center overflow-y-auto bg-[#0d1712]/55 px-4 py-5 backdrop-blur-[6px] sm:py-8"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      aria-busy="true"
    >
      <div className="relative my-auto w-full max-w-[600px] overflow-hidden rounded-[20px] border border-[#e1e6e4] bg-white text-[#202124] shadow-[0_32px_80px_-24px_rgba(9,20,16,0.55),0_12px_28px_-16px_rgba(9,20,16,0.35)]">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-[#e7eaed] bg-[#f8faf9] px-5 py-3.5 sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-[#e1e6e3] bg-white text-[#33413b] shadow-[0_1px_2px_rgba(15,23,20,0.05)]"
              aria-hidden="true"
            >
              <Icon size={16} strokeWidth={1.9} />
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
              {subtitle && (
                <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-[18px] text-[#626b66]">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#e1e6e3] bg-white px-2.5 py-1 text-[11px] font-medium text-[#4b5751] shadow-[0_1px_2px_rgba(15,23,20,0.04)]">
            <span className="compose-draft-dot size-1.5 rounded-full bg-[#1e855b]" aria-hidden="true" />
            {statusLabel}
          </span>
        </div>

        {/* Optional Gmail-style summary rows */}
        {rows && rows.length > 0 && (
          <div>
            {rows.map((row) => (
              <div
                key={row.label}
                className="flex items-start gap-3 border-b border-[#edf0f2] px-5 py-2.5 sm:px-6"
              >
                <span className="w-12 shrink-0 pt-px text-[12px] font-medium leading-5 text-[#7a8580]">
                  {row.label}
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-[13px] leading-5 text-[#202124]"
                  title={row.value}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Current activity + steps */}
        <div className="bg-[#f9faf9] px-5 py-4 sm:px-6 sm:py-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <Sparkles size={14} className="mt-[3px] shrink-0 text-[#1e855b]" aria-hidden="true" />
              <StreamingText
                key={activeStep}
                as="p"
                text={stepLabel}
                active
                msPerWord={26}
                maxDurationMs={1000}
                className="min-w-0 flex-1 text-[12.5px] font-medium leading-5 text-[#2f3532] [overflow-wrap:anywhere]"
              />
            </div>
            <span className="shrink-0 pt-0.5 text-[11px] font-medium tabular-nums text-[#7a8580]">
              Step {activeStep + 1} of {stepCount}
            </span>
          </div>

          <div className="mt-3 h-1 overflow-hidden rounded-full bg-[#e4e8e6]" aria-hidden="true">
            <span
              className="block h-full rounded-full bg-[#1e855b] transition-[width] duration-500 ease-out"
              style={{ width: `${progress}%` }}
            />
          </div>

          <WritingSteps steps={stepLabels} currentStep={activeStep} />

          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-[#e9eceb] pt-3">
            <p className="text-[11px] leading-[18px] text-[#68716c]">{footnote}</p>
            {attachmentName && (
              <p className="flex min-w-0 items-center gap-1.5 text-[11px] leading-[18px] text-[#7a8580]">
                <FileText size={11} className="shrink-0" aria-hidden="true" />
                <span className="max-w-[220px] truncate">{attachmentName}</span>
              </p>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
