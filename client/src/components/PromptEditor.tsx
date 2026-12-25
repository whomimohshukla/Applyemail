import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Expand, X } from "lucide-react";
import { Glyph } from "./Glyph.js";

/**
 * Full-screen writing surface for long research prompts.
 * Keeps a local draft so "Cancel"/Escape never mutates the caller's value.
 */
export function PromptEditor({
  open,
  onClose,
  onSave,
  title,
  eyebrow = "RESEARCH BRIEF",
  subtitle,
  value,
  placeholder,
  maxLength = 3000,
  saveLabel = "Save",
  presets = []
}: {
  open: boolean;
  onClose: () => void;
  onSave: (value: string) => void;
  title: string;
  eyebrow?: string;
  subtitle?: string;
  value: string;
  placeholder?: string;
  maxLength?: number;
  saveLabel?: string;
  presets?: { label: string; text: string }[];
}) {
  const [draft, setDraft] = useState(value);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // Keep the latest callbacks/draft in refs so the keyboard listener never
  // needs re-registering on every keystroke (and never captures a stale draft).
  const draftRef = useRef(draft);
  const onCloseRef = useRef(onClose);
  const onSaveRef = useRef(onSave);
  draftRef.current = draft;
  onCloseRef.current = onClose;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (!open) return;
    setDraft(value);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    }, 60);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previous;
    };
    // Re-sync only when the editor opens; `value` is read on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        onSaveRef.current(draftRef.current.trim());
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const count = draft.length;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-stretch justify-center bg-[#0e412f]/55 backdrop-blur-[3px] sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-pop flex h-[100dvh] w-full flex-col overflow-hidden border border-black/10 bg-[#fcf9f4] shadow-[0_50px_140px_-50px_rgba(15,14,11,.7)] sm:h-[min(92vh,860px)] sm:max-w-5xl sm:rounded-[26px]">
        <header className="flex items-start justify-between gap-4 border-b border-[#e8e4d8] px-4 py-3.5 sm:px-7 sm:py-5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.18em] text-[#29a35a]">
              <Glyph icon={Expand} size={13} />
              {eyebrow}
            </p>
            <h2 className="mt-1.5 truncate text-lg font-semibold tracking-tight text-neutral-900 sm:text-xl">{title}</h2>
            {subtitle && <p className="mt-1 max-w-2xl text-xs leading-5 text-neutral-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close full-screen editor"
            className="grid size-9 shrink-0 place-items-center rounded-full border border-[#dcd5c8] bg-white text-neutral-500 transition hover:rotate-90 hover:border-[#26a665] hover:text-neutral-900"
          >
            <Glyph icon={X} size={16} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex h-full min-h-[280px] max-w-4xl flex-col px-4 py-4 sm:px-8 sm:py-7">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value.slice(0, maxLength))}
              placeholder={placeholder}
              maxLength={maxLength}
              spellCheck
              className="prompt-editor min-h-[240px] w-full flex-1 resize-none border-0 bg-transparent text-[16px] leading-8 text-neutral-800 outline-none placeholder:text-neutral-400 sm:text-[17px]"
            />
          </div>
        </div>

        <footer className="border-t border-[#e8e4d8] bg-[#f6f2e9] px-4 py-3.5 sm:px-7 sm:py-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {presets.map((preset) => {
                const active = draft.trim() === preset.text;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setDraft(preset.text)}
                    className={`rounded-full px-3 py-1.5 text-[11px] font-semibold ring-1 ring-inset transition ${
                      active
                        ? "bg-[#26a16e] text-white ring-[#26a16e]"
                        : "bg-white text-neutral-600 ring-[#dad3c5] hover:-translate-y-0.5 hover:text-[#218a5f] hover:ring-[#26a665] hover:shadow-sm"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-3 lg:justify-end">
              <span className={`text-[10px] font-medium tabular-nums ${count > maxLength * 0.9 ? "text-[#ab2614]" : "text-neutral-400"}`}>
                {count.toLocaleString()}/{maxLength.toLocaleString()}
              </span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={onClose} className="btn-ghost btn-sm">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => onSave(draft.trim())}
                  disabled={!draft.trim()}
                  className="btn-primary btn-sm disabled:cursor-not-allowed"
                >
                  <Glyph icon={Check} size={14} />
                  {saveLabel}
                </button>
              </div>
            </div>
          </div>
          <p className="mt-2.5 hidden text-[10px] text-neutral-400 sm:block">
            <kbd className="rounded border border-[#dad3c5] bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-neutral-500">Esc</kbd> to discard
            <span className="mx-2 text-neutral-300">·</span>
            <kbd className="rounded border border-[#dad3c5] bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-neutral-500">⌘/Ctrl + Enter</kbd> to save
          </p>
        </footer>
      </div>
    </div>,
    document.body
  );
}
