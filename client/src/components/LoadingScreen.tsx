import { LogoMark, Wordmark } from "./Logo.js";
import { StreamingText } from "./StreamingText.js";

/**
 * Full-page brand loader used while the app boots or a route chunk loads.
 * Warm oat canvas, the 3D ApplyEmail emblem with its built-in flight motion,
 * and a calm progress sweep.
 */
export function LoadingScreen({
  label = "Loading ApplyEmail",
  caption = "Preparing your workspace"
}: {
  label?: string;
  caption?: string;
}) {
  return (
    <main
      className="loading-screen relative grid min-h-screen place-items-center overflow-hidden bg-[#f7f3eb] px-5"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
    >
      <div className="pointer-events-none absolute -left-24 top-[8%] size-72 rounded-full border border-[#e4ddcd]" aria-hidden="true" />
      <div className="pointer-events-none absolute -right-28 bottom-[4%] size-80 rounded-full border border-[#e4ddcd]" aria-hidden="true" />
      <div className="pointer-events-none absolute left-[16%] top-[20%] size-2 rounded-full bg-[#f55b43]/60" aria-hidden="true" />
      <div className="pointer-events-none absolute right-[18%] top-[28%] size-1.5 rounded-full bg-[#26a665]/70" aria-hidden="true" />
      <div className="pointer-events-none absolute bottom-[18%] left-[28%] size-1 rounded-full bg-[#1e855b]/30" aria-hidden="true" />

      <div className="relative flex w-full max-w-[360px] flex-col items-center text-center">
        <div className="loading-emblem relative grid size-[112px] place-items-center">
          <span className="absolute inset-2 rounded-full bg-[#fffdfa]/85 shadow-[0_26px_56px_-28px_rgba(14,65,47,0.45)]" aria-hidden="true" />
          <span className="loading-emblem-ring absolute -inset-1 rounded-full border border-dashed border-[#8fe6b8]" aria-hidden="true" />
          <span className="absolute inset-[13px] rounded-full border border-[#e4ddcd]" aria-hidden="true" />
          <LogoMark size={72} className="relative drop-shadow-[0_14px_24px_rgba(14,65,47,0.28)]" />
        </div>

        <div className="mt-7 flex items-center gap-2.5">
          <Wordmark className="text-[27px] text-[#17150f]" />
        </div>

        <p className="mt-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#163a2a]">
          <StreamingText text={caption} active msPerWord={42} maxDurationMs={1400} />
        </p>

        <div className="mt-6 h-1.5 w-44 overflow-hidden rounded-full bg-[#e6dfd2]">
          <span className="loading-bar block h-full w-1/2 rounded-full bg-[#1e855b]" />
        </div>
        <p className="mt-3 text-[11px] text-[#163a2a]">A calmer way to reach out.</p>
      </div>
    </main>
  );
}
