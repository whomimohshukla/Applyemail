import { useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../components/Glyph.js";
import { BrandSelect } from "../components/BrandSelect.js";
import { SendEmailDialog } from "../components/SendEmailDialog.js";
import { SendingOverlay } from "../components/SendingOverlay.js";
import { WritingOverlay, WritingSheet } from "../components/StreamingText.js";
import { useWordStream } from "../hooks/useWordStream.js";
import { RECIPIENT_PERSONA_OPTIONS, personaInfoFor } from "../lib/recipient-personas.js";
import { toast } from "../lib/feedback.js";
import { request, uploadFile } from "../lib/api.js";
import { getEmailAccount } from "../lib/integrations-api.js";
import {
  analyzeQuickPost,
  createQuickDraft,
  type QuickDraftResult,
  type QuickPostAnalysis
} from "../lib/quick-send-api.js";
import type { EmailDraft, ResearchModel, ResumeRecord } from "../types/research.js";
import { whatsappUrl } from "../lib/whatsapp.js";
import {
  Building2,
  Check,
  ChevronDown,
  ClipboardPaste,
  FileText,
  Globe,
  Link2,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  PenLine,
  Phone,
  RotateCcw,
  Send,
  Sparkles,
  Upload,
  UserRound,
  X
} from "lucide-react";

type Tone = "warm" | "professional" | "concise" | "direct";
type Length = "keep" | "shorter" | "much-shorter";

const toneOptions: { id: Tone; label: string }[] = [
  { id: "warm", label: "Warm" },
  { id: "professional", label: "Professional" },
  { id: "concise", label: "Concise" },
  { id: "direct", label: "Founder-direct" }
];

const lengthOptions: { id: Length; label: string }[] = [
  { id: "keep", label: "Keep length" },
  { id: "shorter", label: "Shorter · −25%" },
  { id: "much-shorter", label: "Much shorter · −40%" }
];

type FormState = {
  personName: string;
  personPosition: string;
  personLinkedinUrl: string;
  email: string;
  phone: string;
  companyName: string;
  website: string;
  domain: string;
  industry: string;
  description: string;
  location: string;
  hiringRole: string;
  postSummary: string;
};

function wordCount(value: string) {
  return value.trim() ? value.trim().split(/\s+/).length : 0;
}

function Field({
  label,
  hint,
  required,
  className = "",
  children
}: {
  label: string;
  hint?: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 flex items-baseline gap-1.5 text-[11px] font-semibold tracking-[0.01em] text-neutral-600">
        {label}
        {required && <span className="text-[#d43b23]">*</span>}
        {hint && <span className="font-normal text-neutral-400">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function QuickSendPage({ navigate }: { navigate: (path: string, state?: unknown) => void }) {
  const [models, setModels] = useState<ResearchModel[]>([]);
  const [modelId, setModelId] = useState("");
  const [resume, setResume] = useState<ResumeRecord | null>(null);
  const [uploading, setUploading] = useState(false);
  const [gmailConnected, setGmailConnected] = useState<boolean | null>(null);
  const [gmailEmail, setGmailEmail] = useState<string | null>(null);

  const [postText, setPostText] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<QuickPostAnalysis | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [form, setForm] = useState<FormState | null>(null);

  const [drafting, setDrafting] = useState(false);
  const [result, setResult] = useState<QuickDraftResult | null>(null);
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [showFollowUp, setShowFollowUp] = useState(false);
  // Optional persona override; empty = auto-detect from the person's role.
  const [recipientType, setRecipientType] = useState("");
  // Word-by-word reveal when the generated or polished draft arrives.
  const [draftReveal, setDraftReveal] = useState({ key: 0, active: false });

  const [polishing, setPolishing] = useState(false);
  const [tone, setTone] = useState<Tone>("warm");
  const [length, setLength] = useState<Length>("keep");
  const [polishInstructions, setPolishInstructions] = useState("");
  const [polishSnapshot, setPolishSnapshot] = useState<EmailDraft | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [lastSent, setLastSent] = useState<{ name: string; email: string } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const draftRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const followUpRef = useRef<HTMLTextAreaElement | null>(null);
  const [savingQuickDraft, setSavingQuickDraft] = useState(false);
  const [quickDraftSavedAt, setQuickDraftSavedAt] = useState<Date | null>(null);
  const lastSavedQuickSig = useRef("");
  const quickDraftSnapshotRef = useRef<{ leadId: string; contactId: string; draft: EmailDraft } | null>(null);
  const sendingRef = useRef(false);
  const quickDraftEpoch = useRef(0);
  const pendingQuickDraftSaves = useRef<Set<Promise<void>>>(new Set());

  // Grow the email editors to fit the whole message so a generated draft is
  // readable without scrolling inside a cramped box.
  useEffect(() => {
    const fit = (el: HTMLTextAreaElement | null, minHeight: number) => {
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.max(el.scrollHeight + 2, minHeight)}px`;
    };
    const resize = () => {
      fit(bodyRef.current, 420);
      if (showFollowUp) fit(followUpRef.current, 90);
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [draft?.body, draft?.followUpBody, showFollowUp, result]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [modelResult, resumeResult, account] = await Promise.all([
          request<{ models: ResearchModel[] }>("/research/models"),
          request<{ resume: ResumeRecord | null }>("/research/resume"),
          getEmailAccount().catch(() => null)
        ]);
        if (cancelled) return;
        setModels(modelResult.models);
        setModelId(modelResult.models[0]?.id ?? "");
        setResume(resumeResult.resume);
        setGmailConnected(account ? account.connected : null);
        setGmailEmail(account?.account?.email ?? null);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load your workspace.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const draftWords = useMemo(() => (draft ? wordCount(draft.body) : 0), [draft]);
  const draftBodyStream = useWordStream(draft?.body ?? "", {
    enabled: draftReveal.active && Boolean(draft),
    resetKey: draftReveal.key,
    msPerWord: 9,
    minMsPerWord: 5,
    maxDurationMs: 2400,
    onComplete: () => setDraftReveal((current) => ({ ...current, active: false }))
  });
  const draftSubjectStream = useWordStream(draft?.subject ?? "", {
    enabled: draftReveal.active && Boolean(draft) && !polishing,
    resetKey: draftReveal.key,
    msPerWord: 16,
    minMsPerWord: 8,
    maxDurationMs: 900
  });
  const quickPersona = personaInfoFor(
    form?.personPosition ?? result?.contact.position ?? null,
    recipientType,
    result?.contact.recipientPersona
  );

  // Auto-save: whatever is written here is persisted as this person's
  // server draft (debounced, flushed on Start over) so leaving/discarding
  // never loses it — it reopens from the Companies composer for this person.
  async function saveQuickDraftNow(leadId: string, contactId: string, snapshot: EmailDraft) {
    if (sendingRef.current) return;
    const signature = [contactId, snapshot.subject, snapshot.body, snapshot.followUpSubject ?? "", snapshot.followUpBody ?? ""].join("\u0001");
    if (lastSavedQuickSig.current === signature) return;
    if (!snapshot.subject.trim() && !snapshot.body.trim()) return;
    const epoch = quickDraftEpoch.current;
    setSavingQuickDraft(true);
    const pending = (async () => {
      try {
        await request(`/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/draft-save`, {
          method: "POST",
          body: JSON.stringify({
            subject: snapshot.subject,
            body: snapshot.body,
            followUpSubject: snapshot.followUpSubject ?? "",
            followUpBody: snapshot.followUpBody ?? ""
          })
        });
        // Ignore a save that lands after the email was sent and the draft
        // was cleared — it must not resurrect a DRAFT for a sent message.
        if (quickDraftEpoch.current !== epoch) return;
        lastSavedQuickSig.current = signature;
        setQuickDraftSavedAt(new Date());
      } catch {
        // Signature intentionally unchanged so the next edit retries.
      } finally {
        if (quickDraftEpoch.current === epoch) setSavingQuickDraft(false);
      }
    })();
    pendingQuickDraftSaves.current.add(pending);
    try {
      await pending;
    } finally {
      pendingQuickDraftSaves.current.delete(pending);
    }
  }

  function flushQuickDraft() {
    const snapshot = quickDraftSnapshotRef.current;
    if (snapshot) void saveQuickDraftNow(snapshot.leadId, snapshot.contactId, snapshot.draft);
  }

  useEffect(() => {
    quickDraftSnapshotRef.current = draft && result
      ? { leadId: result.leadId, contactId: result.contactId, draft }
      : null;
  }, [draft, result]);

  useEffect(() => {
    if (!draft || !result || polishing || sending) return;
    if (!draft.subject.trim() && !draft.body.trim()) return;
    const timer = window.setTimeout(() => {
      void saveQuickDraftNow(result.leadId, result.contactId, draft);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [draft, result, polishing, sending]);

  function resetOutcome() {
    flushQuickDraft();
    setResult(null);
    setDraft(null);
    setPolishSnapshot(null);
    setPolishInstructions("");
    setNotice("");
    setShowFollowUp(false);
    setDraftReveal((current) => ({ ...current, active: false }));
  }

  function clearAll() {
    setPostText("");
    setAnalysis(null);
    setWarnings([]);
    setForm(null);
    resetOutcome();
    setError("");
    setLastSent(null);
  }

  /**
   * A successful send deletes this person's saved draft on the server, so the
   * page can return to the start without flushing another draft. Keep a small
   * "done" banner instead of leaving the sent message on screen.
   */
  function resetAfterSend(name: string, email: string) {
    quickDraftSnapshotRef.current = null;
    lastSavedQuickSig.current = "";
    setQuickDraftSavedAt(null);
    setSavingQuickDraft(false);
    setPostText("");
    setAnalysis(null);
    setWarnings([]);
    setForm(null);
    setError("");
    setResult(null);
    setDraft(null);
    setPolishSnapshot(null);
    setPolishInstructions("");
    setNotice("");
    setShowFollowUp(false);
    setDraftReveal((current) => ({ ...current, active: false }));
    setLastSent({ name, email });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleAnalyze() {
    if (postText.trim().length < 20) {
      setError("Paste at least a sentence or two from the post first.");
      return;
    }
    setAnalyzing(true);
    setError("");
    setNotice("");
    setLastSent(null);
    resetOutcome();
    try {
      const { analysis: found } = await analyzeQuickPost(postText, modelId || undefined);
      setAnalysis(found);
      setWarnings(found.warnings);
      setForm({
        personName: found.person.fullName,
        personPosition: found.person.position,
        personLinkedinUrl: found.person.linkedinUrl,
        email: found.primaryEmail,
        phone: found.phone,
        companyName: found.company.name,
        website: found.company.website,
        domain: found.company.domain,
        industry: found.company.industry,
        description: found.company.description,
        location: found.company.location,
        hiringRole: found.hiringRole,
        postSummary: found.postSummary
      });
      if (found.primaryEmail) {
        toast.success("Post read.", { description: "Check the details, then write the email." });
      }
    } catch (analyzeError) {
      setError(analyzeError instanceof Error ? analyzeError.message : "Could not read that post.");
      toast.error(analyzeError instanceof Error ? analyzeError.message : "Could not read that post.");
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleDraft() {
    if (!form) return;
    if (!form.personName.trim() && !form.email.trim()) {
      setError("Add who you are writing to (a name or an email).");
      return;
    }
    if (!form.email.trim()) {
      setError("Add the recipient's email address.");
      return;
    }
    setDrafting(true);
    setError("");
    setNotice("");
    setDraftReveal((current) => ({ ...current, active: false }));
    try {
      // A rewrite after fixing the recipient address should update the same
      // contact instead of creating a second one with the corrected email.
      const typedEmail = form.email.trim().toLowerCase();
      if (result && typedEmail && typedEmail !== result.contact.email) {
        await request(`/contacts/${encodeURIComponent(result.contactId)}/primary-email`, {
          method: "PATCH",
          body: JSON.stringify({ email: typedEmail })
        });
        setResult((current) => current ? { ...current, contact: { ...current.contact, email: typedEmail } } : current);
      }

      const created = await createQuickDraft({
        personName: form.personName,
        personPosition: form.personPosition,
        personLinkedinUrl: form.personLinkedinUrl,
        email: form.email,
        phone: form.phone,
        companyName: form.companyName,
        website: form.website,
        domain: form.domain,
        industry: form.industry,
        description: form.description,
        location: form.location,
        hiringRole: form.hiringRole,
        postSummary: form.postSummary,
        postText,
        evidence: analysis?.evidence ?? [],
        ...(recipientType ? { recipientType } : {}),
        modelId: modelId || undefined
      });
      setResult(created);
      setDraft(created.draft);
      setDraftReveal((current) => ({ key: current.key + 1, active: true }));
      setPolishSnapshot(null);
      setPolishInstructions("");
      toast.success("Email ready to review.");
      window.setTimeout(() => draftRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    } catch (draftError) {
      setError(draftError instanceof Error ? draftError.message : "Could not write an email from that post.");
      toast.error(draftError instanceof Error ? draftError.message : "Could not write an email from that post.");
    } finally {
      setDrafting(false);
    }
  }

  async function handlePolish() {
    if (!result || !draft) return;
    if (!draft.subject.trim() || !draft.body.trim()) {
      setError("Write a subject and message before polishing.");
      return;
    }
    setPolishing(true);
    setError("");
    setNotice("");
    setDraftReveal((current) => ({ ...current, active: false }));
    setPolishSnapshot(draft);
    const requestedChanges = polishInstructions.trim();
    try {
      const response = await request<{ draft: EmailDraft }>(
        `/research/leads/${encodeURIComponent(result.leadId)}/contacts/${encodeURIComponent(result.contactId)}/polish`,
        {
          method: "POST",
          body: JSON.stringify({
            subject: draft.subject,
            body: draft.body,
            followUpSubject: draft.followUpSubject,
            followUpBody: draft.followUpBody,
            tone,
            length,
            instructions: requestedChanges || undefined,
            ...(recipientType ? { recipientType } : {}),
            modelId: modelId || undefined
          })
        }
      );
      setDraftReveal((current) => ({ key: current.key + 1, active: true }));
      setDraft((current) => current ? {
        ...current,
        subject: response.draft.subject,
        body: response.draft.body,
        followUpSubject: response.draft.followUpSubject,
        followUpBody: response.draft.followUpBody
      } : current);
      setNotice(
        requestedChanges
          ? "Polished with your requested changes applied. Your previous version is one click away if you prefer it."
          : "Polished. Your previous version is one click away if you prefer it."
      );
      toast.success(requestedChanges ? "Changes applied to your draft." : "Draft polished.");
    } catch (polishError) {
      setError(polishError instanceof Error ? polishError.message : "Could not polish this email.");
      toast.error(polishError instanceof Error ? polishError.message : "Could not polish this email.");
    } finally {
      setPolishing(false);
    }
  }

  async function handleSend() {
    if (!result || !draft || sendingRef.current) return;
    sendingRef.current = true;
    quickDraftEpoch.current += 1;
    setSending(true);
    setSavingQuickDraft(false);
    setError("");
    try {
      // Finish any auto-save already in flight before sending so it can't
      // re-create the draft after the send deletes it.
      if (pendingQuickDraftSaves.current.size > 0) {
        await Promise.allSettled([...pendingQuickDraftSaves.current]);
      }
      // If the user fixed the recipient address after the draft was written,
      // switch the contact's sending email before sending so the correction
      // is what actually gets used.
      const typedEmail = form?.email.trim().toLowerCase() ?? "";
      if (typedEmail && typedEmail !== result.contact.email) {
        await request(`/contacts/${encodeURIComponent(result.contactId)}/primary-email`, {
          method: "PATCH",
          body: JSON.stringify({ email: typedEmail })
        });
        setResult((current) => current ? { ...current, contact: { ...current.contact, email: typedEmail } } : current);
      }

      await request(
        `/research/leads/${encodeURIComponent(result.leadId)}/contacts/${encodeURIComponent(result.contactId)}/send`,
        {
          method: "POST",
          body: JSON.stringify({
            subject: draft.subject,
            body: draft.body,
            followUpSubject: draft.followUpSubject,
            followUpBody: draft.followUpBody,
            followUpDays: 4
          })
        }
      );
      const recipientName = form?.personName || result.contact.fullName;
      const recipientEmail = form?.email || result.contact.email || "";
      const resumeNote = resume ? "Your resume was attached" : "Your email was sent as plain text";
      resetAfterSend(recipientName, recipientEmail);
      toast.success(`Email sent to ${recipientName}.`, {
        description: `${resumeNote} and a follow-up is scheduled in 4 days. This page is cleared — paste the next post whenever you're ready.`
      });
    } catch (sendError) {
      // The send didn't complete; ensure the local copy is saved again.
      lastSavedQuickSig.current = "";
      setError(sendError instanceof Error ? sendError.message : "Could not send this email.");
      toast.error(sendError instanceof Error ? sendError.message : "Could not send this email.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function handleResumeUpload(file: File | undefined) {
    if (!file) return;
    if (!/\.(pdf|docx)$/i.test(file.name)) {
      setError("Upload a PDF or DOCX resume.");
      return;
    }
    if (!modelId) {
      setError("No AI model is available to read the resume. Try again in a moment.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      const saved = await uploadFile<{ resume: ResumeRecord }>("/research/resume", file, modelId);
      setResume(saved.resume);
      toast.success("Resume updated.", { description: "New emails will use this resume." });
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "Could not read that resume.");
      toast.error(uploadError instanceof Error ? uploadError.message : "Could not read that resume.");
    } finally {
      setUploading(false);
    }
  }

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => current ? { ...current, [key]: value } : current);
  }

  const formWhatsappUrl = form ? whatsappUrl(form.phone) : null;
  const recipientName = form?.personName || result?.contact.fullName || "";
  const recipientEmail = form?.email || result?.contact.email || "";
  const recipientLabel = recipientName && recipientEmail
    ? `${recipientName} <${recipientEmail}>`
    : recipientName || recipientEmail;

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-28 text-neutral-900">

      <section className="mx-auto w-full max-w-5xl px-6 py-9 max-sm:px-4 max-sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="eyebrow">Quick send</p>
            <h1 className="page-title">Paste the post. Send the email.</h1>
            <p className="page-subtitle">
              On Starter and Pro, drop in a post, job ad or thread that mentions an email address. We pull out the person, company and role,
              add verified company context, then write one personal email with your resume attached.
            </p>
          </div>

          <div className="w-full max-w-sm rounded-2xl border border-[#e8e1d4] bg-white p-3.5 shadow-[0_18px_40px_-34px_rgba(35,32,22,0.5)] sm:w-auto">
            <div className="flex items-center gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#dff5e9] text-[#26a16e]" aria-hidden="true">
                <Glyph icon={FileText} size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">Sending with</p>
                <p className="truncate text-[13px] font-medium text-neutral-800">
                  {uploading ? "Reading resume…" : resume?.fileName ?? "No resume yet"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => navigate("/workspace")}
                  className="inline-flex min-h-10 items-center rounded-lg px-3 py-1.5 text-[11px] font-medium text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800"
                >
                  Edit
                </button>
                <label className="btn-ghost btn-sm cursor-pointer">
                  <Glyph icon={Upload} size={13} />
                  {resume ? "Replace" : "Upload"}
                  <input
                    type="file"
                    accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    className="sr-only"
                    disabled={uploading}
                    onChange={(event) => {
                      void handleResumeUpload(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        {error && (
          <div className="alert alert-error mt-5" role="alert">
            <p>{error}</p>
          </div>
        )}
        {notice && (
          <div className="alert alert-success mt-5" role="status">
            <p>{notice}</p>
          </div>
        )}

        {lastSent && (
          <div
            className="mt-5 flex flex-col gap-3 rounded-2xl border border-[#b1eecd] bg-[#eaf9f0] p-4 shadow-[0_18px_40px_-38px_rgba(35,32,22,0.5)] sm:flex-row sm:items-center sm:gap-4"
            role="status"
            aria-live="polite"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#d7f2e4] text-[#1e8f4e]">
              <Check size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-neutral-900">Sent to {lastSent.name}</p>
              <p className="mt-0.5 text-[11px] leading-5 text-neutral-500">
                {lastSent.email ? `${lastSent.email} · ` : ""}
                {resume ? "resume attached" : "plain-text email"}, follow-up scheduled in 4 days. The page is cleared —
                start fresh below with the next post.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-ghost btn-sm" onClick={() => navigate("/sent")}>
                View sent mail
              </button>
              <button
                type="button"
                aria-label="Dismiss sent confirmation"
                className="grid size-8 place-items-center rounded-lg text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700"
                onClick={() => setLastSent(null)}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        <section className="mt-6 rounded-[22px] border border-[#e8e1d4] bg-white p-5 shadow-[0_24px_60px_-50px_rgba(35,32,22,0.55)] sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="grid size-8 place-items-center rounded-lg bg-[#0e412f] text-[#9eeac2]" aria-hidden="true">
                <Glyph icon={ClipboardPaste} size={15} />
              </span>
              <div>
                <h2 className="text-base font-semibold tracking-[-0.015em] text-neutral-900">The post</h2>
                <p className="text-[11px] text-neutral-400">LinkedIn post, job ad, DM or email thread.</p>
              </div>
            </div>
            <span className="rounded-full bg-[#f4f0e8] px-2.5 py-1 text-[10px] font-medium text-neutral-500">
              {postText.length.toLocaleString()} / 20,000
            </span>
          </div>

          <textarea
            value={postText}
            onChange={(event) => setPostText(event.target.value)}
            maxLength={20_000}
            placeholder={"Paste the post exactly as it appears, e.g.\n\nWe're hiring a Senior Full Stack Engineer at Acme.\nReact, Node and Postgres. Remote in the UK is fine.\nSend me a note: jane@acme.com\nWhatsApp: +91 98765 43210"}
            className="field-input mt-3 min-h-[190px] resize-y text-[14px] leading-7"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-[11px] text-neutral-400">
              <Check size={12} className="text-[#25a75f]" aria-hidden="true" />
              Emails and phone numbers are copied exactly from the text, never guessed. If the post has a
              WhatsApp number, chat opens straight from it — the app on mobile, WhatsApp Web on desktop.
            </p>
            <div className="flex items-center gap-2">
              {(postText || form) && (
                <button type="button" className="btn-ghost btn-sm" onClick={clearAll}>
                  <Glyph icon={RotateCcw} size={13} /> Start over
                </button>
              )}
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={() => void handleAnalyze()}
                disabled={analyzing || postText.trim().length < 20}
              >
                {analyzing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {analyzing ? "Reading the post…" : "Extract details"}
              </button>
            </div>
          </div>
        </section>

        {warnings.length > 0 && (
          <div className="mt-4 rounded-2xl border border-[#f6d686] bg-[#fefaee] px-4 py-3 text-[12px] leading-5 text-[#7e5e16]">
            <ul className="list-disc space-y-1 pl-4">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        {form && (
          <section className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
            <div className="min-w-0 rounded-[22px] border border-[#e8e1d4] bg-white p-5 shadow-[0_24px_60px_-52px_rgba(35,32,22,0.5)] sm:p-6">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-8 place-items-center rounded-lg bg-[#dff5e9] text-[#26a16e]" aria-hidden="true">
                    <UserRound size={15} />
                  </span>
                  <div>
                    <h2 className="text-base font-semibold tracking-[-0.015em] text-neutral-900">Who you're writing to</h2>
                    <p className="text-[11px] text-neutral-400">Everything here is editable before we write.</p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#dff5e9] px-2 py-1 text-[10px] font-semibold text-[#259b66]">
                  <PenLine size={11} /> Editable
                </span>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <Field label="Person" hint="name">
                  <input
                    className="field-input"
                    value={form.personName}
                    onChange={(event) => updateField("personName", event.target.value)}
                    placeholder="Jane Doe"
                    maxLength={120}
                  />
                </Field>
                <Field label="Their role" hint="optional">
                  <input
                    className="field-input"
                    value={form.personPosition}
                    onChange={(event) => updateField("personPosition", event.target.value)}
                    placeholder="Founder & CTO"
                    maxLength={160}
                  />
                </Field>
              </div>

              <div className="mt-3 flex flex-wrap items-end justify-between gap-3 rounded-xl border border-[#d9ebe0] bg-[#f7fbf8] px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#4d7a64]">Writing for</p>
                  <p className="mt-0.5 text-[12px] font-semibold text-neutral-900">
                    {quickPersona.label}
                    <span className="ml-2 text-[11px] font-normal text-neutral-500">
                      {recipientType
                        ? "you chose this"
                        : quickPersona.source === "generic"
                          ? "auto — add their role to tailor it"
                          : "auto-detected from their role"}
                    </span>
                  </p>
                </div>
                <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-500">
                  <span className="hidden sm:inline">Adjust role</span>
                  <select
                    aria-label="Who the email is written for"
                    value={recipientType}
                    onChange={(event) => setRecipientType(event.target.value)}
                    className="rounded-lg border border-neutral-200 bg-white px-2 py-1.5 text-[11px] font-medium text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-2 focus:ring-[#26a665]/20"
                  >
                    <option value="">Auto — {quickPersona.label}</option>
                    {RECIPIENT_PERSONA_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>{option.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="mt-3">
                <Field label="Recipient email" required hint="sending address">
                  <input
                    className="field-input"
                    type="email"
                    value={form.email}
                    onChange={(event) => updateField("email", event.target.value)}
                    placeholder="jane@acme.com"
                    maxLength={320}
                  />
                </Field>
                {analysis && analysis.emails.length > 1 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {analysis.emails.map((email) => (
                      <button
                        key={email}
                        type="button"
                        onClick={() => updateField("email", email)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
                          form.email === email
                            ? "border-[#a0e8c3] bg-[#dff5e9] text-[#1e8f4e]"
                            : "border-[#e8e1d4] bg-white text-neutral-500 hover:border-neutral-300"
                        }`}
                      >
                        <Mail size={11} /> {email}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-end gap-3">
                <Field label="Phone / WhatsApp" hint="from the post, optional" className="min-w-[220px] flex-1">
                  <input
                    className="field-input"
                    type="tel"
                    value={form.phone}
                    onChange={(event) => updateField("phone", event.target.value)}
                    placeholder="+91 98765 43210"
                    maxLength={40}
                  />
                </Field>
                {formWhatsappUrl && (
                  <a
                    href={formWhatsappUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Chat with ${form.personName || "this person"} on WhatsApp`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#a0e8c3] bg-[#dff5e9] px-3.5 py-2 text-[12px] font-semibold text-[#1a794d] transition hover:bg-[#d7f2e4]"
                  >
                    <MessageCircle size={14} /> Chat on WhatsApp
                  </a>
                )}
              </div>
              {form.phone.trim() && !formWhatsappUrl && (
                <p className="mt-1.5 text-[11px] leading-4 text-neutral-400">
                  Add the country code (e.g. +91) so WhatsApp can open this chat.
                </p>
              )}

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Company" hint="optional if the post names none">
                  <input
                    className="field-input"
                    value={form.companyName}
                    onChange={(event) => updateField("companyName", event.target.value)}
                    placeholder="Acme"
                    maxLength={160}
                  />
                </Field>
                <Field label="Website" hint="verified before sending">
                  <input
                    className="field-input"
                    value={form.website}
                    onChange={(event) => updateField("website", event.target.value)}
                    placeholder="https://acme.com"
                    maxLength={400}
                  />
                </Field>
                <Field label="Industry">
                  <input
                    className="field-input"
                    value={form.industry}
                    onChange={(event) => updateField("industry", event.target.value)}
                    placeholder="property technology"
                    maxLength={120}
                  />
                </Field>
                <Field label="Location">
                  <input
                    className="field-input"
                    value={form.location}
                    onChange={(event) => updateField("location", event.target.value)}
                    placeholder="London, UK"
                    maxLength={160}
                  />
                </Field>
              </div>

              <div className="mt-3 grid gap-3">
                <Field label="Role they're hiring for" hint="if the post names one">
                  <input
                    className="field-input"
                    value={form.hiringRole}
                    onChange={(event) => updateField("hiringRole", event.target.value)}
                    placeholder="Senior Full Stack Engineer"
                    maxLength={160}
                  />
                </Field>
                <Field label="What they do" hint="the email's company hook">
                  <textarea
                    className="field-input min-h-[78px] resize-y text-[13px] leading-6"
                    value={form.description}
                    onChange={(event) => updateField("description", event.target.value)}
                    placeholder="One or two plain sentences about the product and who it serves."
                    maxLength={1600}
                  />
                </Field>
                <Field label="Why this post" hint="context for the writer">
                  <textarea
                    className="field-input min-h-[68px] resize-y text-[13px] leading-6"
                    value={form.postSummary}
                    onChange={(event) => updateField("postSummary", event.target.value)}
                    placeholder="The poster is hiring a full-stack engineer to own their new platform."
                    maxLength={800}
                  />
                </Field>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#f0ece1] pt-4">
                <p className="text-[11px] leading-5 text-neutral-400">
                  We'll use these details plus your resume to write the first version.
                </p>
                <button
                  type="button"
                  className="btn-primary w-full sm:w-auto"
                  onClick={() => void handleDraft()}
                  disabled={drafting}
                >
                  {drafting ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
                  {drafting ? "Writing your email…" : "Write my email"}
                </button>
              </div>
            </div>

            <aside className="min-w-0 space-y-5">
              <div className="rounded-[22px] border border-[#e8e1d4] bg-[#0e412f] p-5 text-white shadow-[0_24px_60px_-45px_rgba(17,16,9,0.7)]">
                <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#9eeac2]">
                  <Building2 size={12} /> Company snapshot
                </div>
                <h3 className="mt-2 text-lg font-semibold tracking-[-0.02em]">
                  {form.companyName || "No company named in the post"}
                </h3>
                <div className="mt-2 space-y-1.5 text-[12px] leading-5 text-white/60">
                  {form.website && (
                    <a
                      href={form.website}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 break-all text-[#9eeac2] hover:underline"
                    >
                      <Globe size={12} /> {form.website.replace(/^https?:\/\//, "")}
                    </a>
                  )}
                  {form.industry && (
                    <p className="flex items-center gap-1.5">
                      <span className="size-1 rounded-full bg-[#26a665]" aria-hidden="true" /> {form.industry}
                    </p>
                  )}
                  {form.location && (
                    <p className="flex items-center gap-1.5">
                      <MapPin size={12} /> {form.location}
                    </p>
                  )}
                  {form.phone && (
                    <p className="flex flex-wrap items-center gap-1.5">
                      <Phone size={12} /> {form.phone}
                      {formWhatsappUrl && (
                        <a
                          href={formWhatsappUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-[#9eeac2] hover:underline"
                        >
                          · WhatsApp
                        </a>
                      )}
                    </p>
                  )}
                  {form.personLinkedinUrl && (
                    <a
                      href={form.personLinkedinUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 break-all text-[#9eeac2] hover:underline"
                    >
                      <Link2 size={12} /> {form.personName || "LinkedIn profile"}
                    </a>
                  )}
                </div>
                {form.description && (
                  <p className="mt-3 border-t border-white/10 pt-3 text-[12px] leading-6 text-white/70">
                    {form.description}
                  </p>
                )}
              </div>

              {analysis && analysis.evidence.length > 0 && (
                <div className="rounded-[22px] border border-[#e8e1d4] bg-white p-4">
                  <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
                    <Globe size={12} /> Verified sources
                  </div>
                  <ul className="mt-2 space-y-2">
                    {analysis.evidence.slice(0, 4).map((source) => (
                      <li key={source.url}>
                        <a
                          href={source.url}
                          target="_blank"
                          rel="noreferrer"
                          className="line-clamp-2 text-[11px] font-medium leading-4 text-neutral-600 hover:text-neutral-900 hover:underline"
                        >
                          {source.title}
                        </a>
                        <p className="mt-0.5 truncate text-[10px] text-neutral-400">
                          {source.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                        </p>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[10px] leading-4 text-neutral-400">
                    Only these sources are used for company claims in the email.
                  </p>
                </div>
              )}
            </aside>
          </section>
        )}

        {draft && result && (
          <div
            ref={draftRef}
            className="mt-5 scroll-mt-24 overflow-hidden rounded-[24px] border border-[#dfd9cc] bg-white shadow-[0_30px_80px_-42px_rgba(14,65,47,0.45)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e8e1d4] bg-[#f3efe6] px-5 py-3 sm:px-6">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#0e412f] text-[#9eeac2]" aria-hidden="true">
                  <Mail size={15} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">New message</h2>
                  <p className="truncate text-[11px] text-neutral-500">Draft for {result.company.name}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-medium text-neutral-500" aria-live="polite">
                  {savingQuickDraft ? "Saving draft…" : quickDraftSavedAt ? `Draft saved ${quickDraftSavedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
                </span>
                <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-medium text-neutral-500 ring-1 ring-[#e3ded2]">
                  {draftWords} words
                </span>
                <span className="hidden rounded-full bg-[#e7f5ec] px-2.5 py-1 text-[10px] font-semibold text-[#1d7552] ring-1 ring-[#b1eecd] sm:inline-flex">
                  {quickPersona.label}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[#f0ece1] px-5 py-3 sm:px-6">
              <span className="mr-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400">To</span>
              <span className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full bg-[#f4f0e8] px-3 py-1 text-[13px] font-medium text-neutral-800">
                <span className="truncate">{form?.personName || result.contact.fullName || result.contact.email}</span>
                {(form?.email || result.contact.email) && (
                  <span className="truncate text-[12px] font-normal text-neutral-500">
                    &lt;{form?.email || result.contact.email}&gt;
                  </span>
                )}
              </span>
              <span className="text-[11px] text-neutral-400">{result.company.name}</span>
            </div>

            <div className="flex items-center gap-2 border-b border-[#f0ece1] px-5 py-1.5 sm:px-6">
              <label htmlFor="quick-send-subject" className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                Subject
              </label>
              <input
                id="quick-send-subject"
                className="min-w-0 flex-1 border-0 bg-transparent px-1 py-2.5 text-[15px] font-medium text-neutral-900 outline-none placeholder:font-normal placeholder:text-neutral-300"
                value={draftReveal.active ? draftSubjectStream.displayed : draft.subject}
                onChange={(event) => setDraft((current) => current ? { ...current, subject: event.target.value } : current)}
                placeholder="Subject"
                maxLength={200}
                disabled={draftReveal.active}
                aria-busy={draftReveal.active}
              />
            </div>

            <div className="relative px-5 py-4 sm:px-6 sm:py-5">
              <label htmlFor="quick-send-body" className="sr-only">Message</label>
              <textarea
                id="quick-send-body"
                ref={bodyRef}
                value={draftReveal.active ? draftBodyStream.displayed : draft.body}
                onChange={(event) => setDraft((current) => current ? { ...current, body: event.target.value } : current)}
                className="block min-h-[420px] w-full resize-y overflow-y-auto border-0 bg-transparent p-0 text-[14.5px] leading-[1.85] text-neutral-800 outline-none focus:ring-0"
                disabled={draftReveal.active}
                aria-busy={draftReveal.active}
              />
              {draftReveal.active && (
                <p className="pointer-events-none absolute right-6 top-2 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#1d7552]" role="status" aria-live="polite">
                  <span className="size-1.5 animate-pulse rounded-full bg-[#26a16e]" aria-hidden="true" />
                  Writing word by word
                </p>
              )}
              {polishing && (
                <div className="absolute inset-0 z-10 grid place-items-center bg-white/85 p-4 backdrop-blur-[3px]">
                  <WritingSheet
                    className="w-full max-w-md"
                    title="Polishing your email"
                    subtitle={polishInstructions.trim()
                      ? "Your requested changes are applied while facts, links and sign-off stay protected."
                      : "Your facts, links and sign-off stay exactly as they are — only the wording improves."}
                    lines={[
                      "Reading your draft closely…",
                      polishInstructions.trim() ? "Applying your requested changes…" : "Polishing tone, flow and clarity…",
                      "Checking facts, links, length and sign-off…"
                    ]}
                    scribbleLines={5}
                  />
                </div>
              )}
            </div>

            {showFollowUp && (
              <div className="mx-5 mb-4 rounded-2xl border border-[#e8e1d4] bg-[#fcfaf5] p-4 sm:mx-6">
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
                  Automatic follow-up · 4 days
                </p>
                <input
                  aria-label="Follow-up subject"
                  className="field-input mt-2"
                  value={draft.followUpSubject}
                  onChange={(event) => setDraft((current) => current ? { ...current, followUpSubject: event.target.value } : current)}
                  maxLength={200}
                />
                <textarea
                  ref={followUpRef}
                  aria-label="Follow-up message"
                  className="field-input mt-2 min-h-[90px] resize-y overflow-y-auto text-[12.5px] leading-6"
                  value={draft.followUpBody}
                  onChange={(event) => setDraft((current) => current ? { ...current, followUpBody: event.target.value } : current)}
                />
                <p className="mt-1.5 text-[10px] leading-4 text-neutral-400">
                  A short human check-in, sent once automatically only if there's no reply. No resume or links.
                </p>
              </div>
            )}

            <div className="border-t border-[#e8e1d4] bg-[#f8f5ee] px-4 py-3 sm:px-6">
              <div className="mb-2.5 flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                <label htmlFor="quick-polish-instructions" className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400">
                  Changes to apply
                </label>
                <input
                  id="quick-polish-instructions"
                  type="text"
                  value={polishInstructions}
                  onChange={(event) => setPolishInstructions(event.target.value)}
                  disabled={polishing || draftReveal.active}
                  maxLength={1000}
                  placeholder="Optional — e.g. shorter intro, focus on backend work, softer ask"
                  className="field-input field-input-sm min-w-0 flex-1 !text-[12px]"
                  aria-describedby="quick-polish-instructions-help"
                />
                <span id="quick-polish-instructions-help" className="sr-only">
                  Describe changes to apply during polish. Leave blank to keep the current structure and only improve wording.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
                  <Sparkles size={12} className="text-[#25a75f]" /> Polish
                </span>
                <BrandSelect
                  className="field-input field-input-sm qs-compose-select"
                  style={{ width: "auto", maxWidth: "100%" }}
                  value={tone}
                  onChange={(next) => setTone(next as Tone)}
                  aria-label="Polish tone"
                  options={toneOptions.map((option) => ({ value: option.id, label: option.label }))}
                  menuMinWidth={184}
                />
                <BrandSelect
                  className="field-input field-input-sm qs-compose-select"
                  style={{ width: "auto", maxWidth: "100%" }}
                  value={length}
                  onChange={(next) => setLength(next as Length)}
                  aria-label="Polish length"
                  options={lengthOptions.map((option) => ({ value: option.id, label: option.label }))}
                  menuMinWidth={196}
                />
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => void handlePolish()}
                  disabled={polishing || draftReveal.active}
                >
                  {polishing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                  {polishing ? "Polishing…" : "Polish"}
                </button>
                {polishSnapshot && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setDraft(polishSnapshot);
                      setPolishSnapshot(null);
                      setNotice("Restored the previous version.");
                    }}
                  >
                    <RotateCcw size={13} /> Undo
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowFollowUp((open) => !open)}
                  aria-expanded={showFollowUp}
                  className="ml-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-medium text-neutral-500 transition hover:bg-white hover:text-neutral-800"
                >
                  Follow-up
                  <ChevronDown size={12} className={showFollowUp ? "rotate-180 transition" : "transition"} />
                </button>
              </div>

              <div className="mt-3 flex flex-col gap-3 border-t border-[#eae4d7] pt-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="max-w-md">
                  {gmailConnected === false ? (
                    <p className="text-[11px] leading-5 text-[#946916]">
                      Gmail isn't connected yet.{" "}
                      <button
                        type="button"
                        onClick={() => navigate("/settings")}
                        className="font-semibold underline underline-offset-2"
                      >
                        Connect Gmail
                      </button>{" "}
                      before sending — your draft stays here.
                    </p>
                  ) : (
                    <p className="text-[11px] leading-5 text-neutral-400">
                      Sent from your connected Gmail as plain text, with your resume attached. Nothing else is added.
                    </p>
                  )}
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <button
                    type="button"
                    className="btn-ghost btn-sm flex-1 sm:flex-none"
                    onClick={() => void handleDraft()}
                    disabled={drafting}
                  >
                    Rewrite
                  </button>
                  <button
                    type="button"
                    className="btn-primary qs-compose-send flex-1 sm:flex-none"
                    onClick={() => setConfirmOpen(true)}
                    disabled={sending}
                  >
                    <Send size={15} /> Send email
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {models.length === 0 && !error && (
          <p className="mt-4 text-[11px] text-[#163a2a]">
            No AI model is configured yet. Add an OpenAI or Gemini key in the server environment to use quick send.
          </p>
        )}
      </section>

      <SendingOverlay
        open={analyzing}
        eyebrow="READING POST"
        statusLabel="Reading"
        icon={Sparkles}
        title="Reading the post"
        subtitle="Pulling out the person, company and email from the text — this can take a moment."
        steps={[
          "Reading the pasted post",
          "Finding the person and company",
          "Verifying the email address",
          "Preparing the details"
        ]}
        stepIntervalMs={1400}
        footnote="Emails and phone numbers are copied exactly from the post — never guessed."
      />

      <WritingOverlay
        open={drafting}
        eyebrow="WRITING DRAFT"
        title={form?.personName ? `Writing ${form.personName}'s email` : "Writing your email"}
        subtitle={`Using the post and your resume${form?.companyName ? ` for ${form.companyName}` : ""} · writing for ${quickPersona.label}.`}
        lines={[
          "Reading the post and your resume…",
          "Finding the strongest overlap and proof of work…",
          `Writing a personal note for ${quickPersona.label}…`,
          "Shaping the ask and your follow-up…"
        ]}
        steps={[
          "Reading the post and your resume",
          "Finding the strongest overlap",
          "Writing a personal note",
          "Checking the details"
        ]}
        footnote="Nothing sends until you review it."
        compose={{
          recipient: {
            name: form?.personName || result?.contact.fullName,
            email: form?.email || result?.contact.email
          },
          company: form?.companyName || result?.company.name,
          roleLabel: form?.hiringRole || quickPersona.label,
          resumeName: resume?.fileName
        }}
      />

      <SendingOverlay
        open={sending}
        eyebrow="SENDING"
        statusLabel="Sending"
        title="Sending your email"
        subtitle={form?.companyName ? `Draft for ${form.companyName}` : undefined}
        rows={[
          ...(recipientLabel ? [{ label: "To", value: recipientLabel }] : []),
          ...(draft?.subject ? [{ label: "Subject", value: draft.subject }] : [])
        ]}
        attachmentName={resume?.fileName ?? null}
        footnote="Sending from your Gmail with your resume attached. Keep this tab open."
      />

      <SendEmailDialog
        open={confirmOpen}
        title={`Send this email to ${form?.personName || form?.email || "this person"}?`}
        description="Review the recipient, subject and message one last time before it leaves."
        recipients={[
          (() => {
            const name = form?.personName || result?.contact.fullName || "";
            const email = form?.email || result?.contact.email || "";
            return name && email ? `${name} <${email}>` : name || email || "Recipient";
          })()
        ]}
        subject={draft?.subject ?? ""}
        body={draft?.body ?? ""}
        senderEmail={gmailEmail}
        resumeFileName={resume?.fileName ?? null}
        resumeAttached={Boolean(resume)}
        followUpNote="Automatic follow-up in 4 days if there's no reply"
        busy={sending}
        onCancel={() => {
          if (!sending) setConfirmOpen(false);
        }}
        onConfirm={() => {
          setConfirmOpen(false);
          void handleSend();
        }}
      />
    </main>
  );
}
