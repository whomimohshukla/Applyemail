import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Send, type LucideIcon } from "lucide-react";
import { Glyph } from "./Glyph.js";

const DEFAULT_STEPS = [
  "Preparing your message",
  "Attaching your resume",
  "Sending from your Gmail",
  "Scheduling the follow-up"
];

/**
 * A calm but clearly visible sending state. The global loader bar is easy to
 * miss during a Gmail call, so this owns the screen until the request settles.
 */
export function SendingOverlay({
  open,
  title = "Sending your email",
  subtitle,
  steps = DEFAULT_STEPS,
  eyebrow = "SENDING",
  icon = Send,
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

  return createPortal(
    <div
      className="fixed inset-0 z-[85] grid place-items-center overflow-hidden px-4"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={title}
    >
      <div className="absolute inset-0 bg-[#1f331c]/82 backdrop-blur-md" aria-hidden="true" />
      <div className="pointer-events-none absolute -left-24 -top-24 size-80 rounded-full bg-[#8fae78]/25 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute -bottom-28 -right-16 size-96 rounded-full bg-[#ef8556]/20 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute left-1/2 top-1/2 size-72 -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-[#f6dfa0]/20" aria-hidden="true" />

      <div className="sending-panel relative w-full max-w-md overflow-hidden rounded-[28px] border border-white/10 bg-[#201d17] p-7 text-white shadow-[0_50px_140px_-40px_rgba(0,0,0,.85)] sm:p-8">
        <div className="absolute inset-x-0 top-0 h-1 bg-[#ef8556]" aria-hidden="true" />
        <p className="font-mono text-[10px] font-semibold tracking-[.22em] text-[#c8d6b1]">{eyebrow}</p>
        <h2 className="mt-2 font-display text-2xl font-semibold tracking-[-.04em]">{title}</h2>
        {subtitle && <p className="mt-1.5 text-sm leading-6 text-white/55">{subtitle}</p>}

        <div className="relative mx-auto mt-7 grid size-28 place-items-center" aria-hidden="true">
          <span className="absolute inset-0 rounded-full border-2 border-[#8fae78]/20" />
          <span className="absolute inset-2 animate-spin rounded-full border-2 border-transparent border-t-[#8fae78] border-r-[#ef8556]" />
          <span className="absolute inset-5 rounded-full border border-dashed border-[#f6dfa0]/35" />
          <span className="grid size-12 place-items-center rounded-full bg-white/10 text-[#ef8556] ring-1 ring-white/15">
            <Glyph icon={icon} size={20} />
          </span>
        </div>

        <ol className="mt-7 grid gap-2.5">
          {steps.map((step, index) => {
            const done = index < stage;
            const current = index === stage;
            return (
              <li
                key={step}
                className={`flex items-center gap-3 rounded-xl px-3 py-2 text-[13px] transition-colors ${
                  current ? "bg-white/[0.08] text-white" : done ? "text-white/70" : "text-white/35"
                }`}
              >
                <span
                  className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] ${
                    done
                      ? "bg-[#8fae78] text-[#16140f]"
                      : current
                        ? "bg-[#ef8556] text-[#16140f]"
                        : "border border-white/15 bg-white/[0.04]"
                  }`}
                >
                  {done ? <Glyph icon={Check} size={12} strokeWidth={3} /> : current ? <span className="size-2 animate-pulse rounded-full bg-[#16140f]" /> : index + 1}
                </span>
                <span className="min-w-0 flex-1">{step}</span>
                {current && <span className="text-[10px] font-semibold tracking-wide text-[#f6dfa0]">IN PROGRESS</span>}
              </li>
            );
          })}
        </ol>

        <p className="mt-6 text-center text-[11px] text-white/40">
          Keep this tab open — this usually takes just a few seconds.
        </p>
      </div>
    </div>,
    document.body
  );
}
