import { ArrowRight } from "lucide-react";
import { DEMO_SLIDES } from "./Chatbot.js";
import { Glyph } from "./Glyph.js";
import { FullscreenModal } from "./FullscreenModal.js";

const icons: Record<string, string> = {
  resume: "M6 3h9l4 4v14H6zM15 3v4h4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4",
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20a6.5 6.5 0 0 1 13 0M17 8.5a3 3 0 1 1 0-6M22 20a5 5 0 0 0-4-4.9",
  send: "M3 11 21 4l-7 17-3-7-8-3Z",
  followup: "M12 7v5l3 2M21 12a9 9 0 1 1-3-6.7M21 4v5h-5"
};

export function FlowShowcase({
  open,
  onClose,
  active = 0,
  eyebrow = "THE APPLYEMAIL FLOW",
  title = "Five steps from resume to follow-up",
  subtitle = "Everything runs in one workspace: research, people, personal email, and automatic follow-ups. Free covers research; Starter and Pro unlock outreach.",
  onContinue,
  continueLabel = "Continue",
  onSecondary,
  secondaryLabel
}: {
  open: boolean;
  onClose: () => void;
  active?: number;
  eyebrow?: string;
  title?: string;
  subtitle?: string;
  onContinue?: () => void;
  continueLabel?: string;
  onSecondary?: () => void;
  secondaryLabel?: string;
}) {
  return (
    <FullscreenModal
      open={open}
      onClose={onClose}
      eyebrow={eyebrow}
      title={title}
      subtitle={subtitle}
      footer={
        <>
          <p className="text-xs text-[#857d6e]">
            Step <span className="font-semibold text-[#1e855b]">{active + 1}</span> of {DEMO_SLIDES.length}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {onSecondary && (
              <button type="button" onClick={onSecondary} className="btn-ghost !min-h-10 !text-[13px]">
                {secondaryLabel}
              </button>
            )}
            <button type="button" onClick={onClose} className="btn-ghost !min-h-10 !text-[13px]">
              Close
            </button>
            {onContinue && (
              <button type="button" onClick={onContinue} className="btn-primary !min-h-10 !text-[13px]">
                {continueLabel}
                <Glyph icon={ArrowRight} size={15} />
              </button>
            )}
          </div>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {DEMO_SLIDES.map((slide, index) => {
          const isActive = index === active;
          const isDone = index < active;
          return (
            <div
              key={slide.eyebrow}
              className={`card-glow animate-in delay-${(index % 5) + 1} relative overflow-hidden p-4 ${
                isActive ? "!border-[#7bdead] !bg-[#f4f8f0]" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`grid size-9 shrink-0 place-items-center rounded-xl text-white ${
                    isActive
                      ? "bg-[#1e855b] shadow-lg shadow-[#cbeddb]"
                      : isDone
                        ? "bg-[#28a46a]"
                        : "bg-[#2b2820]"
                  }`}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d={icons[slide.visual]} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                {isActive ? (
                  <span className="whitespace-nowrap rounded-full bg-[#dbf4e7] px-2 py-0.5 text-[10px] font-semibold text-[#1e855b]">You are here</span>
                ) : isDone ? (
                  <span className="whitespace-nowrap rounded-full bg-[#dbf4e7] px-2 py-0.5 text-[10px] font-semibold text-[#1e855b]">Done</span>
                ) : (
                  <span className="whitespace-nowrap rounded-full bg-[#f2eee5] px-2 py-0.5 text-[10px] font-semibold text-[#7a7163]">Step {index + 1}</span>
                )}
              </div>
              <p className="mt-3 text-[10px] font-semibold tracking-[.12em] text-[#857d6e]">{slide.eyebrow}</p>
              <h3 className="mt-1 text-sm font-semibold text-[#24211c]">{slide.title}</h3>
              <p className="mt-1.5 text-xs leading-5 text-[#6b6457]">{slide.body}</p>
            </div>
          );
        })}
      </div>
    </FullscreenModal>
  );
}
