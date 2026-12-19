import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Upload, X } from "lucide-react";
import { Glyph } from "./Glyph.js";
import type { ResumeRecord } from "../types/research.js";

export function ResumePickerModal({
  open,
  onClose,
  resume,
  uploading,
  aiConfigured,
  onUpload,
  onUse
}: {
  open: boolean;
  onClose: () => void;
  resume: ResumeRecord | null;
  uploading: boolean;
  aiConfigured: boolean;
  onUpload: (file: File) => Promise<boolean>;
  onUse: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) {
      setJustSaved(false);
      return;
    }
    const previousFocus = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
    };
  }, [open]);

  if (!open) return null;

  async function handleFiles(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    if (!/\.(pdf|docx)$/i.test(file.name)) {
      return;
    }
    const ok = await onUpload(file);
    if (ok) {
      setJustSaved(true);
      window.setTimeout(() => {
        onUse();
      }, 900);
    }
  }

  return createPortal(
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Choose your resume"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-panel">
        <div className="relative overflow-hidden rounded-t-[24px] bg-[#1f331c] px-6 pb-5 pt-6 text-white">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-[#8fae78]" aria-hidden="true" />
          <div className="pointer-events-none absolute -right-10 -top-16 size-40 rounded-full border border-[#8fae78]/25" aria-hidden="true" />
          <div className="relative flex items-start justify-between gap-3">
            <div>
              <p className="text-[10px] font-semibold tracking-[.16em] text-[#8fae78]">STEP 1 · RESUME</p>
              <h2 className="mt-1.5 font-display text-xl font-semibold tracking-[-.03em]">Choose your resume</h2>
              <p className="mt-1 text-xs leading-5 text-white/60">We read it once to tailor every email and match.</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid size-8 shrink-0 place-items-center rounded-lg border border-white/15 bg-white/10 text-white/80 transition hover:bg-white/20"
            >
              <Glyph icon={X} size={16} />
            </button>
          </div>
        </div>

        <div className="space-y-3 p-5">
          {/* Current resume card */}
          {resume ? (
            <div
              className={`card-glow relative overflow-hidden p-4 transition ${
                justSaved ? "!border-[#b6cfa4] !bg-[#eaf2e2]" : "!border-[#cfe0bf] !bg-[#f1f6ed]"
              }`}
            >
              <div className="flex items-start gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-neutral-900 text-[11px] font-bold text-white shadow-md shadow-neutral-300">
                  CV
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{resume.fileName}</p>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {resume.profile.headline || resume.profile.fullName || "Saved resume"}
                  </p>
                  {resume.profile.skills.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {resume.profile.skills.slice(0, 4).map((skill) => (
                        <span key={skill} className="rounded-md bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200">
                          {skill}
                        </span>
                      ))}
                      {resume.profile.skills.length > 4 && (
                        <span className="text-[10px] font-medium text-slate-400">+{resume.profile.skills.length - 4}</span>
                      )}
                    </div>
                  )}
                </div>
                <span className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${justSaved ? "bg-[#e4ecd7] text-[#3f4d2f]" : "bg-[#eaf2e2] text-[#435e3a]"}`}>
                  {justSaved ? <><Glyph icon={Check} size={11} strokeWidth={3} /> Saved</> : "Current"}
                </span>
              </div>
              {uploading && (
                <div className="mt-3 overflow-hidden rounded-full bg-[#e4e9da]">
                  <div className="workspace-progress h-1.5 rounded-full" />
                </div>
              )}
            </div>
          ) : null}

          {/* Upload tile */}
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              handleFiles(event.dataTransfer.files);
            }}
            className={`relative grid place-items-center rounded-2xl border-2 border-dashed px-5 py-7 text-center transition ${
              dragging ? "border-[#8fae78] bg-[#f1f6ed]" : "border-slate-200 bg-slate-50/60 hover:border-[#a8c594] hover:bg-[#f3f7ef]"
            }`}
          >
            {uploading ? (
              <div className="flex flex-col items-center gap-3" role="status">
                <span className="relative grid size-12 place-items-center">
                  <span className="absolute inset-0 animate-ping rounded-full bg-[#cfe0bf]/70" />
                  <span className="relative grid size-10 place-items-center rounded-full bg-white shadow-sm">
                    <span className="size-5 animate-spin rounded-full border-2 border-[#cfe0bf] border-t-[#4f6e44]" />
                  </span>
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-800">Analyzing your resume…</p>
                  <p className="mt-0.5 text-xs text-slate-500">Reading skills, roles and achievements</p>
                </div>
              </div>
            ) : (
              <>
                <span className="grid size-11 place-items-center rounded-xl bg-white text-[#4f6e44] shadow-sm ring-1 ring-slate-200">
                  <Glyph icon={Upload} size={22} />
                </span>
                <p className="mt-2 text-sm font-semibold text-slate-800">
                  {resume ? "Upload a new resume" : "Upload your resume"}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">Drag & drop, or click to browse · PDF or DOCX, up to 8 MB</p>
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  disabled={uploading || !aiConfigured}
                  className="btn-ghost mt-3 !min-h-9 !text-xs"
                >
                  Browse files
                </button>
                <input
                  ref={inputRef}
                  className="sr-only"
                  type="file"
                  accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(event) => handleFiles(event.target.files)}
                  disabled={uploading || !aiConfigured}
                />
                {!aiConfigured && (
                  <p className="mt-2 text-[11px] font-medium text-amber-700">AI reading is not configured — add a model key in the environment.</p>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5">
          <button type="button" onClick={onClose} className="btn-ghost !min-h-9 !text-xs">Cancel</button>
          <button
            type="button"
            onClick={onUse}
            disabled={!resume || uploading}
            className="btn-primary !min-h-9 !text-xs"
          >
            Use this resume
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
