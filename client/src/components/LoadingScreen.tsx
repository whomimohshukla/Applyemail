import { LogoMark, Wordmark } from "./Logo.js";

/**
 * Full-page brand loader used while the app boots or a route chunk loads.
 * Solid green canvas, the cream monogram with soft square ripples that echo
 * the tile, and a quiet typing-dot caption.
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
      className="loading-screen relative grid min-h-screen place-items-center overflow-hidden px-5"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
    >
      <div className="loading-stage relative flex w-full max-w-[380px] flex-col items-center text-center">
        <div className="loading-emblem relative grid size-[168px] place-items-center">
          <span className="loading-ripple loading-ripple-a" aria-hidden="true" />
          <span className="loading-ripple loading-ripple-b" aria-hidden="true" />
          <span className="loading-ripple loading-ripple-c" aria-hidden="true" />
          <LogoMark size={88} className="loading-logo relative" />
        </div>

        <Wordmark className="loading-wordmark mt-6 text-[30px] text-[#17150f]" />

        <p className="loading-caption mt-2.5 font-mono text-[10px] font-semibold uppercase tracking-[0.24em] text-[#163a2a]">
          {caption}
          <span className="loading-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </p>

        <p className="loading-tagline mt-5 text-[11px] font-medium text-[#163a2a]">
          A calmer way to reach out.
        </p>
      </div>
    </main>
  );
}
