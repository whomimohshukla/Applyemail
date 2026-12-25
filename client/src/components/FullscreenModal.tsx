import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Glyph } from "./Glyph.js";

export function FullscreenModal({
  open,
  onClose,
  title,
  subtitle,
  eyebrow,
  children,
  footer,
  size = "wide"
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  eyebrow?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "wide" | "full";
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      previousFocus?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  // Render at the document root: transformed/filtered ancestors (such as the
  // route-enter wrapper) otherwise trap `position: fixed` and centre the
  // popup inside the scrolling page instead of the viewport, leaving it
  // half off-screen.
  return createPortal(
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`modal-panel modal-fullscreen ${size === "full" ? "!max-w-[96vw]" : ""}`}
      >
        <div className="relative shrink-0 overflow-hidden rounded-t-[24px] bg-[#0e412f] px-5 pb-4 pt-5 text-white sm:px-9 sm:pb-6 sm:pt-7">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-[#26a665]" aria-hidden="true" />
          <div className="pointer-events-none absolute -right-12 -top-20 size-56 rounded-full border border-[#26a665]/20" aria-hidden="true" />
          <div className="relative flex items-start justify-between gap-4">
            <div className="min-w-0">
              {eyebrow && <p className="text-[11px] font-semibold tracking-[.16em] text-[#9fe8bb]">{eyebrow}</p>}
              <h2
                id={titleId}
                title={title}
                className="mt-2 line-clamp-3 font-display text-[22px] font-semibold leading-tight tracking-[-.04em] [overflow-wrap:anywhere] sm:text-3xl"
              >
                {title}
              </h2>
              {subtitle && <p className="mt-2 max-w-2xl break-words text-sm leading-6 text-white/60">{subtitle}</p>}
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid size-9 shrink-0 place-items-center rounded-xl border border-white/15 bg-white/10 text-white/80 transition hover:bg-white/20 hover:text-white"
            >
              <Glyph icon={X} size={18} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-8 sm:py-6">{children}</div>

        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-4 py-3.5 sm:px-8 sm:py-4">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
