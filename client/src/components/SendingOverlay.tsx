import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Send, type LucideIcon } from "lucide-react";
import { LogoMark } from "./Logo.js";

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
  stepIntervalMs = 1100,
  footnote = "Keep this tab open — this usually takes a few seconds."
}: {
  open: boolean;
  title?: string;
  subtitle?: string;
  steps?: string[];
  eyebrow?: string;
  icon?: LucideIcon;
  stepIntervalMs?: number;
  footnote?: string;
}) {
  const [stage, setStage] = useState(0);
  const stepCount = Math.max(steps.length, 1);
  const activeStep = Math.min(stage, stepCount - 1);

  useEffect(() => {
    if (!open) {
      setStage(0);
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setInterval(() => {
      setStage((current) => Math.min(current + 1, stepCount - 1));
    }, stepIntervalMs);
    return () => {
      window.clearInterval(timer);
      document.body.style.overflow = previous;
    };
  }, [open, stepCount, stepIntervalMs]);

  if (!open) return null;

  const progress = Math.round(((activeStep + 1) / stepCount) * 100);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid place-items-center overflow-y-auto px-3 py-4 sm:px-4 sm:py-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={title}
    >
      <div
        className="sending-backdrop absolute inset-0 bg-[#101a0d]/72 backdrop-blur-[8px]"
        aria-hidden="true"
      />

      <div className="sending-panel relative my-auto w-full max-w-[500px] overflow-hidden rounded-[28px] border border-[#dfd7c8] bg-[#fffdfa] shadow-[0_44px_130px_-36px_rgba(5,10,4,0.9)] sm:rounded-[32px]">
        {/* Pine hero */}
        <div className="relative overflow-hidden bg-[#1f331c] px-5 pb-6 pt-5 sm:px-8 sm:pb-8 sm:pt-7">
          <div className="pointer-events-none absolute -right-20 -top-24 size-64 rounded-full border border-[#8fae78]/15" aria-hidden="true" />
          <div className="pointer-events-none absolute -right-10 -top-14 size-44 rounded-full border border-[#f6dfa0]/10" aria-hidden="true" />
          <div className="pointer-events-none absolute -bottom-28 -left-20 size-60 rounded-full border border-white/[0.06]" aria-hidden="true" />
          <div className="pointer-events-none absolute right-[18%] top-5 size-1.5 rounded-full bg-[#ef8556]/80" aria-hidden="true" />
          <div className="pointer-events-none absolute left-[42%] top-8 size-1 rounded-full bg-[#f6dfa0]/50" aria-hidden="true" />

          <div className="relative flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-white/[0.06] ring-1 ring-white/10">
                <LogoMark size={22} />
              </span>
              <span className="truncate font-mono text-[10px] font-semibold tracking-[0.2em] text-[#c3d8b0]">
                {eyebrow}
              </span>
            </div>
            <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1 font-mono text-[10px] font-semibold text-[#dce8cc]">
              {progress}%
            </span>
          </div>

          <div className="relative mt-6 flex items-center gap-4 sm:gap-5">
            <div className="relative grid size-[68px] shrink-0 place-items-center sm:size-[78px]" aria-hidden="true">
              <span className="sending-halo absolute inset-1 rounded-[24px] bg-[#8fae78]/20" />
              <span className="sending-orbit absolute inset-0 rounded-[26px] border border-dashed border-[#c3d8b0]/35" />
              <span className="relative grid size-[56px] place-items-center rounded-[19px] border border-[#c3d8b0]/25 bg-[#fffdfa] text-[#1f331c] shadow-[0_16px_34px_-14px_rgba(0,0,0,0.65)] sm:size-[62px]">
                <Icon size={25} strokeWidth={1.9} />
                <span className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border-2 border-[#1f331c] bg-[#ef8556]">
                  <span className="size-1.5 animate-pulse rounded-full bg-[#fffdfa]" />
                </span>
              </span>
            </div>

            <div className="min-w-0 flex-1">
              <h2 className="text-balance text-[23px] font-semibold leading-[1.12] tracking-[-0.035em] text-[#fffdfa] sm:text-[29px]">
                {title}
              </h2>
              {subtitle && (
                <p className="mt-2 text-[12px] leading-5 text-[#d7e2cb]/75 sm:text-[13px] sm:leading-6">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Steps + progress */}
        <div className="px-4 pb-5 pt-4 sm:px-7 sm:pb-7 sm:pt-5">
          <div className="flex items-center justify-between gap-3 px-1">
            <span className="font-mono text-[9px] font-semibold tracking-[0.16em] text-[#8a8374]">
              WHAT&apos;S HAPPENING
            </span>
            <span className="font-mono text-[9px] font-semibold tracking-[0.1em] text-[#7a8a67]">
              STEP {activeStep + 1} OF {stepCount}
            </span>
          </div>

          <ol className="mt-2.5 grid gap-1.5">
            {steps.map((step, index) => {
              const done = index < activeStep;
              const current = index === activeStep;
              return (
                <li
                  key={step}
                  className={`flex items-center gap-3 rounded-2xl border px-3 py-2.5 text-[12px] transition-all duration-500 sm:text-[13px] ${
                    current
                      ? "border-[#cfe0bf] bg-[#f3f8ee] text-[#1f2a19] shadow-[0_14px_30px_-26px_rgba(63,91,54,0.8)]"
                      : "border-transparent bg-transparent"
                  }`}
                >
                  <span
                    className={`relative grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-semibold transition-all duration-300 ${
                      done
                        ? "bg-[#8fae78] text-white"
                        : current
                          ? "bg-[#1f331c] text-white shadow-[0_0_0_4px_rgba(164,183,133,0.18)]"
                          : "border border-[#e4ddd0] bg-[#fbf9f4] text-[#aaa392]"
                    }`}
                  >
                    {done ? (
                      <Check size={13} strokeWidth={3} />
                    ) : current ? (
                      <span className="size-2 animate-pulse rounded-full bg-[#f6dfa0]" />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span
                    className={`min-w-0 flex-1 font-medium ${
                      current ? "text-[#1f2a19]" : done ? "text-[#5f6e54]" : "text-[#a39c8d]"
                    }`}
                  >
                    {step}
                  </span>
                  {current && (
                    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[8px] font-semibold tracking-[0.08em] text-[#557648] sm:text-[9px]">
                      <span className="size-1.5 animate-pulse rounded-full bg-[#ef8556]" />
                      WORKING
                    </span>
                  )}
                  {done && (
                    <span className="shrink-0 text-[10px] font-medium text-[#7f9c69]">Done</span>
                  )}
                </li>
              );
            })}
          </ol>

          <div className="mt-4 rounded-2xl border border-[#e9e2d6] bg-[#faf7f0] px-3.5 py-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] leading-5 text-[#827b6c]">{footnote}</p>
              <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] font-semibold text-[#3f5b36]">
                <span className="size-1.5 animate-pulse rounded-full bg-[#ef8556]" />
                {progress}%
              </span>
            </div>
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#e9e2d6]">
              <span
                className="sending-progress block h-full rounded-full bg-[#3f5b36]"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
