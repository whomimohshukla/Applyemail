import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Send, type LucideIcon } from "lucide-react";

const DEFAULT_STEPS = [
  "Preparing your message",
  "Attaching your resume",
  "Sending from your Gmail",
  "Scheduling the follow-up"
];

/**
 * Calm, clear sending state. Owns the screen until the request settles so
 * the user never wonders whether the Gmail call is still running.
 */
export function SendingOverlay({
  open,
  title = "Sending your email",
  subtitle,
  steps = DEFAULT_STEPS,
  eyebrow = "SENDING",
  icon: Icon = Send,
  stepIntervalMs = 1100
}: {
  open: boolean;
  title?: string;
  subtitle?: string;
  steps?: string[];
  eyebrow?: string;
  icon?: LucideIcon;
  stepIntervalMs?: number;
}) {
  const [stage, setStage] = useState(0);

  useEffect(() => {
    if (!open) {
      setStage(0);
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setInterval(() => {
      setStage((current) => Math.min(current + 1, steps.length - 1));
    }, stepIntervalMs);
    return () => {
      window.clearInterval(timer);
      document.body.style.overflow = previous;
    };
  }, [open, steps.length, stepIntervalMs]);

  if (!open) return null;

  const progress = Math.round(((Math.min(stage, steps.length - 1) + 1) / Math.max(steps.length, 1)) * 100);

  return createPortal(
    <div
      className="fixed inset-0 z-[85] grid place-items-center px-4 py-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={title}
    >
      <div className="sending-backdrop absolute inset-0 bg-[#1a1813]/45 backdrop-blur-[6px]" aria-hidden="true" />

      <div className="sending-panel relative w-full max-w-[440px] overflow-hidden rounded-[24px] border border-[#e7e1d6] bg-[#fffdfa] p-6 shadow-[0_32px_90px_-36px_rgba(23,21,15,0.55)] sm:p-7">
        <div className="absolute inset-x-0 top-0 h-[3px] bg-[#a4b885]" aria-hidden="true">
          <span
            className="block h-full bg-[#3f5b36] transition-[width] duration-500 ease-out"
            style={{ width: `${progress}%` }}
          />
        </div>

        <div className="flex items-start gap-4">
          <div className="relative mt-0.5 grid size-12 shrink-0 place-items-center" aria-hidden="true">
            <span className="absolute inset-0 rounded-full border border-[#dce6d1]" />
            <span className="sending-ring absolute inset-0 rounded-full border-2 border-transparent border-t-[#8fae78] border-r-[#dce6d1]" />
            <span className="relative grid size-9 place-items-center rounded-full bg-[#f3f7ee] text-[#3f5b36] ring-1 ring-[#dbe7cc]">
              <Icon size={18} />
            </span>
          </div>

          <div className="min-w-0 flex-1 pt-0.5">
            <p className="font-mono text-[10px] font-semibold tracking-[0.18em] text-[#6b7a5c]">{eyebrow}</p>
            <h2 className="mt-1.5 text-[22px] font-semibold leading-tight tracking-[-0.03em] text-[#1a1813]">
              {title}
            </h2>
            {subtitle && <p className="mt-2 text-[13px] leading-6 text-[#6a655a]">{subtitle}</p>}
          </div>
        </div>

        <ol className="mt-6 grid gap-2">
          {steps.map((step, index) => {
            const done = index < stage;
            const current = index === stage;
            return (
              <li
                key={step}
                className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-[13px] transition-all duration-300 ${
                  current
                    ? "border-[#d7e3c7] bg-[#f6f9f2] text-[#1f2a19]"
                    : done
                      ? "border-transparent bg-transparent text-[#6a655a]"
                      : "border-transparent bg-transparent text-[#a39d90]"
                }`}
              >
                <span
                  className={`grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold transition-all duration-300 ${
                    done
                      ? "bg-[#8fae78] text-white"
                      : current
                        ? "bg-[#3f5b36] text-white shadow-[0_0_0_4px_rgba(164,184,133,0.16)]"
                        : "border border-[#e3ddd1] bg-[#fbfaf7] text-[#9a9487]"
                  }`}
                >
                  {done ? (
                    <Check size={12} strokeWidth={2.8} />
                  ) : current ? (
                    <span className="size-1.5 animate-pulse rounded-full bg-[#f6dfa0]" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span className="min-w-0 flex-1">{step}</span>
                {current && (
                  <span className="shrink-0 font-mono text-[9px] font-semibold tracking-[0.08em] text-[#6b7a5c]">
                    IN PROGRESS
                  </span>
                )}
                {done && <span className="shrink-0 text-[11px] text-[#8fae78]">Done</span>}
              </li>
            );
          })}
        </ol>

        <div className="mt-5 flex items-center justify-between gap-3 border-t border-[#ece7dc] pt-4">
          <p className="text-[11px] leading-5 text-[#8a8476]">Keep this tab open. This usually takes a few seconds.</p>
          <span className="shrink-0 font-mono text-[10px] font-semibold text-[#7a8a67]">{progress}%</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
