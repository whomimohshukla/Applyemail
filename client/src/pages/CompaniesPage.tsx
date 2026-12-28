import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GmailConnectButton } from "../components/GmailConnectButton.js";
import { Glyph } from "../components/Glyph.js";
import { CompanyLogo } from "../components/CompanyLogo.js";
import { BrandSelect } from "../components/BrandSelect.js";
import { PersonModal, type ContactOutDetails } from "../components/PersonModal.js";
import { SendEmailDialog } from "../components/SendEmailDialog.js";
import { SendingOverlay } from "../components/SendingOverlay.js";
import { WritingSheet } from "../components/StreamingText.js";
import { useWordStream } from "../hooks/useWordStream.js";
import { RECIPIENT_PERSONA_OPTIONS, personaInfoFor } from "../lib/recipient-personas.js";
import { emailsOf, otherEmailsOf } from "../lib/contact-emails.js";
import {
  apolloCompanySearchUrl,
  apolloPeopleSearchUrl,
  contactOutCompanySearchUrl,
  contactOutPersonSearchUrl
} from "../lib/external-search.js";
import { PromptEditor } from "../components/PromptEditor.js";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Ban,
  Bookmark,
  Briefcase,
  Building2,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Expand,
  ExternalLink,
  Eye,
  FileText,
  Link2,
  Mail,
  MapPin,
  Paperclip,
  PenLine,
  Phone,
  RotateCcw,
  Search,
  SearchX,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  User,
  Users,
  Wand2,
  X
} from "lucide-react";
import {
  FacebookIcon,
  GitHubIcon,
  GmailIcon,
  GlobeIcon,
  LinkedInIcon,
  PhoneIcon,
  XIcon,
  YCombinatorIcon
} from "../components/Icons.js";
import { request } from "../lib/api.js";
import { toast } from "../lib/feedback.js";
import type {
  CompanyDetail,
  CompanyLead,
  CompanyLeadStatus,
  EmailDraft,
  EvidenceSource,
  OutreachContact,
  OutreachMessageRecord
} from "../types/research.js";

type StatusFilter = "ALL" | CompanyLeadStatus;
type SortOption = "match" | "recent" | "name";

/** Step 4 composer wizard: 1 recipient → 2 draft/polish → 3 review & send. */
type ComposerStep = 1 | 2 | 3;
type PolishTone = "warm" | "professional" | "concise" | "direct";
type PolishLength = "keep" | "shorter" | "much-shorter";

const polishToneOptions: { id: PolishTone; label: string; caption: string }[] = [
  { id: "warm", label: "Warm", caption: "Friendly & human" },
  { id: "professional", label: "Professional", caption: "Measured, credible" },
  { id: "concise", label: "Concise", caption: "Short & respectful" },
  { id: "direct", label: "Founder-direct", caption: "Plainspoken, clear ask" }
];
const polishLengthOptions: { id: PolishLength; label: string }[] = [
  { id: "keep", label: "Keep length" },
  { id: "shorter", label: "Shorter · −25%" },
  { id: "much-shorter", label: "Much shorter · −40%" }
];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function parseManualEmails(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = [...new Set(raw.split(/[\s,;]+/).map((value) => value.trim().toLowerCase()).filter(Boolean))];
  return {
    valid: tokens.filter((value) => EMAIL_PATTERN.test(value)),
    invalid: tokens.filter((value) => !EMAIL_PATTERN.test(value))
  };
}

function wordCount(text: string) {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}
const statuses: CompanyLeadStatus[] = ["NEW", "WATCHING", "CONTACTED", "DISMISSED"];
const statusNames: Record<CompanyLeadStatus, string> = {
  NEW: "New",
  WATCHING: "Watching",
  CONTACTED: "Contacted",
  DISMISSED: "Dismissed"
};
const statusIcons = {
  NEW: Sparkles,
  WATCHING: Eye,
  CONTACTED: Send,
  DISMISSED: Ban
} as const;

const knownStatuses = new Set<string>(statuses);

function isStatus(value: string): value is CompanyLeadStatus {
  return knownStatuses.has(value);
}

function isStatusFilter(value: string): value is StatusFilter {
  return value === "ALL" || isStatus(value);
}

function statusStyle(status: CompanyLeadStatus) {
  if (status === "WATCHING") return "border-[#efce7e] bg-[#fceecd] text-[#7e6119]";
  if (status === "CONTACTED") return "border-[#f8a496] bg-[#fde0db] text-[#9e200f]";
  if (status === "DISMISSED") return "border-neutral-200 bg-[#f0ece3] text-neutral-500";
  return "border-[#b1eecd] bg-[#e3f8ec] text-[#218a5f]";
}

function statusCardStyle(status: CompanyLeadStatus) {
  if (status === "WATCHING") return "border-[#efce7e] bg-[linear-gradient(145deg,#fffaf0,#fceecd)] text-[#634a0c] ring-[#fcd571]/60";
  if (status === "CONTACTED") return "border-[#f8a496] bg-[linear-gradient(145deg,#fff7f1,#fde0db)] text-[#801d0e] ring-[#f55b43]/30";
  if (status === "DISMISSED") return "border-neutral-200 bg-[linear-gradient(145deg,#faf9f6,#f0ece3)] text-neutral-600 ring-neutral-200/60";
  return "border-[#a0e8c3] bg-[linear-gradient(145deg,#f8fbf4,#dcf6e8)] text-[#0c4d27] ring-[#26a665]/30";
}

function statusAccentBar(status: CompanyLeadStatus) {
  if (status === "WATCHING") return "from-[#f1be40] via-[#e2ae36] to-[#f0c457]";
  if (status === "CONTACTED") return "from-[#f55b43] via-[#d56536] to-[#f77a66]";
  if (status === "DISMISSED") return "from-neutral-300 via-neutral-400 to-neutral-300";
  return "from-[#26a665] via-[#28a470] to-[#7bdead]";
}

function scoreGradient(score: number | null) {
  if (score !== null && score >= 85) return "from-[#1e855b] via-[#28a470] to-[#26a665]";
  if (score !== null && score >= 70) return "from-[#28a470] via-[#26a665] to-[#8de6b8]";
  if (score !== null && score >= 50) return "from-[#d4a22d] via-[#e7b43d] to-[#f4ce71]";
  return "from-[#b8b3a7] via-[#d2cdc1] to-[#e7e3da]";
}

function companyHost(website: string) {
  try {
    return new URL(website).hostname.replace(/^www\./, "");
  } catch {
    return website;
  }
}

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const PEOPLE_FIND_STEPS = [
  "Confirming the company in public sources",
  "Scanning founders, executives & senior team",
  "Verifying work emails",
  "Ranking the best people to contact first"
];

/** Staged loading card shown while people discovery runs after opening a company. */
function PeopleLoadingPanel({ companyName, stage }: { companyName: string; stage: number }) {
  return (
    <div className="surface-shimmer mt-4 rounded-2xl border border-[#b1eecd] bg-[#f4f8f0] p-4 sm:p-5" role="status" aria-live="polite" aria-label={`Finding people at ${companyName}`}>
      <div className="flex items-start gap-3 sm:items-center sm:gap-3.5">
        <span className="relative grid size-11 shrink-0 place-items-center sm:size-12" aria-hidden="true">
          <span className="absolute inset-0 animate-spin rounded-full border-2 border-[#26a665]/25 border-t-[#26a16e]" />
          <span className="grid size-8 place-items-center rounded-full bg-[#26a16e] text-white shadow-sm sm:size-9">
            <Glyph icon={Users} size={16} />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-[13px] font-semibold leading-5 text-neutral-900 sm:text-sm">Finding decision makers at {companyName}</p>
          <p className="mt-0.5 text-[11px] leading-5 text-neutral-500 sm:text-xs">Searching public team pages and profiles, then verifying work emails. This usually takes 20–60 seconds.</p>
        </div>
        <span className="ml-auto hidden shrink-0 rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-[#218a5f] ring-1 ring-inset ring-[#b1eecd] sm:inline-flex" aria-hidden="true">
          {stage + 1} of {PEOPLE_FIND_STEPS.length}
        </span>
      </div>
      <div className="workspace-progress mt-4 h-1.5 rounded-full" aria-hidden="true" />
      <ol className="mt-4 grid gap-2 sm:grid-cols-2">
        {PEOPLE_FIND_STEPS.map((label, index) => {
          const done = index < stage;
          const current = index === stage;
          return (
            <li key={label} className={`flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-medium transition-colors sm:text-xs ${done ? "text-[#1d7552]" : current ? "text-neutral-900" : "text-neutral-400"}`}>
              <span className={`grid size-5 shrink-0 place-items-center rounded-full ${done ? "bg-[#26a16e] text-white" : current ? "border-2 border-[#26a665] border-t-transparent animate-spin" : "border border-neutral-300 bg-white"}`} aria-hidden="true">
                {done && <Glyph icon={Check} size={11} strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1">{label}</span>
              {current && <span className="shrink-0 text-[9px] font-bold tracking-wide text-[#9e200f]">IN PROGRESS</span>}
            </li>
          );
        })}
      </ol>
      <p className="mt-4 text-[11px] leading-5 text-neutral-400">Keep this tab open — the people appear here automatically as soon as the search finishes.</p>
    </div>
  );
}

/** Skeleton person cards matching the real people grid, shown while loading. */
function PeopleSkeletonCards() {
  return (
    <ul className="mt-4 grid gap-3 sm:grid-cols-2" aria-hidden="true">
      {[0, 1, 2, 3].map((item) => (
        <li key={item} className="animate-pulse rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="size-11 shrink-0 rounded-full bg-[#e7e0cf]" />
            <div className="min-w-0 flex-1">
              <div className="h-3.5 w-32 max-w-full rounded bg-[#e7e0cf]" />
              <div className="mt-2 h-3 w-44 max-w-full rounded bg-[#f1ebdd]" />
              <div className="mt-3 h-8 w-full rounded-lg bg-[#f1ebdd]" />
            </div>
          </div>
          <div className="mt-4 flex items-center gap-1.5 border-t border-neutral-100 pt-3">
            <div className="size-7 rounded-md bg-[#f1ebdd]" />
            <div className="size-7 rounded-md bg-[#f1ebdd]" />
            <div className="ml-auto h-8 w-24 rounded-lg bg-[#e3f8ec]" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function sourceLabel(sourceProvider: string) {
  switch (sourceProvider) {
    case "contactout": return "ContactOut";
    case "apollo": return "Apollo";
    case "hunter": return "Hunter";
    case "wellfound": return "Wellfound";
    case "tavily": return "Web search";
    default: {
      if (!sourceProvider) return "Web search";
      const label = sourceProvider.replace(/-/g, " ");
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
  }
}

/**
 * Renders a ContactOut-style outreach line, e.g.
 * "Frontend Engineer at Circuit House Technologies • Bangalore Urban | Wellfound"
 */
function outreachTargetLine(contact: OutreachContact, companyName: string, companyLocation: string | null) {
  const position = contact.position?.trim() ?? "";
  const source = sourceLabel(contact.sourceProvider);
  if (position.includes("•")) {
    const [role, location] = position.split("•");
    const cleanRole = role.trim();
    const cleanLocation = location?.trim();
    if (cleanLocation) return `${cleanRole} • ${cleanLocation} | ${source}`;
    return cleanRole ? `${cleanRole} | ${source}` : source;
  }
  const role = position
    ? position.includes(" at ")
      ? position
      : `${position} at ${companyName}`
    : `Senior engineer at ${companyName}`;
  const location = position.includes(" at ") ? null : companyLocation;
  const segments = [role, location].filter((segment) => Boolean(segment && segment.trim().length > 0));
  return `${segments.join(" • ")} | ${source}`;
}

type ContactOutSource = {
  email?: string | null;
  position?: string | null;
  company?: string | null;
  linkedinUrl?: string | null;
  phoneNumber?: string | null;
  photoUrl?: string | null;
  githubUrl?: string | null;
  twitterUrl?: string | null;
  facebookUrl?: string | null;
  websiteUrl?: string | null;
  location?: string | null;
  confidence?: number | null;
  verified?: boolean | null;
  source?: string | null;
  creditsUsed?: number | null;
  creditsRemaining?: number | null;
  details?: ContactOutDetails | null;
};

type ContactSourceData = {
  evidenceUrl?: string | null;
  reason?: string | null;
  contactOut?: ContactOutSource | null;
};

function getContactSourceData(contact: OutreachContact | null): ContactSourceData | null {
  if (!contact?.sourceData) return null;
  return contact.sourceData as unknown as ContactSourceData;
}

/**
 * Best location to pre-filter a manual Apollo person search with:
 * the person's own known location (ContactOut snapshot, then the
 * "Role • Location" position suffix), falling back to the company's
 * location. Junk values are filtered out inside the search URL builder.
 */
function contactSearchLocation(contact: OutreachContact, companyLocation: string | null): string | null {
  const fromSource = getContactSourceData(contact)?.contactOut?.location?.trim();
  if (fromSource) return fromSource;
  const fromPosition = contact.position?.split("•")[1]?.split("|")[0]?.trim();
  if (fromPosition) return fromPosition;
  return companyLocation;
}

function CompanyEvidence({ evidence }: { evidence: EvidenceSource[] | null }) {
  if (!evidence || evidence.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {evidence.slice(0, 4).map((source) => (
        <a
          key={source.url}
          className="inline-flex min-h-10 max-w-full items-center truncate rounded-md bg-[#f3f2ef] px-2.5 py-1 text-[10px] font-medium text-neutral-600 hover:bg-neutral-200"
          href={source.url}
          target="_blank"
          rel="noreferrer"
        >
          {source.title || "Source"}
        </a>
      ))}
    </div>
  );
}

function contactPhoto(contact: OutreachContact): string | null {
  return getContactSourceData(contact)?.contactOut?.photoUrl ?? null;
}

function ContactAvatar({ contact, size = "md" }: { contact: OutreachContact; size?: "sm" | "md" | "lg" }) {
  const photo = contactPhoto(contact);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photo]);
  const dimension = size === "lg"
    ? "size-14 rounded-[18px] text-[15px] ring-1 ring-black/5"
    : size === "sm" ? "size-9 rounded-xl text-[11px]" : "size-11 rounded-xl text-xs";
  const parts = contact.fullName.trim().split(/\s+/).filter(Boolean);
  const initials = parts.length === 0
    ? "?"
    : parts.length === 1
      ? parts[0].slice(0, 2).toUpperCase()
      : (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  if (photo && !failed) {
    return <img src={photo} alt="" className={`${dimension} shrink-0 border border-neutral-200 object-cover shadow-sm`} referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <span className={`${dimension} grid shrink-0 place-items-center border border-[#b1eecd] bg-[#dff5e9] font-semibold text-[#218a5f]`}>{initials}</span>;
}

export function CompaniesPage({ navigate }: { navigate: (path: string) => void }) {
  const [leads, setLeads] = useState<CompanyLead[]>([]);
  const [query, setQuery] = useState("");
  const [feedQuery, setFeedQuery] = useState("");
  const [showAllFeed, setShowAllFeed] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [sortBy, setSortBy] = useState<SortOption>("match");
  const [page, setPage] = useState(1);
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CompanyDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [discoverNotice, setDiscoverNotice] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [openingLeadId, setOpeningLeadId] = useState<string | null>(null);
  const [peopleStage, setPeopleStage] = useState(0);

  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);
  const [personViewId, setPersonViewId] = useState<string | null>(null);
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [composerEditor, setComposerEditor] = useState<null | "body" | "followUp">(null);
  const [composerError, setComposerError] = useState("");
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<Date | null>(null);
  // True only for the automatic ContactOut lookup (not manual paste /
  // make-primary): drives the full-screen finding loader.
  const [findingAutoLookup, setFindingAutoLookup] = useState(false);
  const [sendNotice, setSendNotice] = useState("");
  const [sendConfirmOpen, setSendConfirmOpen] = useState(false);
  // Explicit ticked-address selection for this person (null = default: all
  // saved addresses ticked). Keyed by contact so switching person resets.
  const [sendEmailSelection, setSendEmailSelection] = useState<{ contactId: string; emails: string[] } | null>(null);
  const [findingEmailId, setFindingEmailId] = useState("");
  const [manualEmail, setManualEmail] = useState("");
  const [manualEmailError, setManualEmailError] = useState("");
  const [savingManualEmail, setSavingManualEmail] = useState(false);
  // Step 4 wizard + polish state
  const [composerStep, setComposerStep] = useState<ComposerStep>(1);
  const [draftView, setDraftView] = useState<"edit" | "preview">("edit");
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [polishTone, setPolishTone] = useState<PolishTone>("warm");
  const [polishLength, setPolishLength] = useState<PolishLength>("keep");
  const [polishInstructions, setPolishInstructions] = useState("");
  const [draftContext, setDraftContext] = useState("");
  const [polishing, setPolishing] = useState(false);
  const [polishError, setPolishError] = useState("");
  const [polishSnapshot, setPolishSnapshot] = useState<EmailDraft | null>(null);
  const [polishNotice, setPolishNotice] = useState("");
  const [draftStage, setDraftStage] = useState(0);
  const [polishStage, setPolishStage] = useState(0);
  const [findingStage, setFindingStage] = useState(0);
  // Role/persona the email is being written for. Empty = auto-detect from
  // the recipient's actual title (server-side detection is the source of truth).
  const [recipientPersonaOverride, setRecipientPersonaOverride] = useState("");
  // Word-by-word reveal when a fresh draft or polish arrives so the email
  // visibly writes itself into the editor instead of popping in.
  const [draftRevealKey, setDraftRevealKey] = useState(0);
  const [draftRevealing, setDraftRevealing] = useState(false);
  const [polishRevealing, setPolishRevealing] = useState(false);
  const [copiedField, setCopiedField] = useState("");
  const [contactOutKey, setContactOutKey] = useState("");
  const [savingContactOutKey, setSavingContactOutKey] = useState(false);
  const [contactOutNotice, setContactOutNotice] = useState("");
  const draftRequest = useRef(0);
  const lastSavedDraftSig = useRef("");
  const draftSnapshotRef = useRef<{ leadId: string; contactId: string; draft: EmailDraft } | null>(null);
  const sendingRef = useRef(false);
  const draftEpoch = useRef(0);
  const pendingDraftSaves = useRef<Set<Promise<void>>>(new Set());
  // Set after a partial multi-address send, when the remaining recipients
  // legitimately need the draft saved even though a SENT copy exists.
  const allowDraftSaveAfterSend = useRef(false);
  const activeLeadRef = useRef<string | null>(null);
  const autoDiscoveryAttempts = useRef<Set<string>>(new Set());
  const restoredContact = useRef(false);
  const companyOverlayRef = useRef<HTMLDivElement | null>(null);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await request<{ leads: CompanyLead[] }>("/research/leads");
      setLeads(result.leads);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load your companies.");
    } finally {
      setLoading(false);
    }
  }, []);

  const openLead = useCallback(async (leadId: string) => {
    flushDraftSave();
    activeLeadRef.current = leadId;
    setOpeningLeadId(leadId);
    restoredContact.current = false;
    setSelectedLeadId(leadId);
    setDetail(null);
    setDetailLoading(true);
    setDetailError("");
    setDiscoverNotice("");
    setSelectedContactId(null);
    setDraft(null);
    allowDraftSaveAfterSend.current = false;
    setComposerError("");
    setSendNotice("");
    setManualEmail("");
    setManualEmailError("");
    setComposerStep(1);
    setPolishSnapshot(null);
    setPolishInstructions(""); setDraftContext("");
    setPolishError("");
    setPolishNotice("");
    try {
      const result = await request<CompanyDetail>(`/research/leads/${encodeURIComponent(leadId)}`);
      if (activeLeadRef.current !== leadId) return;
      setDetail(result);
      // One-click flow: if this company has no people yet, start the
      // people + email discovery immediately instead of making the user ask.
      if (result.contacts.length === 0 && !autoDiscoveryAttempts.current.has(leadId)) {
        autoDiscoveryAttempts.current.add(leadId);
        void discoverPeople(leadId, result.modelId);
      }
    } catch (loadError) {
      if (activeLeadRef.current === leadId) {
        setDetailError(loadError instanceof Error ? loadError.message : "Could not load this company.");
      }
    } finally {
      if (activeLeadRef.current === leadId) {
        setDetailLoading(false);
        setOpeningLeadId(null);
      }
    }
  }, []);

  const openedInitialLead = useRef(false);

  useEffect(() => {
    void loadLeads();
  }, [loadLeads]);

  useEffect(() => {
    if (openedInitialLead.current) return;
    const leadId = new URLSearchParams(window.location.search).get("lead");
    if (!leadId) {
      openedInitialLead.current = true;
      return;
    }
    openedInitialLead.current = true;
    void openLead(leadId);
  }, [openLead]);

  // Coming back from Gmail OAuth: reopen the same person and re-draft.
  useEffect(() => {
    if (restoredContact.current || !detail) return;
    const contactId = new URLSearchParams(window.location.search).get("contact");
    if (!contactId) return;
    const contact = detail.contacts.find((item) => item.id === contactId);
    if (!contact) return;
    restoredContact.current = true;
    selectContact(contact);
  }, [detail]);

  // Staged loading labels: cycle narrative steps while a request is in
  // flight so a long AI/lookup call never looks frozen.
  useEffect(() => {
    if (!drafting) { setDraftStage(0); return; }
    const timer = window.setInterval(() => setDraftStage((s) => Math.min(3, s + 1)), 1100);
    return () => window.clearInterval(timer);
  }, [drafting]);

  useEffect(() => {
    if (!polishing) { setPolishStage(0); return; }
    const timer = window.setInterval(() => setPolishStage((s) => Math.min(2, s + 1)), 1200);
    return () => window.clearInterval(timer);
  }, [polishing]);

  useEffect(() => {
    if (!detailLoading && !discovering) { setPeopleStage(0); return; }
    const timer = window.setInterval(() => setPeopleStage((s) => Math.min(PEOPLE_FIND_STEPS.length - 1, s + 1)), 2600);
    return () => window.clearInterval(timer);
  }, [detailLoading, discovering]);

  useEffect(() => {
    if (!findingEmailId) { setFindingStage(0); return; }
    const timer = window.setInterval(() => setFindingStage((s) => Math.min(2, s + 1)), 1400);
    return () => window.clearInterval(timer);
  }, [findingEmailId]);

  function scrollToComposer() {
    requestAnimationFrame(() => {
      document.getElementById("outreach-composer")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function scrollToPeople() {
    requestAnimationFrame(() => {
      document.getElementById("people-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function closeDetail() {
    flushDraftSave();
    allowDraftSaveAfterSend.current = false;
    activeLeadRef.current = null;
    setSendConfirmOpen(false);
    setSelectedLeadId(null);
    setDetail(null);
    setDetailError("");
    setSelectedContactId(null);
    setDraft(null);
    setManualEmail("");
    setManualEmailError("");
    setComposerStep(1);
    setPolishSnapshot(null);
    setPolishInstructions(""); setDraftContext("");
    setPolishError("");
    setPolishNotice("");
    window.history.replaceState({}, "", "/companies");
    setOpeningLeadId(null);
  }

  // Full-screen company view behaves like a page: lock the list behind it,
  // contain its own scrolling, move focus into it, and restore focus to the
  // card that opened it on close.
  useEffect(() => {
    if (!selectedLeadId) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => companyOverlayRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previous;
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
    };
  }, [selectedLeadId]);

  useEffect(() => {
    if (!selectedLeadId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (personViewId || composerEditor) return;
      closeDetail();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeadId, personViewId, composerEditor]);

  // Feed bookmarks are kept out of the researched company list, metrics and
  // filters. Older payloads (or a stale cache) may omit origin; treat those
  // as researched so nothing disappears unexpectedly.
  const researchedLeads = useMemo(
    () => leads.filter((lead) => lead.origin !== "FEED"),
    [leads]
  );
  const feedLeads = useMemo(
    () => leads.filter((lead) => lead.origin === "FEED"),
    [leads]
  );
  const filteredFeedLeads = useMemo(() => {
    const normalizedQuery = feedQuery.trim().toLowerCase();
    return feedLeads.filter((lead) => {
      if (!normalizedQuery) return true;
      const intel = lead.enrichment ?? null;
      return [
        lead.name,
        lead.industry ?? "",
        lead.location ?? "",
        lead.website ?? "",
        lead.description ?? "",
        intel?.fundingStage ?? "",
        intel?.fundingTotal ?? "",
        intel?.hiringSignals ?? "",
        ...(intel?.technologies ?? []),
        ...(intel?.matchReasons ?? [])
      ].some((value) => value.toLowerCase().includes(normalizedQuery));
    });
  }, [feedLeads, feedQuery]);
  const FEED_PREVIEW_COUNT = 6;
  const visibleFeedLeads = showAllFeed ? filteredFeedLeads : filteredFeedLeads.slice(0, FEED_PREVIEW_COUNT);

  const filteredLeads = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const results = researchedLeads.filter((lead) => {
      const matchesStatus = statusFilter === "ALL" || lead.status === statusFilter;
      const intel = lead.enrichment ?? null;
      const matchesQuery = !normalizedQuery || [
        lead.name,
        lead.industry ?? "",
        lead.location ?? "",
        lead.website ?? "",
        lead.description ?? "",
        lead.fitReason ?? "",
        intel?.fundingStage ?? "",
        intel?.fundingTotal ?? "",
        intel?.ycBatch ?? "",
        intel?.hiringSignals ?? "",
        ...(intel?.technologies ?? []),
        ...(intel?.investors ?? []),
        ...(intel?.matchReasons ?? [])
      ].some((value) => value.toLowerCase().includes(normalizedQuery));
      return matchesStatus && matchesQuery;
    });
    const scoreOf = (lead: CompanyLead) => lead.score ?? -1;
    return results.sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "recent") {
        return new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime()
          || scoreOf(b) - scoreOf(a);
      }
      return scoreOf(b) - scoreOf(a)
        || b.timesFound - a.timesFound
        || a.name.localeCompare(b.name);
    });
  }, [researchedLeads, query, statusFilter, sortBy]);

  const COMPANIES_PER_PAGE = 10;
  const pageCount = Math.max(1, Math.ceil(filteredLeads.length / COMPANIES_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pagedLeads = useMemo(
    () => filteredLeads.slice((currentPage - 1) * COMPANIES_PER_PAGE, currentPage * COMPANIES_PER_PAGE),
    [filteredLeads, currentPage]
  );

  // A new search, status filter or sort starts from the first page again.
  useEffect(() => {
    setPage(1);
  }, [query, statusFilter, sortBy]);

  function goToPage(next: number) {
    setPage(Math.max(1, Math.min(pageCount, next)));
    requestAnimationFrame(() => {
      const list = document.getElementById("companies-list");
      if (!list) return;
      const bar = document.querySelector<HTMLElement>(".company-filter-bar");
      // The list lands below the toolbar once it sticks, so measure from the
      // toolbar's sticky offset rather than wherever it happens to sit now.
      const stickyTop = bar ? Number.parseFloat(getComputedStyle(bar).top) || 0 : 0;
      const offset = bar ? stickyTop + bar.getBoundingClientRect().height + 12 : 84;
      const top = list.getBoundingClientRect().top + window.scrollY - offset;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: Math.max(0, top), behavior: reduceMotion ? "auto" : "smooth" });
    });
  }

  const selectedContact = detail?.contacts.find((contact) => contact.id === selectedContactId) ?? null;

  // Stream the body/subject word-by-word while a fresh draft arrives.
  const bodyStream = useWordStream(draft?.body ?? "", {
    enabled: draftRevealing,
    resetKey: draftRevealKey,
    msPerWord: 8,
    minMsPerWord: 5,
    maxDurationMs: 2000,
    onComplete: () => {
      setDraftRevealing(false);
      setPolishRevealing(false);
    }
  });
  const subjectStream = useWordStream(draft?.subject ?? "", {
    enabled: draftRevealing && !polishing,
    resetKey: draftRevealKey,
    msPerWord: 14,
    minMsPerWord: 8,
    maxDurationMs: 800
  });
  const selectedPersona = selectedContact
    ? personaInfoFor(selectedContact.position, recipientPersonaOverride, selectedContact.recipientPersona)
    : null;
  const contactSourceData = getContactSourceData(selectedContact);
  const contactOutSource = contactSourceData?.contactOut ?? null;

  // --- Composer wizard derived state -------------------------------------
  const composerIndex = detail && selectedContact ? detail.contacts.findIndex((c) => c.id === selectedContact.id) : -1;
  const composerHasEmail = Boolean(selectedContact?.email);
  const composerHasDraft = Boolean(draft && draft.subject.trim() && draft.body.trim());
  const manualParsed = parseManualEmails(manualEmail);
  const draftWords = draft ? wordCount(draft.body) : 0;
  const draftStepsDone: boolean[] = [
    composerHasEmail,
    composerHasDraft,
    false // step 3 completes on send (contact is cleared then)
  ];
  const sidebarEmails = selectedContact
    ? [...new Set([selectedContact.email, ...(selectedContact.emails ?? [])].filter((value): value is string => Boolean(value)))]
    : [];
  // Addresses this send will go to: every saved address by default, or the
  // explicitly ticked subset for this contact.
  const selectedSendEmails = selectedContact
    ? sendEmailSelection?.contactId === selectedContact.id
      ? sidebarEmails.filter((email) => sendEmailSelection.emails.includes(email))
      : [...sidebarEmails]
    : [];
  function toggleSendEmail(email: string) {
    if (!selectedContact) return;
    const next = selectedSendEmails.includes(email)
      ? selectedSendEmails.filter((item) => item !== email)
      : sidebarEmails.filter((item) => item === email || selectedSendEmails.includes(item));
    setSendEmailSelection({ contactId: selectedContact.id, emails: next });
  }
  const findingContact = findingEmailId
    ? detail?.contacts.find((contact) => contact.id === findingEmailId) ?? null
    : null;
  const sidebarSocials = selectedContact
    ? [
        { url: contactOutSource?.linkedinUrl ?? selectedContact.linkedinUrl, label: "LinkedIn", icon: <LinkedInIcon />, hover: "hover:border-[#26a665] hover:bg-[#dff5e9]" },
        { url: contactOutSource?.githubUrl, label: "GitHub", icon: <GitHubIcon />, hover: "hover:border-neutral-300 hover:bg-neutral-50" },
        { url: contactOutSource?.twitterUrl, label: "X", icon: <XIcon />, hover: "hover:border-neutral-300 hover:bg-neutral-50" },
        { url: contactOutSource?.facebookUrl, label: "Facebook", icon: <FacebookIcon />, hover: "hover:border-[#26a665] hover:bg-[#dff5e9]" },
        { url: contactOutSource?.websiteUrl, label: "Website", icon: <span className="text-neutral-600"><GlobeIcon /></span>, hover: "hover:border-neutral-300 hover:bg-neutral-50" }
      ].filter((link) => Boolean(link.url))
    : [];
  const personView = detail?.contacts.find((contact) => contact.id === personViewId) ?? null;
  const personViewSource = getContactSourceData(personView);

  const topOutreachContact = useMemo(() => {
    if (!detail) return null;
    const contacts = [...detail.contacts].sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1));
    return contacts[0] ?? null;
  }, [detail]);
  const detailIntel = detail?.lead.enrichment ?? null;
  const selectedLead = leads.find((lead) => lead.id === selectedLeadId) ?? null;

  async function changeStatus(lead: CompanyLead, status: CompanyLeadStatus) {
    if (lead.status === status) return;
    setError("");
    setNotice("");
    setSavingIds((current) => new Set(current).add(lead.id));
    try {
      const result = await request<{ lead: CompanyLead }>(`/research/leads/${encodeURIComponent(lead.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      setLeads((current) => current.map((item) => item.id === lead.id ? result.lead : item));
      setDetail((current) => current && current.lead.id === lead.id ? { ...current, lead: result.lead } : current);
      setNotice(`${result.lead.name} is now ${statusNames[status].toLowerCase()}.`);
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : "Could not update this company's status.");
    } finally {
      setSavingIds((current) => {
        const updated = new Set(current);
        updated.delete(lead.id);
        return updated;
      });
    }
  }

  async function discoverPeople(leadId: string, modelId: string | null) {
    setDiscovering(true);
    setDetailError("");
    setDiscoverNotice("");
    setContactOutNotice("");
    try {
      const result = await request<CompanyDetail>(`/research/leads/${encodeURIComponent(leadId)}/discover`, {
        method: "POST",
        body: JSON.stringify({ modelId: modelId ?? undefined, maxContacts: 12 })
      });
      if (activeLeadRef.current !== leadId) return;
      setDetail(result);
      setSelectedContactId(null);
      setDraft(null);
      const warning = result.warnings?.length ? ` ${result.warnings.join(" ")}` : "";
      setDiscoverNotice(`Found ${result.discovered ?? result.contacts.length} new people and ${result.emailsFound ?? 0} emails.${warning}`);
    } catch (discoverError) {
      if (activeLeadRef.current === leadId) {
        setDetailError(discoverError instanceof Error ? discoverError.message : "Could not find people for this company.");
      }
    } finally {
      setDiscovering(false);
    }
  }

  async function writeDraft(contact: OutreachContact, options: { openReview?: boolean } = {}) {
    if (!selectedLeadId) return;
    const introContext = draftContext.trim();
    const requestId = draftRequest.current + 1;
    draftRequest.current = requestId;
    setDrafting(true);
    setComposerStep(2);
    setDraftView("edit");
    setComposerError("");
    setPolishError("");
    setPolishNotice("");
    setPolishSnapshot(null);
    setPolishRevealing(false);
    setPolishInstructions(""); setDraftContext("");
    setSendNotice("");
    try {
      const result = await request<{ draft: EmailDraft }>(
        `/research/leads/${encodeURIComponent(selectedLeadId)}/contacts/${encodeURIComponent(contact.id)}/draft`,
        {
          method: "POST",
          body: JSON.stringify({
            contactId: contact.id,
            modelId: detail?.modelId ?? undefined,
            ...(introContext ? { context: introContext } : {}),
            ...(recipientPersonaOverride ? { recipientType: recipientPersonaOverride } : {})
          })
        }
      );
      if (draftRequest.current === requestId) {
        setDraft(result.draft);
        setDraftRevealKey((key) => key + 1);
        setDraftRevealing(true);
        // When the user chose "Send email" (or just found the address),
        // hand the finished draft straight to the Review & send step so the
        // Send email action is visible instead of leaving them on the
        // draft-only surface.
        if (options.openReview && result.draft.subject.trim() && result.draft.body.trim()) {
          setComposerStep(3);
          scrollToComposer();
        }
      }
    } catch (draftError) {
      if (draftRequest.current === requestId) {
        setComposerError(draftError instanceof Error ? draftError.message : "Could not write an email for this contact.");
      }
    } finally {
      if (draftRequest.current === requestId) {
        setDrafting(false);
        // End the finding loader handoff once the draft attempt settles.
        setFindingAutoLookup(false);
      }
    }
  }

  // --- Draft auto-save -----------------------------------------------------
  // Whatever is being written is persisted server-side as this person's
  // DRAFT (debounced while typing, flushed on switch/close/discard), and
  // restored when the person is reopened — writing is never lost.
  function draftSignature(contactId: string, value: EmailDraft) {
    return [contactId, value.subject, value.body, value.followUpSubject ?? "", value.followUpBody ?? ""].join("\u0001");
  }

  function savedDraftFor(contactId: string): OutreachMessageRecord | null {
    return detail?.messages.find((message) =>
      message.contactId === contactId &&
      message.status === "DRAFT" &&
      (message.metadata as Record<string, unknown> | null | undefined)?.directDraft === true
    ) ?? null;
  }

  async function saveDraftNow(leadId: string, contactId: string, snapshot: EmailDraft) {
    // Once a send starts, never write another draft: the send deletes it.
    if (sendingRef.current) return;
    const signature = draftSignature(contactId, snapshot);
    if (lastSavedDraftSig.current === signature) return;
    if (!snapshot.subject.trim() && !snapshot.body.trim()) return;
    const epoch = draftEpoch.current;
    setSavingDraft(true);
    const pending = (async () => {
      try {
        const result = await request<{ draft: OutreachMessageRecord | null }>(
          `/research/leads/${encodeURIComponent(leadId)}/contacts/${encodeURIComponent(contactId)}/draft-save`,
          {
            method: "POST",
            body: JSON.stringify({
              subject: snapshot.subject,
              body: snapshot.body,
              followUpSubject: snapshot.followUpSubject ?? "",
              followUpBody: snapshot.followUpBody ?? "",
              allowAfterRecentSend: allowDraftSaveAfterSend.current
            })
          }
        );
        // A send may have finished while this save was in flight. Ignore the
        // late response so it can't resurrect the draft in the Activity list.
        if (draftEpoch.current !== epoch) return;
        lastSavedDraftSig.current = signature;
        setDraftSavedAt(new Date());
        setDetail((current) => {
          if (!current || current.lead.id !== leadId) return current;
          const contact = current.contacts.find((item) => item.id === contactId);
          const withoutOld = current.messages.filter((message) => {
            const meta = message.metadata as Record<string, unknown> | null | undefined;
            return !(message.contactId === contactId && message.status === "DRAFT" && meta?.directDraft === true);
          });
          if (!result.draft) return { ...current, messages: withoutOld };
          const row: OutreachMessageRecord = {
            ...result.draft,
            contact: result.draft.contact?.id
              ? result.draft.contact
              : { id: contactId, fullName: contact?.fullName ?? "Contact", email: contact?.email ?? null },
            followUps: result.draft.followUps ?? []
          };
          return { ...current, messages: [row, ...withoutOld] };
        });
      } catch {
        // Leave the signature unchanged so the next edit/flush retries.
      } finally {
        if (draftEpoch.current === epoch) setSavingDraft(false);
      }
    })();
    pendingDraftSaves.current.add(pending);
    try {
      await pending;
    } finally {
      pendingDraftSaves.current.delete(pending);
    }
  }

  // Keep a live snapshot for flush-on-close paths (back/close/open-other).
  useEffect(() => {
    draftSnapshotRef.current = draft && selectedContactId && selectedLeadId
      ? { leadId: selectedLeadId, contactId: selectedContactId, draft }
      : null;
  }, [draft, selectedContactId, selectedLeadId]);

  // Debounced auto-save while writing.
  useEffect(() => {
    if (!draft || !selectedContactId || !selectedLeadId || drafting || polishing || sending) return;
    if (!draft.subject.trim() && !draft.body.trim()) return;
    const timer = window.setTimeout(() => {
      void saveDraftNow(selectedLeadId, selectedContactId, draft);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [draft, selectedContactId, selectedLeadId, drafting, polishing, sending]);

  function flushDraftSave() {
    const snapshot = draftSnapshotRef.current;
    if (snapshot) void saveDraftNow(snapshot.leadId, snapshot.contactId, snapshot.draft);
  }

  /** Discarding never loses work: the draft is saved first, then closed. */
  function discardDraft() {
    flushDraftSave();
    allowDraftSaveAfterSend.current = false;
    toast.success("Saved as a draft — reopen this person anytime to continue it.");
    setDraft(null);
    setDraftSavedAt(null);
    lastSavedDraftSig.current = "";
    setSelectedContactId(null);
    setComposerStep(1);
    setPolishSnapshot(null);
    setPolishInstructions(""); setDraftContext("");
    setPolishError("");
    setPolishNotice("");
    setComposerError("");
    setFollowUpOpen(false);
    setRecipientPersonaOverride("");
    setDraftRevealing(false);
    setPolishRevealing(false);
  }

  function selectContact(contact: OutreachContact, options: { scroll?: boolean } = {}) {
    // Switching person must never lose unsaved writing: flush first.
    if (selectedContact && selectedContact.id !== contact.id) flushDraftSave();
    if (!selectedContact || selectedContact.id !== contact.id) {
      allowDraftSaveAfterSend.current = false;
      setSendConfirmOpen(false);
    }
    draftRequest.current += 1;
    setSelectedContactId(contact.id);
    setDrafting(false);
    setFindingAutoLookup(false);
    setComposerError("");
    setSendNotice("");
    setManualEmail("");
    setManualEmailError("");
    setPolishSnapshot(null);
    setPolishInstructions(""); setDraftContext("");
    setPolishError("");
    setPolishNotice("");
    setFollowUpOpen(false);
    setDraftView("edit");
    setRecipientPersonaOverride("");
    setDraftRevealing(false);
    setPolishRevealing(false);
    // Reopening a person (Open draft / Send email / return from Gmail OAuth)
    // always starts from the full saved address list so a stale selection
    // can never leave the Send email action disabled.
    setSendEmailSelection(null);

    const saved = savedDraftFor(contact.id);
    if (saved) {
      // Restore the auto-saved draft instead of overwriting it with a
      // freshly generated one.
      const meta = (saved.metadata ?? {}) as Record<string, unknown>;
      const restored: EmailDraft = {
        subject: saved.subject,
        body: saved.body,
        coverLetter: "",
        followUpSubject: typeof meta.followUpSubject === "string" ? meta.followUpSubject : "",
        followUpBody: typeof meta.followUpBody === "string" ? meta.followUpBody : ""
      };
      setDraft(restored);
      lastSavedDraftSig.current = draftSignature(contact.id, restored);
      setDraftSavedAt(saved.updatedAt ? new Date(saved.updatedAt) : saved.createdAt ? new Date(saved.createdAt) : null);
      // A saved draft opens ready to send: Review & send carries the Send
      // email action, with one click back to Draft & polish to edit.
      setComposerStep(restored.subject.trim() && restored.body.trim() ? 3 : 2);
    } else {
      setDraft(null);
      lastSavedDraftSig.current = "";
      setDraftSavedAt(null);
      setComposerStep(contact.email ? 2 : 1);
      if (contact.email) void writeDraft(contact, { openReview: true });
    }
    if (options.scroll) scrollToComposer();
  }

  /** Step navigation with guards: never land on a step whose input is missing. */
  function goToStep(step: ComposerStep) {
    if (step === 2 && !composerHasEmail) { setComposerStep(1); return; }
    if (step === 3 && !composerHasDraft) { setComposerStep(composerHasEmail ? 2 : 1); return; }
    setComposerStep(step);
  }

  function canGoToStep(step: ComposerStep) {
    if (step === 1) return true;
    if (step === 2) return composerHasEmail;
    return composerHasDraft;
  }

  function selectSiblingContact(direction: 1 | -1) {
    if (!detail || composerIndex < 0) return;
    const next = detail.contacts[composerIndex + direction];
    if (next) selectContact(next);
  }

  async function polishDraft() {
    if (!selectedLeadId || !selectedContact || !draft) return;
    if (!draft.subject.trim() || !draft.body.trim()) {
      setPolishError("Write or generate a draft first, then polish it.");
      return;
    }
    const snapshot = draft;
    const requestedChanges = polishInstructions.trim();
    setPolishing(true);
    setPolishError("");
    setPolishNotice("");
    try {
      const result = await request<{ draft: { subject: string; body: string; followUpSubject: string; followUpBody: string } }>(
        `/research/leads/${encodeURIComponent(selectedLeadId)}/contacts/${encodeURIComponent(selectedContact.id)}/polish`,
        {
          method: "POST",
          body: JSON.stringify({
            subject: draft.subject,
            body: draft.body,
            followUpSubject: draft.followUpSubject,
            followUpBody: draft.followUpBody,
            tone: polishTone,
            length: polishLength,
            instructions: requestedChanges || undefined,
            modelId: detail?.modelId ?? undefined,
            ...(recipientPersonaOverride ? { recipientType: recipientPersonaOverride } : {})
          })
        }
      );
      setPolishSnapshot(snapshot);
      setDraftRevealKey((key) => key + 1);
      setDraftRevealing(true);
      setPolishRevealing(true);
      setDraft((current) => current ? {
        ...current,
        subject: result.draft.subject,
        body: result.draft.body,
        followUpSubject: result.draft.followUpSubject,
        followUpBody: result.draft.followUpBody
      } : current);
      setPolishNotice(
        requestedChanges
          ? "Polished with your requested changes applied. Your previous version is one click away if you prefer it."
          : `Polished in a ${polishToneOptions.find((o) => o.id === polishTone)?.label.toLowerCase() ?? "warm"} tone. Your previous version is one click away if you prefer it.`
      );
      toast.success(
        requestedChanges
          ? "Changes applied — review the polished email, or undo if you prefer your version."
          : "Email polished — review it, or undo if you prefer your version."
      );
    } catch (polishErr) {
      setPolishError(polishErr instanceof Error ? polishErr.message : "Could not polish this email. Your draft is unchanged — try again.");
    } finally {
      setPolishing(false);
    }
  }

  function undoPolish() {
    if (!polishSnapshot) return;
    setDraftRevealKey((key) => key + 1);
    setDraftRevealing(true);
    setDraft(polishSnapshot);
    setPolishSnapshot(null);
    setPolishNotice("Restored your pre-polish version.");
    window.setTimeout(() => setPolishNotice(""), 4000);
  }

  async function findEmail(
    contact: OutreachContact,
    options: { emails?: string[]; primary?: string } = {}
  ) {
    if (!selectedLeadId) return;
    flushDraftSave();
    // Invalidate any draft that belonged to a different person.
    draftRequest.current += 1;
    setDraft(null);
    setDrafting(false);
    setSendNotice("");
    setFindingEmailId(contact.id);
    setSelectedContactId(contact.id);
    scrollToComposer();
    setComposerStep(1);
    setPolishSnapshot(null);
    setPolishInstructions(""); setDraftContext("");
    setPolishError("");
    setPolishNotice("");
    setComposerError("");
    setDiscoverNotice("");
    const isAutoLookup = !options.emails?.length && !options.primary;
    if (isAutoLookup) setFindingAutoLookup(true);
    let handedOffToDraft = false;
    try {
      const result = await request<{ contact: OutreachContact; detail: CompanyDetail }>(
        `/research/leads/${encodeURIComponent(selectedLeadId)}/contacts/${encodeURIComponent(contact.id)}/email`,
        {
          method: "POST",
          body: JSON.stringify({
            ...(options.emails?.length ? { emails: options.emails } : {}),
            ...(options.primary ? { primary: options.primary } : {})
          })
        }
      );
      setDetail(result.detail);
      setDiscoverNotice(
        options.emails?.length
          ? `${options.emails.length} email${options.emails.length === 1 ? "" : "s"} saved for ${result.contact.fullName}.`
          : options.primary
            ? `${result.contact.fullName} will be emailed at ${options.primary}.`
            : `Email found for ${result.contact.fullName}.`
      );
      setSelectedContactId(contact.id);
      // Freshly saved addresses default to all-ticked for the next send.
      setSendEmailSelection(null);
      setDraft(null);
      setManualEmail("");
      setManualEmailError("");
      toast.success(
        options.emails?.length
          ? `${options.emails.length} email${options.emails.length === 1 ? "" : "s"} saved for ${result.contact.fullName}.`
          : `Work email found for ${result.contact.fullName}.`
      );
      if (result.contact.email) { handedOffToDraft = true; void writeDraft(result.contact, { openReview: true }); } else setComposerStep(1);
    } catch (emailError) {
      setComposerError(emailError instanceof Error ? emailError.message : "Could not find an email for this contact.");
    } finally {
      setFindingEmailId("");
      // On success the loader hands over to the drafting phase and is
      // cleared by writeDraft; on any other path it closes here.
      if (!handedOffToDraft) setFindingAutoLookup(false);
    }
  }

  async function copyValue(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      toast.success("Copied to clipboard.");
      window.setTimeout(() => setCopiedField(""), 1500);
    } catch {
      setComposerError("Could not copy to clipboard.");
      toast.error("Could not copy to clipboard.");
    }
  }

  async function saveManualEmail() {
    if (!selectedContact) return;
    const { valid, invalid } = parseManualEmails(manualEmail);
    if (invalid.length > 0) {
      setManualEmailError(`"${invalid[0]}" doesn't look like an email address. Use the format name@company.com${invalid.length > 1 ? ` (${invalid.length} addresses to fix)` : ""}.`);
      return;
    }
    if (valid.length === 0) {
      setManualEmailError("Paste an email address first — for example pritam@conveyd.co.uk. You can add several, separated by commas.");
      return;
    }
    setManualEmailError("");
    setComposerError("");
    setSavingManualEmail(true);
    await findEmail(selectedContact, { emails: valid });
    setSavingManualEmail(false);
  }

  async function saveManualPhone(contact: OutreachContact, phone: string): Promise<boolean> {
    if (!selectedLeadId) return false;
    try {
      const result = await request<{ contact: OutreachContact; detail: CompanyDetail }>(
        `/research/leads/${encodeURIComponent(selectedLeadId)}/contacts/${encodeURIComponent(contact.id)}/phone`,
        {
          method: "POST",
          body: JSON.stringify({ phone })
        }
      );
      setDetail(result.detail);
      toast.success(`Phone saved for ${result.contact.fullName}.`);
      return true;
    } catch (phoneError) {
      toast.error(phoneError instanceof Error ? phoneError.message : "Could not save this phone number.");
      return false;
    }
  }

  async function saveContactOutKey() {
    const key = contactOutKey.trim();
    if (!key) return;
    setSavingContactOutKey(true);
    setContactOutNotice("");
    try {
      await request("/integrations/contactout/key", {
        method: "POST",
        body: JSON.stringify({ apiKey: key })
      });
      setContactOutKey("");
      toast.success("ContactOut key saved.");
      setDetail((current) => current ? { ...current, contactOutConfigured: true } : current);
      if (selectedLeadId && detail) {
        if (discovering) {
          setContactOutNotice("Key saved. When the current people search finishes, click Find more people to fetch work emails.");
        } else {
          setContactOutNotice("ContactOut key saved. Searching for work emails now...");
          void discoverPeople(selectedLeadId, detail.modelId);
        }
      } else {
        setContactOutNotice("ContactOut key saved.");
      }
    } catch (keyError) {
      setContactOutNotice(keyError instanceof Error ? keyError.message : "Could not save the ContactOut key.");
    } finally {
      setSavingContactOutKey(false);
    }
  }

  function requestSendEmail() {
    if (!selectedLeadId || !selectedContact || !draft || sendingRef.current) return;
    if (selectedSendEmails.length === 0) {
      setComposerError("Tick at least one email address on the left to send.");
      return;
    }
    setComposerError("");
    setSendConfirmOpen(true);
  }

  async function sendEmail() {
    if (!selectedLeadId || !selectedContact || !draft) return;
    if (sendingRef.current) return;
    if (selectedSendEmails.length === 0) {
      setComposerError("Tick at least one email address on the left to send to.");
      return;
    }
    const targets = [...selectedSendEmails];
    sendingRef.current = true;
    draftEpoch.current += 1;
    allowDraftSaveAfterSend.current = false;
    setSending(true);
    setSavingDraft(false);
    setComposerError("");
    setSendNotice("");
    try {
      // Let any draft save already in flight finish before sending, so it
      // can't land after the send deletes the draft and recreate it.
      if (pendingDraftSaves.current.size > 0) {
        await Promise.allSettled([...pendingDraftSaves.current]);
      }
      const result = await request<{
        recipients?: Array<{ email: string; status: string; error?: string }>;
      }>(`/research/leads/${encodeURIComponent(selectedLeadId)}/contacts/${encodeURIComponent(selectedContact.id)}/send`, {
        method: "POST",
        body: JSON.stringify({
          subject: draft.subject,
          body: draft.body,
          recipients: targets,
          followUpSubject: draft.followUpSubject,
          followUpBody: draft.followUpBody,
          followUpDays: 4
        })
      });
      const refreshed = await request<CompanyDetail>(`/research/leads/${encodeURIComponent(selectedLeadId)}`);
      setDetail(refreshed);
      setLeads((current) => current.map((item) => item.id === refreshed.lead.id ? refreshed.lead : item));

      const outcomes: Array<{ email: string; status: string; error?: string }> =
        result.recipients ?? targets.map((email) => ({ email, status: "SENT" }));
      const delivered = outcomes.filter((item) => item.status === "SENT" || item.status === "DUPLICATE");
      const failed = outcomes.filter((item) => item.status === "FAILED");

      if (failed.length > 0) {
        // Partial success: keep the draft open with only the failed
        // addresses ticked, so one retry sends just what's missing.
        setSendEmailSelection({ contactId: selectedContact.id, emails: failed.map((item) => item.email) });
        const detailText = failed.map((item) => `${item.email}${item.error ? ` — ${item.error}` : ""}`).join(" · ");
        setComposerError(`Sent to ${delivered.length} of ${targets.length} addresses. Couldn't send to: ${detailText}. The draft is still here — fix those and send again.`);
        toast.error(`Sent to ${delivered.length} of ${targets.length} addresses.`);
        // The send cleared the server draft; persist the retry copy again
        // through the normal auto-save path now that sending is ending.
        allowDraftSaveAfterSend.current = true;
        lastSavedDraftSig.current = "";
        return;
      }

      const duplicateCount = outcomes.filter((item) => item.status === "DUPLICATE").length;
      setSendNotice(
        targets.length > 1
          ? `Email sent to all ${targets.length} addresses for ${selectedContact.fullName}${duplicateCount ? ` (${duplicateCount} already had it)` : ""}. Each gets its own follow-up in 4 days unless they reply.`
          : `Email sent to ${selectedContact.fullName}. A follow-up is scheduled automatically in 4 days unless they reply.`
      );
      toast.success(
        targets.length > 1 ? `Email sent to all ${targets.length} addresses.` : `Email sent to ${selectedContact.fullName}.`,
        { description: "A follow-up is scheduled in 4 days if there's no reply." }
      );
      draftSnapshotRef.current = null;
      lastSavedDraftSig.current = "";
      setDraftSavedAt(null);
      setSelectedContactId(null);
      setDraft(null);
      setComposerStep(1);
      setPolishSnapshot(null);
      setPolishInstructions(""); setDraftContext("");
      setPolishNotice("");
      setPolishError("");
    } catch (sendError) {
      // If the send failed after the server cleared the draft (or before it
      // reached Gmail), make sure the next auto-save persists the copy again.
      lastSavedDraftSig.current = "";
      setComposerError(sendError instanceof Error ? sendError.message : "Could not send this email.");
      toast.error(sendError instanceof Error ? sendError.message : "Could not send this email.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const strongFitCount = researchedLeads.filter((lead) => (lead.score ?? 0) >= 80).length;
  const contactedCount = researchedLeads.filter((lead) => lead.status === "CONTACTED").length;
  const activeFilters = Boolean(query.trim() || statusFilter !== "ALL" || sortBy !== "match");
  const statusFilterCards: Array<{
    key: StatusFilter;
    label: string;
    caption: string;
    icon: typeof Building2;
    count: number;
    accent: string;
    bar: string;
  }> = [
    {
      key: "ALL",
      label: "All researched",
      caption: "Resume-matched list",
      icon: Building2,
      count: researchedLeads.length,
      accent: "border-[#d9d2c2] bg-[linear-gradient(145deg,#ffffff,#f4efe5)] text-[#144a33] ring-[#ecc361]/50",
      bar: "from-[#218a5f] via-[#2aa26a] to-[#26a665]"
    },
    ...statuses.map((status) => ({
      key: status as StatusFilter,
      label: statusNames[status],
      caption: status === "NEW" ? "Not reviewed yet" : status === "WATCHING" ? "Keep an eye on" : status === "CONTACTED" ? "Outreach sent" : "Hidden for now",
      icon: statusIcons[status],
      count: researchedLeads.filter((lead) => lead.status === status).length,
      accent: statusCardStyle(status),
      bar: statusAccentBar(status)
    }))
  ];

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
      <section className="mx-auto w-full max-w-7xl px-6 py-9 max-sm:px-4 max-sm:py-6">
        <div className="company-hero relative overflow-hidden rounded-[30px] border border-[#ddd5c4] p-6 shadow-[0_28px_70px_-48px_rgba(14,65,47,.55)] sm:p-8">
          <div aria-hidden="true" className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-[radial-gradient(circle_at_center,rgba(245,91,67,.2),transparent_64%)]" />
          <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-1/3 size-80 rounded-full bg-[radial-gradient(circle_at_center,rgba(38,166,101,.24),transparent_66%)]" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-40 [background-image:linear-gradient(rgba(33,138,95,.06)_1px,transparent_1px),linear-gradient(90deg,rgba(33,138,95,.06)_1px,transparent_1px)] [background-size:28px_28px]" />
          <div className="relative flex flex-wrap items-end justify-between gap-6">
            <div className="min-w-0 max-w-2xl">
              <p className="eyebrow">Company · people · email · follow-up</p>
              <h1 className="page-title mt-1">Companies &amp; outreach</h1>
              <p className="page-subtitle">Open a company to find its senior people from public sources. On Starter and Pro, get verified work emails, write a personalized email from your resume, send it, and schedule the follow-up — all in one place.</p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#dfd9cc] bg-white/85 px-3 py-1 text-[11px] font-semibold text-[#218a5f] shadow-sm backdrop-blur">
                  <Glyph icon={Building2} size={12} /> {researchedLeads.length} researched {researchedLeads.length === 1 ? "company" : "companies"}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f2ccc4] bg-[#fff8f2]/90 px-3 py-1 text-[11px] font-semibold text-[#9e200f] shadow-sm backdrop-blur">
                  <Glyph icon={Sparkles} size={12} /> {strongFitCount} strong {strongFitCount === 1 ? "fit" : "fits"}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#dfd9cc] bg-white/85 px-3 py-1 text-[11px] font-semibold text-[#5c584c] shadow-sm backdrop-blur">
                  <Glyph icon={Send} size={12} /> {contactedCount} contacted
                </span>
                {feedLeads.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#dfd9cc] bg-[#fffaf0]/90 px-3 py-1 text-[11px] font-semibold text-[#7e6119] shadow-sm backdrop-blur">
                    <Glyph icon={Bookmark} size={12} /> {feedLeads.length} saved from Feed
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate("/workspace")}
              className="btn-primary group max-sm:w-full max-sm:justify-center shadow-[0_18px_38px_-22px_rgba(14,65,47,.85)] transition hover:shadow-[0_24px_44px_-22px_rgba(14,65,47,.9)]"
            >
              <Glyph icon={Search} size={16} />
              Find more companies
              <Glyph icon={ArrowRight} size={15} className="transition-transform duration-200 group-hover:translate-x-0.5" />
            </button>
          </div>
        </div>

        <nav className="mt-5 grid grid-cols-2 gap-2.5 md:grid-cols-4" aria-label="Outreach flow">
          {[
            { number: "01", icon: Search, title: "Search", caption: "Resume + prompt" },
            { number: "02", icon: Building2, title: "Company", caption: "Pick a match" },
            { number: "03", icon: Users, title: "People", caption: "Find emails" },
            { number: "04", icon: Send, title: "Send", caption: "Follow-up scheduled" }
          ].map((item, index) => (
            <div
              key={item.number}
              data-reveal
              style={{ "--reveal-delay": `${index * 70}ms` } as React.CSSProperties}
              className="group relative flex items-center gap-3 overflow-hidden rounded-2xl border border-[#e4ded2] bg-[linear-gradient(145deg,#ffffff,#fbf8f2)] px-3.5 py-3 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-[#90e0b5] hover:shadow-[0_18px_36px_-26px_rgba(14,65,47,.45)] max-sm:flex-col max-sm:items-start max-sm:gap-2 max-sm:px-3 max-sm:py-3"
            >
              <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 origin-top scale-y-0 bg-gradient-to-b from-[#f55b43] to-[#26a665] transition-transform duration-300 group-hover:scale-y-100" />
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#dff5e9] text-[#26a16e] shadow-sm transition-all duration-200 group-hover:scale-105 group-hover:bg-[#26a16e] group-hover:text-white max-sm:size-9">
                <Glyph icon={item.icon} size={17} />
              </span>
              <span className="min-w-0 flex-1 max-sm:w-full max-sm:flex-none">
                <span className="block text-[10px] font-semibold tracking-[.12em] text-neutral-400">{item.number}</span>
                <span className="block break-words text-[13px] font-semibold leading-tight text-neutral-800">{item.title}</span>
                <span className="block break-words text-[11px] leading-tight text-neutral-500 max-sm:mt-0.5 max-sm:text-[10px]">{item.caption}</span>
              </span>
              {index < 3 && <Glyph icon={ArrowRight} size={14} className="hidden shrink-0 text-neutral-300 transition-transform duration-200 group-hover:translate-x-0.5 xl:block" />}
            </div>
          ))}
        </nav>

        <div className="company-status-grid mt-5 grid grid-cols-2 gap-3 xl:grid-cols-5">
          {statusFilterCards.map((card, index) => {
            const StatusIcon = card.icon;
            const isActiveFilter = statusFilter === card.key;
            return (
              <button
                key={card.key}
                type="button"
                data-reveal
                style={{ "--reveal-delay": `${index * 55}ms` } as React.CSSProperties}
                aria-pressed={isActiveFilter}
                aria-label={`${card.label}: ${card.count} companies${isActiveFilter ? ", filter on — activate to clear" : ""}`}
                className={`group relative overflow-hidden rounded-2xl border p-4 text-left shadow-sm ring-1 transition duration-200 hover:-translate-y-0.5 hover:shadow-lg max-sm:p-3.5 ${card.accent} ${isActiveFilter ? "ring-2 ring-[#144a33]/75" : ""}`}
                onClick={() => {
                  if (card.key === "ALL") setStatusFilter("ALL");
                  else setStatusFilter((current) => current === card.key ? "ALL" : card.key);
                }}
              >
                <span className="flex items-start justify-between gap-2">
                  <span className={`grid size-10 place-items-center rounded-xl shadow-sm transition-all duration-200 group-hover:scale-105 ${isActiveFilter ? "bg-[#144a33] text-white" : "bg-white/85 text-neutral-700"}`}>
                    <Glyph icon={StatusIcon} size={17} />
                  </span>
                  {isActiveFilter && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#144a33] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white shadow-sm">
                      <Glyph icon={Check} size={9} strokeWidth={3} /> <span className="max-sm:hidden">Filtering</span>
                    </span>
                  )}
                </span>
                <span className="mt-3 block text-[27px] font-semibold leading-none tracking-tight tabular-nums max-sm:text-[24px]">{card.count}</span>
                <span className="mt-1.5 block break-words text-[13px] font-semibold leading-tight text-neutral-700 max-sm:text-[12px]">{card.label}</span>
                <span className="mt-0.5 block text-[10px] font-medium leading-tight text-neutral-500/80">{card.caption}</span>
                <span className={`mt-3 block h-1 w-9 rounded-full bg-gradient-to-r transition-all duration-300 group-hover:w-16 ${card.bar}`} />
              </button>
            );
          })}
        </div>

        {error && (
          <div className="alert alert-error mt-5" role="alert">
            <p>{error}</p>
            <div className="flex shrink-0 items-center gap-1">
              {leads.length === 0 && (
                <button type="button" className="alert-dismiss" onClick={() => void loadLeads()}>Retry</button>
              )}
              <button type="button" className="alert-dismiss" onClick={() => setError("")}>Dismiss</button>
            </div>
          </div>
        )}
        {notice && <div className="alert alert-success mt-5" role="status"><p>{notice}</p><button type="button" className="alert-dismiss" onClick={() => setNotice("")}>Dismiss</button></div>}

        <div className="company-filter-bar sticky top-[68px] z-30 mt-6 rounded-[22px] border border-[#ddd6c8]/90 bg-[linear-gradient(180deg,rgba(251,248,242,.96),rgba(245,240,230,.92))] p-3.5 shadow-[0_20px_44px_-32px_rgba(14,65,47,.6)] backdrop-blur-xl max-sm:p-3 lg:top-4">
          <div className="flex flex-wrap items-center gap-2.5 max-sm:gap-2">
            <span className="relative min-w-[220px] flex-1 max-sm:min-w-full">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true">
                <Glyph icon={Search} size={17} />
              </span>
              <label className="sr-only" htmlFor="company-search">Search companies</label>
              <input
                id="company-search"
                className="h-12 w-full rounded-2xl border border-[#e4ded2] bg-white pl-10 pr-10 text-sm shadow-[0_8px_18px_-16px_rgba(14,65,47,.5)] outline-none transition placeholder:text-neutral-400 focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15 max-sm:!h-11"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search researched companies"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700"
                >
                  <Glyph icon={X} size={14} />
                </button>
              )}
            </span>
            <span className="relative min-w-0 max-sm:flex-1">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#26a16e]" aria-hidden="true">
                <Glyph icon={SlidersHorizontal} size={15} />
              </span>
              <label className="sr-only" htmlFor="company-status-filter">Filter by status</label>
              <BrandSelect
                id="company-status-filter"
                className="field-input !h-12 w-full !pl-10 sm:w-auto max-sm:!h-11"
                value={statusFilter}
                onChange={(next) => {
                  if (isStatusFilter(next)) setStatusFilter(next);
                }}
                options={[
                  { value: "ALL", label: "All statuses" },
                  ...statuses.map((status) => ({ value: status, label: statusNames[status] }))
                ]}
              />
            </span>
            <span className="relative min-w-0 max-sm:flex-1">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#bb311f]" aria-hidden="true">
                <Glyph icon={ArrowUpDown} size={14} />
              </span>
              <label className="sr-only" htmlFor="company-sort">Sort companies</label>
              <BrandSelect
                id="company-sort"
                className="field-input !h-12 w-full !pl-10 sm:w-auto max-sm:!h-11"
                value={sortBy}
                onChange={(next) => {
                  if (next === "match" || next === "recent" || next === "name") setSortBy(next);
                }}
                options={[
                  { value: "match", label: "Best match" },
                  { value: "recent", label: "Recently seen" },
                  { value: "name", label: "Name A–Z" }
                ]}
              />
            </span>
            <span className="company-filter-count ml-auto text-[13px] font-semibold tabular-nums text-[#268e5a] max-sm:w-full max-sm:text-right max-sm:text-[11px]" aria-live="polite">
              {loading
                ? "Loading your companies…"
                : `Showing ${filteredLeads.length === 0 ? 0 : (currentPage - 1) * COMPANIES_PER_PAGE + 1}–${Math.min(currentPage * COMPANIES_PER_PAGE, filteredLeads.length)} of ${filteredLeads.length} ${filteredLeads.length === 1 ? "company" : "companies"}`}
            </span>
          </div>
          {activeFilters && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[#e7e1d5] pt-3">
              <span className="mr-0.5 text-[10px] font-bold uppercase tracking-[.16em] text-neutral-400">Active</span>
              {query.trim() && (
                <button type="button" onClick={() => setQuery("")} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[#c3eed6] bg-white px-3 py-1 text-[11px] font-semibold text-[#218a5f] shadow-sm transition hover:border-[#26a665] hover:bg-[#f4f8f0]" aria-label={`Clear search ${query.trim()}`}>
                  <Glyph icon={Search} size={11} /> “{query.trim().length > 26 ? `${query.trim().slice(0, 26)}…` : query.trim()}” <Glyph icon={X} size={11} />
                </button>
              )}
              {statusFilter !== "ALL" && (
                <button type="button" onClick={() => setStatusFilter("ALL")} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[#f0cf83] bg-[#fffaf0] px-3 py-1 text-[11px] font-semibold text-[#7e6119] shadow-sm transition hover:border-[#e2ae36] hover:bg-[#fceecd]" aria-label={`Clear status filter ${statusNames[statusFilter]}`}>
                  <Glyph icon={statusIcons[statusFilter]} size={11} /> {statusNames[statusFilter]} <Glyph icon={X} size={11} />
                </button>
              )}
              {sortBy !== "match" && (
                <button type="button" onClick={() => setSortBy("match")} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[#f2ccc4] bg-[#fff8f2] px-3 py-1 text-[11px] font-semibold text-[#9e200f] shadow-sm transition hover:border-[#f55b43] hover:bg-[#fde0db]" aria-label={`Clear sort ${sortBy === "recent" ? "Recently seen" : "Name A–Z"}`}>
                  <Glyph icon={ArrowUpDown} size={11} /> {sortBy === "recent" ? "Recently seen" : "Name A–Z"} <Glyph icon={X} size={11} />
                </button>
              )}
              <button
                type="button"
                onClick={() => { setQuery(""); setStatusFilter("ALL"); setSortBy("match"); }}
                className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold text-neutral-500 transition hover:bg-white hover:text-[#144a33] hover:shadow-sm"
              >
                <Glyph icon={RotateCcw} size={11} /> Clear all
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="mt-4 grid gap-3 lg:grid-cols-2" role="status" aria-busy="true" aria-label="Loading your company list">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="animate-pulse rounded-[20px] border border-[#e2dccf] bg-white p-5 shadow-sm">
                <div className="flex items-start gap-3.5">
                  <div className="size-[76px] shrink-0 rounded-[20px] bg-[#e7e0cf]" />
                  <div className="min-w-0 flex-1">
                    <div className="h-5 w-44 max-w-full rounded bg-[#e7e0cf]" />
                    <div className="mt-2.5 flex gap-1.5">
                      <div className="h-5 w-20 rounded-lg bg-[#f1ebdd]" />
                      <div className="h-5 w-24 rounded-lg bg-[#f1ebdd]" />
                    </div>
                    <div className="mt-2 h-3 w-40 max-w-full rounded bg-[#f1ebdd]" />
                  </div>
                  <div className="h-8 w-16 rounded-xl bg-[#f1ebdd]" />
                </div>
                <div className="mt-4 grid gap-2">
                  <div className="h-11 w-full rounded-xl bg-[#f7f2e9]" />
                  <div className="h-3 w-full rounded bg-[#f1ebdd]" />
                  <div className="h-3 w-11/12 rounded bg-[#f1ebdd]" />
                </div>
                <div className="mt-4 h-10 w-full rounded-xl bg-[#f1ebdd]" />
              </div>
            ))}
          </div>
        ) : error && leads.length === 0 ? null : filteredLeads.length === 0 ? (
          <div className="empty-state mt-5" data-reveal>
            <span className="empty-icon" aria-hidden="true">
              <Glyph icon={SearchX} size={22} />
            </span>
            <h2 className="empty-title">{researchedLeads.length ? "No matching companies" : "Your researched company list is ready"}</h2>
            <p className="empty-copy">
              {researchedLeads.length
                ? "Try another search or status filter."
                : feedLeads.length
                  ? "Run a search from the Research page. Resume-matched companies are saved here, separate from the companies you saved from the Feed."
                  : "Run a search from the Research page. Matches are saved here so you can find people and send outreach."}
            </p>
            {!researchedLeads.length && <button type="button" className="btn-primary btn-sm mt-5 max-sm:w-full max-sm:justify-center" onClick={() => navigate("/workspace")}><Glyph icon={Search} size={15} /> Start company research</button>}
            {researchedLeads.length > 0 && (query.trim() || statusFilter !== "ALL") && (
              <button
                type="button"
                className="btn-ghost btn-sm mt-5 max-sm:w-full max-sm:justify-center"
                onClick={() => { setQuery(""); setStatusFilter("ALL"); }}
              >
                <Glyph icon={X} size={14} /> Clear search &amp; filters
              </button>
            )}
          </div>
        ) : (
          <ul id="companies-list" className="mt-4 grid scroll-mt-20 md:scroll-mt-6 max-sm:scroll-mt-[220px] grid-cols-1 gap-3.5 lg:grid-cols-2">
            {pagedLeads.map((lead, index) => {
              const intel = lead.enrichment ?? null;
              const metaItems = [
                lead.industry ? { icon: Briefcase, label: lead.industry } : null,
                lead.location ? { icon: MapPin, label: lead.location } : null,
                lead.teamSize ? { icon: Users, label: `~${lead.teamSize} people` } : null,
                intel?.foundedYear ? { icon: Calendar, label: `Founded ${intel.foundedYear}` } : null
              ].filter((item): item is { icon: typeof Briefcase; label: string } => Boolean(item));
              const technologies = intel?.technologies ?? [];
              const investors = intel?.investors ?? [];
              const matchReasons = intel?.matchReasons ?? [];
              return (
              <li key={lead.id} data-reveal style={{ "--reveal-delay": `${(index % 4) * 60}ms` } as React.CSSProperties} className="company-card group flex min-w-0 flex-col overflow-hidden">
                <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${statusAccentBar(lead.status)}`} />
                <div className="flex flex-1 flex-col gap-3.5 p-5 pt-6">
                  <div className="flex items-start gap-3.5 max-sm:flex-wrap max-sm:gap-3">
                    <span className="company-logo-shell shrink-0">
                      <CompanyLogo name={lead.name} website={lead.website} logoUrl={intel?.logoUrl ?? null} size="xl" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h2 className="break-words text-[19px] font-semibold leading-tight tracking-[-0.015em] text-neutral-900">{lead.name}</h2>
                        {intel?.ycBatch && <span className="inline-flex items-center gap-1 rounded-full bg-[#d56536] px-1.5 py-0.5 text-[9px] font-bold uppercase text-white shadow-sm"><YCombinatorIcon className="size-2.5 rounded-[2px]" /> YC {intel.ycBatch}</span>}
                        {lead.remoteFriendly === true && <span className="rounded-full border border-[#b1eecd] bg-[#e3f8ec] px-1.5 py-0.5 text-[9px] font-semibold text-[#218a5f]">Remote</span>}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {metaItems.map((item) => (
                          <span key={item.label} className="company-meta-chip inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#ebe5d9] bg-[#faf7f1] px-2 py-1 text-[10px] font-medium leading-none text-[#5c584c]">
                            <Glyph icon={item.icon} size={11} className="text-[#7a7465]" /> {item.label}
                          </span>
                        ))}
                        {metaItems.length === 0 && <span className="text-[11px] text-neutral-400">Company details unverified</span>}
                      </div>
                      {lead.website && (
                        <a className="mt-1 inline-flex min-h-10 max-w-full items-center gap-1.5 text-xs font-medium text-neutral-500 transition hover:text-[#218a5f] hover:underline hover:decoration-[#8fe4b9] hover:underline-offset-4" href={lead.website} target="_blank" rel="noreferrer">
                          <Glyph icon={Link2} size={12} />
                          <span className="truncate">{companyHost(lead.website)}</span>
                          <Glyph icon={ExternalLink} size={10} className="company-card-arrow" />
                        </a>
                      )}
                    </div>
                    <div className="company-card-status flex shrink-0 flex-col items-end gap-1.5 max-sm:order-last max-sm:w-full max-sm:flex-row max-sm:items-center max-sm:justify-between max-sm:gap-3 max-sm:border-t max-sm:border-[#ece6da] max-sm:pt-3">
                      {lead.score !== null && (
                        <span className="flex flex-col items-end gap-1.5 max-sm:flex-row max-sm:items-center max-sm:gap-2.5">
                          <span className="inline-flex items-baseline gap-0.5 rounded-xl border border-[#b1eecd] bg-white/90 px-2.5 py-1 text-sm font-bold tabular-nums text-[#144a33] shadow-sm">
                            {lead.score}<span className="text-[10px] font-medium text-neutral-500">/100</span>
                          </span>
                          <span className="h-1.5 w-16 overflow-hidden rounded-full bg-[#ece7dc]" role="img" aria-label={`Fit score ${lead.score} of 100`}>
                            <span className={`block h-full rounded-full bg-gradient-to-r ${scoreGradient(lead.score)}`} style={{ width: `${Math.max(0, Math.min(100, lead.score))}%` }} />
                          </span>
                        </span>
                      )}
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusStyle(lead.status)}`}>{statusNames[lead.status]}</span>
                    </div>
                  </div>

                  {(intel?.fundingStage || intel?.fundingTotal || intel?.hiringSignals) && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(intel?.fundingStage || intel?.fundingTotal) && (
                        <div className="rounded-xl border border-[#f5e6c2] bg-[linear-gradient(145deg,#fffdf8,#fff8ea)] px-3 py-2">
                          <p className="text-[9px] font-bold uppercase tracking-[.14em] text-[#a78020]">Funding</p>
                          <p className="mt-0.5 text-xs font-semibold leading-snug text-[#634a0c]">{[intel.fundingStage, intel.fundingTotal].filter(Boolean).join(" · ")}</p>
                        </div>
                      )}
                      {intel?.hiringSignals && (
                        <div className="rounded-xl border border-[#f2ccc4] bg-[linear-gradient(145deg,#fffaf6,#fff2e9)] px-3 py-2">
                          <p className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-[.14em] text-[#bb311f]"><Glyph icon={Sparkles} size={10} /> Hiring signal</p>
                          <p className="mt-0.5 line-clamp-2 text-xs font-semibold leading-snug text-[#801d0e]">{intel.hiringSignals}</p>
                        </div>
                      )}
                    </div>
                  )}

                  {lead.description && <p className="line-clamp-2 text-[13px] leading-6 text-neutral-600">{lead.description}</p>}
                  {lead.fitReason && (
                    <p className="rounded-xl border-l-2 border-[#26a665] bg-[#f6f9f2] px-3 py-2 text-[13px] leading-6 text-neutral-600">
                      <span className="font-semibold text-[#0c4d27]">Why it fits: </span>{lead.fitReason}
                    </p>
                  )}
                  {matchReasons.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[9px] font-bold uppercase tracking-[.14em] text-neutral-400">Matches</span>
                      {matchReasons.slice(0, 3).map((reason) => (
                        <span key={reason} className="rounded-full border border-[#b1eecd] bg-[#f4f8f0] px-2 py-0.5 text-[10px] font-semibold text-[#218a5f]">{reason}</span>
                      ))}
                    </div>
                  )}
                  {(technologies.length > 0 || investors.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {technologies.slice(0, 4).map((tech) => (
                        <span key={tech} className="rounded-lg bg-[#f3f0e9] px-2 py-0.5 text-[10px] font-medium text-neutral-600">{tech}</span>
                      ))}
                      {technologies.length > 4 && <span className="rounded-lg bg-[#f3f0e9] px-2 py-0.5 text-[10px] font-medium text-neutral-500">+{technologies.length - 4}</span>}
                      {investors.length > 0 && (
                        <span className="ml-0.5 truncate text-[10px] font-medium text-neutral-500" title={investors.join(", ")}>
                          Backed by {investors.slice(0, 2).join(", ")}{investors.length > 2 ? ` +${investors.length - 2}` : ""}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {intel?.linkedinUrl && <a className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#dff5e9] px-2.5 py-1 text-[10px] font-semibold text-[#218a5f] transition duration-200 hover:-translate-y-px hover:bg-[#cff3e1] hover:shadow-sm" href={intel.linkedinUrl} target="_blank" rel="noreferrer"><LinkedInIcon /> LinkedIn</a>}
                    {intel?.wellfoundUrl && <a className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#dff5e9] px-2.5 py-1 text-[10px] font-semibold text-[#218a5f] transition duration-200 hover:-translate-y-px hover:bg-[#cff3e1] hover:shadow-sm" href={intel.wellfoundUrl} target="_blank" rel="noreferrer"><Glyph icon={Briefcase} size={11} /> Wellfound</a>}
                    {intel?.ycUrl && <a className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#fde0db] px-2.5 py-1 text-[10px] font-semibold text-[#bb311f] transition duration-200 hover:-translate-y-px hover:bg-[#fcd0c8] hover:shadow-sm" href={intel.ycUrl} target="_blank" rel="noreferrer"><YCombinatorIcon className="size-3 rounded-[2px]" /> YC profile</a>}
                    {intel?.careersUrl && <a className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#f2eee6] px-2.5 py-1 text-[10px] font-semibold text-neutral-600 transition duration-200 hover:-translate-y-px hover:bg-[#e9e3d7] hover:shadow-sm" href={intel.careersUrl} target="_blank" rel="noreferrer"><Glyph icon={Briefcase} size={11} /> Careers</a>}
                    {(intel?.jobBoardUrls ?? []).slice(0, 2).map((url) => <a key={url} className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#dff5e9] px-2.5 py-1 text-[10px] font-semibold text-[#218a5f] transition duration-200 hover:-translate-y-px hover:bg-[#cff3e1] hover:shadow-sm" href={url} target="_blank" rel="noreferrer">Open role <Glyph icon={ExternalLink} size={10} /></a>)}
                  </div>
                  <CompanyEvidence evidence={lead.evidence} />
                </div>
                <div className="company-card-footer flex flex-wrap items-center justify-between gap-2 border-t border-[#ece6da] bg-[linear-gradient(180deg,#fdfbf7,#f8f3ea)] px-5 py-3">
                  <span className="relative inline-flex items-center gap-1.5 shrink-0">
                    <BrandSelect
                      aria-label={`Status for ${lead.name}`}
                      className="field-input field-input-sm !w-auto !min-h-9 cursor-pointer font-semibold"
                      value={lead.status}
                      disabled={savingIds.has(lead.id)}
                      onChange={(next) => {
                        if (isStatus(next)) void changeStatus(lead, next);
                      }}
                      options={statuses.map((status) => ({ value: status, label: statusNames[status] }))}
                      menuMinWidth={184}
                    />
                  </span>
                  <button
                    type="button"
                    onClick={() => void openLead(lead.id)}
                    disabled={openingLeadId === lead.id}
                    aria-busy={openingLeadId === lead.id}
                    aria-label={openingLeadId === lead.id ? `Opening ${lead.name}…` : `Find people and email at ${lead.name}`}
                    className="company-card-cta btn-primary btn-sm shadow-[0_10px_24px_-12px_rgba(26,24,19,.7)] transition hover:shadow-[0_16px_32px_-14px_rgba(26,24,19,.75)] active:scale-[.97] max-sm:min-h-11 max-sm:flex-1 max-sm:justify-center"
                  >
                    {openingLeadId === lead.id ? (
                      <>
                        <span className="size-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
                        Opening…
                      </>
                    ) : (
                      <>
                        <Glyph icon={Users} size={14} /> Find people &amp; email <Glyph icon={ArrowRight} size={13} className="company-card-arrow" />
                      </>
                    )}
                  </button>
                </div>
              </li>
              );
            })}
          </ul>
        )}

        {!loading && filteredLeads.length > 0 && pageCount > 1 && (
          <nav className="mt-6 flex flex-wrap items-center justify-center gap-2" aria-label="Company pages">
            <button
              type="button"
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage === 1}
              className="btn-ghost btn-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Glyph icon={ChevronLeft} size={15} /> Previous
            </button>
            {pageCount <= 8 ? (
              Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => (
                <button
                  key={pageNumber}
                  type="button"
                  onClick={() => goToPage(pageNumber)}
                  aria-current={pageNumber === currentPage ? "page" : undefined}
                  className={`${pageNumber === currentPage ? "btn-primary" : "btn-ghost"} btn-sm !min-w-10`}
                >
                  {pageNumber}
                </button>
              ))
            ) : (
              <span className="px-3 text-sm font-medium text-neutral-600">Page {currentPage} of {pageCount}</span>
            )}
            <button
              type="button"
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage === pageCount}
              className="btn-ghost btn-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next <Glyph icon={ChevronRight} size={15} />
            </button>
          </nav>
        )}

        {!loading && feedLeads.length > 0 && (
          <section
            id="saved-from-feed"
            aria-labelledby="saved-from-feed-title"
            className="mt-12 scroll-mt-24 rounded-[28px] border border-[#e4ded2] bg-[linear-gradient(160deg,#fffdf8,#fbf7ee)] p-5 shadow-[0_24px_60px_-46px_rgba(14,65,47,.45)] sm:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#fceecd] text-[#a78020] shadow-sm">
                  <Glyph icon={Bookmark} size={19} />
                </span>
                <div className="min-w-0">
                  <p className="eyebrow">Public Feed bookmarks</p>
                  <h2 id="saved-from-feed-title" className="mt-1 flex flex-wrap items-center gap-2 font-display text-xl font-semibold tracking-[-.03em] text-neutral-900">
                    Saved from Feed
                    <span className="rounded-full border border-[#ecd9a8] bg-white px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[#7e6119]">{feedLeads.length}</span>
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs leading-5 text-neutral-500">
                    Companies you bookmarked from the public Feed. They stay separate from your AI resume-researched companies and never affect fit or outreach stats.
                  </p>
                </div>
              </div>
              <span className="relative w-64 max-sm:w-full">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true">
                  <Glyph icon={Search} size={15} />
                </span>
                <label className="sr-only" htmlFor="feed-company-search">Search saved feed companies</label>
                <input
                  id="feed-company-search"
                  className="h-10 w-full rounded-xl border border-[#e4ded2] bg-white pl-9 pr-9 text-xs shadow-sm outline-none transition placeholder:text-neutral-400 focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15"
                  value={feedQuery}
                  onChange={(event) => {
                    setFeedQuery(event.target.value);
                    setShowAllFeed(false);
                  }}
                  placeholder="Search saved from Feed"
                />
                {feedQuery && (
                  <button
                    type="button"
                    onClick={() => setFeedQuery("")}
                    aria-label="Clear saved from Feed search"
                    className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700"
                  >
                    <Glyph icon={X} size={12} />
                  </button>
                )}
              </span>
            </div>

            {filteredFeedLeads.length === 0 ? (
              <p className="mt-5 rounded-2xl border border-dashed border-[#e4ded2] bg-white/70 px-4 py-6 text-center text-xs text-neutral-500">
                No saved feed companies match “{feedQuery.trim()}”.
              </p>
            ) : (
              <ul className="mt-5 grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
                {visibleFeedLeads.map((lead) => {
                  const intel = lead.enrichment ?? null;
                  return (
                    <li key={lead.id} className="company-card group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-[#e7e1d5] bg-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-lg">
                      <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${statusAccentBar(lead.status)}`} />
                      <div className="flex flex-1 flex-col gap-3 p-4 pt-5">
                        <div className="flex items-start gap-3">
                          <span className="company-logo-shell shrink-0">
                            <CompanyLogo name={lead.name} website={lead.website} logoUrl={intel?.logoUrl ?? null} size="md" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <h3 className="break-words text-[15px] font-semibold leading-tight tracking-[-0.01em] text-neutral-900">{lead.name}</h3>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {lead.industry && (
                                <span className="inline-flex items-center gap-1 rounded-lg border border-[#ebe5d9] bg-[#faf7f1] px-1.5 py-0.5 text-[9px] font-medium text-[#5c584c]">
                                  <Glyph icon={Briefcase} size={10} /> {lead.industry}
                                </span>
                              )}
                              {lead.location && (
                                <span className="inline-flex items-center gap-1 rounded-lg border border-[#ebe5d9] bg-[#faf7f1] px-1.5 py-0.5 text-[9px] font-medium text-[#5c584c]">
                                  <Glyph icon={MapPin} size={10} /> {lead.location}
                                </span>
                              )}
                              {lead.remoteFriendly === true && (
                                <span className="rounded-full border border-[#b1eecd] bg-[#e3f8ec] px-1.5 py-0.5 text-[9px] font-semibold text-[#218a5f]">Remote</span>
                              )}
                            </div>
                          </div>
                          <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusStyle(lead.status)}`}>{statusNames[lead.status]}</span>
                        </div>
                        {lead.description && <p className="line-clamp-2 text-[12px] leading-5 text-neutral-600">{lead.description}</p>}
                        {lead.website && (
                          <a className="inline-flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 transition hover:text-[#218a5f] hover:underline hover:decoration-[#8fe4b9] hover:underline-offset-4" href={lead.website} target="_blank" rel="noreferrer">
                            <Glyph icon={Link2} size={11} />
                            <span className="truncate">{companyHost(lead.website)}</span>
                            <Glyph icon={ExternalLink} size={9} className="company-card-arrow" />
                          </a>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ece6da] bg-[linear-gradient(180deg,#fdfbf7,#f8f3ea)] px-4 py-2.5">
                        <BrandSelect
                          aria-label={`Status for ${lead.name}`}
                          className="field-input field-input-sm !w-auto !min-h-9 cursor-pointer font-semibold"
                          value={lead.status}
                          disabled={savingIds.has(lead.id)}
                          onChange={(next) => {
                            if (isStatus(next)) void changeStatus(lead, next);
                          }}
                          options={statuses.map((status) => ({ value: status, label: statusNames[status] }))}
                          menuMinWidth={184}
                        />
                        <button
                          type="button"
                          onClick={() => void openLead(lead.id)}
                          disabled={openingLeadId === lead.id}
                          aria-busy={openingLeadId === lead.id}
                          aria-label={openingLeadId === lead.id ? `Opening ${lead.name}…` : `Find people and email at ${lead.name}`}
                          className="btn-primary btn-sm shadow-[0_10px_24px_-12px_rgba(26,24,19,.7)] transition active:scale-[.97]"
                        >
                          {openingLeadId === lead.id ? (
                            <>
                              <span className="size-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
                              Opening…
                            </>
                          ) : (
                            <>
                              <Glyph icon={Users} size={13} /> Find people &amp; email <Glyph icon={ArrowRight} size={12} className="company-card-arrow" />
                            </>
                          )}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {filteredFeedLeads.length > FEED_PREVIEW_COUNT && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  onClick={() => setShowAllFeed((current) => !current)}
                  className="btn-ghost btn-sm"
                >
                  {showAllFeed ? "Show fewer" : `Show all ${filteredFeedLeads.length}`}
                </button>
              </div>
            )}
          </section>
        )}
      </section>

      {selectedLeadId && createPortal(
        <div
          ref={companyOverlayRef}
          tabIndex={-1}
          className="company-overlay fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-[#f4f0e8] outline-none"
          role="dialog"
          aria-modal="true"
          aria-label="Company details and outreach"
        >
          <div className="company-page-enter min-h-full">
            <header className="sticky top-0 z-20 border-b border-neutral-200/80 bg-[#f4f0e8]/92 backdrop-blur-xl">
              <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                <button
                  type="button"
                  onClick={closeDetail}
                  className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3 text-xs font-semibold text-neutral-700 shadow-sm transition hover:-translate-x-0.5 hover:border-[#26a665] hover:text-[#218a5f] active:scale-95"
                >
                  <Glyph icon={ArrowLeft} size={14} /> <span className="max-sm:hidden">Back to companies</span>
                </button>
                <div className="hidden h-7 w-px bg-neutral-200 sm:block" />
                <CompanyLogo name={detail?.lead.name ?? selectedLead?.name ?? "Company"} website={detail?.lead.website ?? selectedLead?.website ?? null} logoUrl={detail?.lead.enrichment?.logoUrl ?? selectedLead?.enrichment?.logoUrl ?? null} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate font-display text-lg font-semibold tracking-[-.035em]">{detail?.lead.name ?? selectedLead?.name ?? "Loading company…"}</h2>
                    {detail && detail.lead.score !== null && (
                      <span className="rounded-md border border-[#b1eecd] bg-white px-2 py-0.5 text-[11px] font-bold text-neutral-800 max-sm:hidden">{detail.lead.score}<span className="font-medium text-neutral-500"> /100 fit</span></span>
                    )}
                    {detail?.lead.origin === "FEED" && (
                      <span className="hidden items-center gap-1 rounded-full border border-[#ecd9a8] bg-[#fffaf0] px-2 py-0.5 text-[10px] font-medium text-[#7e6119] sm:inline-flex">
                        <Glyph icon={Bookmark} size={10} /> Saved from Feed
                      </span>
                    )}
                    {detail && (
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium max-sm:hidden ${statusStyle(detail.lead.status)}`}>{statusNames[detail.lead.status]}</span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-neutral-500">
                    {detail
                      ? [detail.lead.industry, detail.lead.location, detail.lead.website ? companyHost(detail.lead.website) : ""].filter(Boolean).join(" · ") || "Company research & outreach"
                      : selectedLead
                        ? [selectedLead.industry, selectedLead.location, selectedLead.website ? companyHost(selectedLead.website) : ""].filter(Boolean).join(" · ") || "Loading people & work emails…"
                        : "Loading company details and people…"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeDetail}
                  className="grid size-10 shrink-0 place-items-center rounded-xl border border-neutral-200 bg-white text-neutral-500 shadow-sm transition hover:rotate-90 hover:text-neutral-900"
                  aria-label="Close company"
                >
                  <Glyph icon={X} size={18} />
                </button>
              </div>
            </header>

            <div className="mx-auto grid w-full max-w-5xl grid-cols-[minmax(0,1fr)] gap-5 px-4 py-5 sm:px-6 sm:py-7">
              {detailLoading ? (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-5" role="status" aria-busy="true" aria-live="polite" aria-label={`Loading ${selectedLead?.name ?? "company"} and its people`}>
                  <PeopleLoadingPanel companyName={detail?.lead.name ?? selectedLead?.name ?? "this company"} stage={peopleStage} />

                  <div className="company-panel-in min-w-0 overflow-hidden rounded-3xl border border-neutral-200 bg-white shadow-sm">
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-100 bg-[#fcf9f4] p-5 sm:p-6">
                      <div className="min-w-0 flex-1">
                        <div className="h-2.5 w-24 animate-pulse rounded bg-[#e7e0cf]" aria-hidden="true" />
                        <div className="mt-3 h-7 w-56 max-w-full animate-pulse rounded-lg bg-[#e7e0cf]" aria-hidden="true" />
                        <div className="mt-2.5 h-3 w-72 max-w-full animate-pulse rounded bg-[#f1ebdd]" aria-hidden="true" />
                      </div>
                      <div className="flex gap-2" aria-hidden="true">
                        <div className="h-6 w-20 animate-pulse rounded-full bg-[#e7e0cf]" />
                        <div className="h-6 w-24 animate-pulse rounded-full bg-[#f1ebdd]" />
                      </div>
                    </div>
                    <div className="grid gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" aria-hidden="true">
                      <div className="grid gap-2.5 content-start">
                        <div className="h-3.5 w-full animate-pulse rounded bg-[#f1ebdd]" />
                        <div className="h-3.5 w-11/12 animate-pulse rounded bg-[#f1ebdd]" />
                        <div className="h-3.5 w-3/4 animate-pulse rounded bg-[#f1ebdd]" />
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <div className="h-6 w-28 animate-pulse rounded-full bg-[#e3f8ec]" />
                          <div className="h-6 w-24 animate-pulse rounded-full bg-[#e3f8ec]" />
                          <div className="h-6 w-32 animate-pulse rounded-full bg-[#e3f8ec]" />
                        </div>
                        <div className="mt-2 h-16 w-full animate-pulse rounded-xl bg-[#fceecd]" />
                      </div>
                      <div className="rounded-2xl border border-neutral-200 bg-[#fcf9f4] p-4">
                        <div className="h-2.5 w-20 animate-pulse rounded bg-[#e7e0cf]" />
                        <div className="mt-3 grid gap-2.5">
                          {[0, 1, 2, 3].map((row) => (
                            <div key={row} className="flex items-center justify-between gap-3">
                              <div className="h-3 w-16 animate-pulse rounded bg-[#f1ebdd]" />
                              <div className="h-3 w-24 animate-pulse rounded bg-[#e7e0cf]" />
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between" aria-hidden="true">
                      <div className="min-w-0">
                        <div className="h-2.5 w-16 animate-pulse rounded bg-[#e7e0cf]" />
                        <div className="mt-2.5 h-6 w-52 max-w-full animate-pulse rounded-lg bg-[#e7e0cf]" />
                        <div className="mt-2 h-3 w-80 max-w-full animate-pulse rounded bg-[#f1ebdd]" />
                      </div>
                      <div className="h-11 w-full shrink-0 animate-pulse rounded-xl bg-[#e7e0cf] sm:w-40" />
                    </div>
                    <PeopleSkeletonCards />
                  </section>
                </div>
              ) : detailError && !detail ? (
                <div className="alert alert-error" role="alert">{detailError}</div>
              ) : detail ? (
                <>
                  {sendNotice && (
                    <div className="alert alert-success" role="status">
                      {sendNotice}
                    </div>
                  )}
                  <section className="company-panel-in min-w-0 overflow-hidden rounded-3xl border border-neutral-200 bg-white shadow-sm">
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-100 bg-[#fcf9f4] p-5 sm:p-6">
                      <div className="min-w-0">
                        <p className="eyebrow">Company profile</p>
                        <h2 className="mt-1.5 font-display text-2xl font-semibold tracking-[-.045em] text-neutral-900">{detail.lead.name}</h2>
                        <p className="mt-1 text-xs text-neutral-500">
                          {[
                            detail.lead.industry,
                            detail.lead.location,
                            detail.lead.teamSize ? `~${detail.lead.teamSize} people` : "",
                            detail.lead.remoteFriendly === true ? "Remote friendly" : ""
                          ].filter(Boolean).join(" · ") || "Company details are still being verified"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {detail.lead.origin === "FEED" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[#ecd9a8] bg-[#fffaf0] px-2.5 py-1 text-[10px] font-medium text-[#7e6119]">
                            <Glyph icon={Bookmark} size={10} /> Saved from Feed
                          </span>
                        )}
                        <span className={`rounded-full border px-2.5 py-1 text-[10px] font-medium ${statusStyle(detail.lead.status)}`}>{statusNames[detail.lead.status]}</span>
                        {detail.lead.score !== null && <span className="rounded-full border border-[#b1eecd] bg-white px-2.5 py-1 text-[11px] font-bold text-neutral-800">{detail.lead.score}<span className="font-medium text-neutral-500"> /100 fit</span></span>}
                        {detail.lead.website && (
                          <a href={detail.lead.website} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3 text-xs font-semibold text-neutral-700 shadow-sm transition hover:-translate-y-0.5 hover:border-[#26a665] hover:text-[#218a5f]">
                            Website <Glyph icon={ExternalLink} size={12} />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="grid gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                      <div className="min-w-0">
                        {detail.lead.description && <p className="text-sm leading-6 text-neutral-700">{detail.lead.description}</p>}
                        {detail.lead.fitReason && <p className="mt-3 text-sm leading-6 text-neutral-600"><span className="font-semibold text-neutral-800">Why it fits: </span>{detail.lead.fitReason}</p>}
                        {detailIntel?.matchReasons && detailIntel.matchReasons.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {detailIntel.matchReasons.slice(0, 6).map((reason) => (
                              <span key={reason} className="rounded-full bg-[#f2f4ec] px-2.5 py-1 text-[10px] font-medium text-[#248961]">{reason}</span>
                            ))}
                          </div>
                        )}
                        {detailIntel?.hiringSignals && (
                          <p className="mt-3 rounded-xl border border-[#efce7e] bg-[#fceecd] px-3 py-2 text-xs leading-5 text-[#7e6119]"><span className="font-semibold">Hiring signal: </span>{detailIntel.hiringSignals}</p>
                        )}
                        {topOutreachContact && (
                          <p className="mt-3 text-sm leading-5 text-neutral-600">{outreachTargetLine(topOutreachContact, detail.lead.name, detail.lead.location)}</p>
                        )}
                        {detail.prompt && <p className="mt-3 rounded-xl bg-[#f7f6f3] px-3 py-2 text-[11px] leading-5 text-neutral-500"><span className="font-semibold text-neutral-600">Your search intent: </span>{detail.prompt}</p>}
                        <div className="mt-3">
                          <p className="font-mono text-[9px] font-medium tracking-[.14em] text-neutral-500">SOURCES</p>
                          <CompanyEvidence evidence={detail.lead.evidence} />
                        </div>
                      </div>

                      <div className="grid min-w-0 gap-3 content-start">
                        <div className="rounded-2xl border border-neutral-200 bg-[#fcf9f4] p-4">
                          <p className="flex items-center gap-1.5 font-mono text-[9px] font-semibold tracking-[.14em] text-neutral-500"><Glyph icon={Building2} size={12} /> SNAPSHOT</p>
                          <dl className="mt-2.5 grid gap-2 text-[11px]">
                            {[
                              ["Industry", detail.lead.industry],
                              ["Location", detail.lead.location],
                              ["Team size", detail.lead.teamSize ? `~${detail.lead.teamSize} people` : null],
                              ["Stage", detailIntel?.fundingStage],
                              ["Raised", detailIntel?.fundingTotal],
                              ["Y Combinator", detailIntel?.ycBatch ? `YC ${detailIntel.ycBatch}` : null],
                              ["Found", detail.lead.origin === "FEED"
                                ? "Saved from Feed"
                                : detail.lead.timesFound > 1 ? `${detail.lead.timesFound}× across searches` : "First search"]
                            ].filter(([, value]) => Boolean(value)).map(([label, value]) => (
                              <div key={label as string} className="flex items-start justify-between gap-3">
                                <dt className="text-neutral-500">{label}</dt>
                                <dd className="min-w-0 text-right font-medium text-neutral-800">{value}</dd>
                              </div>
                            ))}
                          </dl>
                          {detailIntel?.investors && detailIntel.investors.length > 0 && (
                            <p className="mt-3 border-t border-neutral-200 pt-2 text-[11px] leading-5 text-neutral-600"><span className="font-semibold text-neutral-800">Investors: </span>{detailIntel.investors.join(", ")}</p>
                          )}
                        </div>

                        {([
                          { label: "Website", url: detail.lead.website },
                          { label: "LinkedIn", url: detailIntel?.linkedinUrl },
                          { label: "Wellfound", url: detailIntel?.wellfoundUrl },
                          { label: "Y Combinator", url: detailIntel?.ycUrl },
                          { label: "Careers", url: detailIntel?.careersUrl },
                          ...(detailIntel?.jobBoardUrls ?? []).map((url) => ({ label: "Open role", url }))
                        ].filter((link) => Boolean(link.url))).length > 0 && (
                          <div className="rounded-2xl border border-neutral-200 bg-white p-4">
                            <p className="flex items-center gap-1.5 font-mono text-[9px] font-semibold tracking-[.14em] text-neutral-500"><Glyph icon={Link2} size={12} /> LINKS</p>
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {([
                                { label: "Website", url: detail.lead.website },
                                { label: "LinkedIn", url: detailIntel?.linkedinUrl },
                                { label: "Wellfound", url: detailIntel?.wellfoundUrl },
                                { label: "Y Combinator", url: detailIntel?.ycUrl },
                                { label: "Careers", url: detailIntel?.careersUrl },
                                ...(detailIntel?.jobBoardUrls ?? []).map((url) => ({ label: "Open role", url }))
                              ].filter((link) => Boolean(link.url))).map((link) => (
                                <a key={`${link.label}-${link.url}`} href={link.url!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-[#f2eee6] px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 transition hover:bg-[#dcf1e4] hover:text-[#218a5f]">
                                  {link.label} <Glyph icon={ExternalLink} size={10} />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}

                        {detailIntel?.founders && detailIntel.founders.length > 0 && (
                          <div className="rounded-2xl border border-neutral-200 bg-white p-4">
                            <p className="flex items-center gap-1.5 font-mono text-[9px] font-semibold tracking-[.14em] text-neutral-500"><Glyph icon={Users} size={12} /> FOUNDERS &amp; LEADERSHIP</p>
                            <ul className="mt-2.5 grid gap-2">
                              {detailIntel.founders.slice(0, 6).map((founder) => (
                                <li key={`${founder.name}-${founder.role}`} className="flex items-center gap-2">
                                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[#dff5e9] text-[10px] font-bold text-[#218a5f]">
                                    {founder.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}
                                  </span>
                                  <span className="min-w-0">
                                    <span className="block truncate text-[11px] font-semibold text-neutral-800">{founder.name}</span>
                                    <span className="block truncate text-[10px] text-neutral-500">{founder.role || "Founder"}</span>
                                  </span>
                                  {founder.linkedinUrl && (
                                    <a className="ml-auto shrink-0 rounded p-0.5 transition hover:opacity-80" href={founder.linkedinUrl} target="_blank" rel="noreferrer" aria-label={`Open ${founder.name} on LinkedIn`}>
                                      <LinkedInIcon />
                                    </a>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-[#fcf9f4] px-4 py-3 text-[11px] text-neutral-500">
                          <span className="inline-flex items-center gap-1.5"><Glyph icon={Calendar} size={12} /> First seen</span>
                          <span className="font-medium text-neutral-700">{formatDate(detail.lead.firstSeenAt) || "—"}</span>
                        </div>
                      </div>
                    </div>
                  </section>

                  <section id="people-section" aria-busy={discovering || undefined} className="min-w-0 scroll-mt-20 md:scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
                      <div className="min-w-0 sm:flex-1">
                        <p className="font-mono text-[9px] font-medium tracking-[.14em] text-neutral-500">STEP 3</p>
                        <h3 className="mt-1 text-xl font-semibold tracking-[-0.02em]">People &amp; work emails</h3>
                        <p className="mt-1 text-xs leading-5 text-neutral-500">A research agent finds founders, executives, senior team members, relevant role matches, recruiters and hiring managers from company team pages, public web results and LinkedIn. Starter and Pro then use ContactOut to resolve verified work emails.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => selectedLeadId && void discoverPeople(selectedLeadId, detail?.modelId ?? null)}
                        disabled={discovering}
                        aria-busy={discovering}
                        className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#1a1813] px-4 text-xs font-semibold text-white shadow-[0_10px_24px_-12px_rgba(26,24,19,.7)] transition hover:-translate-y-0.5 hover:bg-[#111009] hover:shadow-[0_16px_32px_-14px_rgba(26,24,19,.75)] active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-60 max-sm:w-full"
                      >
                        {discovering ? (
                          <>
                            <span className="size-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
                            Finding people…
                          </>
                        ) : (
                          <>
                            <Glyph icon={detail.contacts.length > 0 ? Search : Users} size={14} />
                            {detail.contacts.length > 0 ? "Find more people" : "Find decision makers"}
                          </>
                        )}
                      </button>
                    </div>

                    {!detail.contactOutConfigured && detail.premium && (
                      <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-[11px] leading-5 text-amber-900">
                        <p className="font-semibold">Add ContactOut to fetch work emails</p>
                        <p className="mt-1">People and LinkedIn profiles are still found without it. Paste your ContactOut API key here to turn on email lookup without leaving this flow. Sandbox/demo keys only return sample data.</p>
                        <form
                          className="mt-2 flex flex-wrap items-center gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveContactOutKey();
                          }}
                        >
                          <input
                            type="password"
                            value={contactOutKey}
                            onChange={(event) => setContactOutKey(event.target.value)}
                            placeholder="ContactOut API key"
                            className="h-9 min-w-52 flex-1 rounded-lg border border-amber-300 bg-white px-3 text-xs outline-none focus:border-amber-500 focus:ring-4 focus:ring-amber-100"
                            autoComplete="off"
                          />
                          <button
                            type="submit"
                            disabled={savingContactOutKey || !contactOutKey.trim()}
                            className="inline-flex min-h-9 items-center rounded-lg bg-amber-700 px-3 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                          >
                            {savingContactOutKey ? "Saving..." : "Save key"}
                          </button>
                        </form>
                        {contactOutNotice && <p className="mt-2 font-medium">{contactOutNotice}</p>}
                      </div>
                    )}
                    {!detail.premium && detail.contactOutConfigured && !detail.contactOutSandbox && contactOutNotice && (
                      <div className="alert alert-success mt-3" role="status">{contactOutNotice}</div>
                    )}
                    {!detail.premium && (
                      <>
                        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-[11px] leading-5 text-amber-900">
                          <p className="font-semibold">Starter or Pro required for email lookups</p>
                          <p className="mt-1">Upgrade to unlock verified work emails, phone numbers, and sending.</p>
                          <button
                            type="button"
                            onClick={() => navigate("/billing")}
                            className="inline-flex min-h-9 items-center rounded-lg bg-amber-700 px-3 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                          >
                            Upgrade now
                          </button>
                        </div>
                        <form
                          className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-[11px] leading-5 text-amber-900"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveContactOutKey();
                          }}
                        >
                          <p className="font-semibold text-xs text-amber-900 mt-1">Even with an API key, email lookups need Starter or Pro.</p>
                          <input
                            type="password"
                            value={contactOutKey}
                            onChange={(event) => setContactOutKey(event.target.value)}
                            placeholder="ContactOut API key"
                            className="h-9 min-w-52 flex-1 rounded-lg border border-amber-300 bg-white px-3 text-xs outline-none focus:border-amber-500 focus:ring-4 focus:ring-amber-100"
                            autoComplete="off"
                          />
                          <button
                            type="submit"
                            disabled={!contactOutKey.trim()}
                            className="inline-flex min-h-9 items-center rounded-lg bg-amber-700 px-3 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                          >
                            Save key
                          </button>
                        </form>
                      </>
                    )}
                    {detail.premium && detail.contactOutConfigured && !detail.contactOutSandbox && contactOutNotice && (
                      <div className="alert alert-success mt-3" role="status">{contactOutNotice}</div>
                    )}
                    {discoverNotice && <div className="alert alert-success mt-3" role="status">{discoverNotice}</div>}
                    {detailError && detail && <div className="alert alert-error mt-3" role="alert">{detailError}</div>}

                    {discovering && <PeopleLoadingPanel companyName={detail.lead.name} stage={peopleStage} />}

                    {detail.contacts.length === 0 && discovering ? (
                      <PeopleSkeletonCards />
                    ) : detail.contacts.length === 0 ? (
                      <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-[#fffdfa] px-4 py-6 text-center">
                        <p className="text-xs leading-5 text-neutral-500">
                          No people found yet. Select “Find decision makers” to search public team pages and LinkedIn profiles.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                          <span className="text-[11px] text-neutral-500">Or search manually:</span>
                          <a href={contactOutCompanySearchUrl(detail.lead.name)} target="_blank" rel="noreferrer" title={`Search ${detail.lead.name} on ContactOut without a location filter`} className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 ring-1 ring-inset ring-neutral-200 transition hover:ring-[#26a665]">
                            ContactOut · {detail.lead.name} <Glyph icon={ExternalLink} size={10} />
                          </a>
                          <a href={apolloCompanySearchUrl(detail.lead.name, detail.lead.location)} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 ring-1 ring-inset ring-neutral-200 transition hover:ring-[#26a665]">
                            Apollo · {detail.lead.name} <Glyph icon={ExternalLink} size={10} />
                          </a>
                        </div>
                      </div>
                    ) : (
                      <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                        {detail.contacts.map((contact, index) => {
                          const social = getContactSourceData(contact)?.contactOut;
                          const contactEmails = emailsOf(contact);
                          const selectableEmails = otherEmailsOf(contact);
                          const hasEmail = Boolean(contact.email);
                          return (
                            <li
                              key={contact.id}
                              data-reveal
                              className={`group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-white shadow-sm transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:shadow-lg ${
                                hasEmail ? "border-[#b1eecd]" : "border-neutral-200"
                              } ${selectedContactId === contact.id ? "ring-2 ring-[#26a665]/50" : ""}`}
                              style={{ "--reveal-delay": `${(index % 4) * 60}ms` } as React.CSSProperties}
                            >
                              <button type="button" onClick={() => setPersonViewId(contact.id)} className="flex min-w-0 flex-1 items-start gap-3 p-3.5 text-left sm:p-4">
                                <ContactAvatar contact={contact} />
                                <span className="min-w-0 flex-1">
                                  <span className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-sm font-semibold text-neutral-900">{contact.fullName}</span>
                                    {contact.emailVerified && (
                                      <span className="inline-flex items-center gap-0.5 rounded-full bg-[#d5f2e3] px-1.5 py-0.5 text-[9px] font-semibold text-[#218a5f]">
                                        <Glyph icon={Check} size={9} strokeWidth={3} /> Verified
                                      </span>
                                    )}
                                  </span>
                                  <span className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-neutral-600">{contact.position || "Senior team member"}</span>
                                  <span className={`mt-2 grid gap-1 rounded-lg px-2 py-1.5 text-[11px] ${hasEmail ? "bg-[#ebf8f1] font-medium text-[#1d7552]" : "bg-neutral-100 text-neutral-500"}`}>
                                    {contactEmails.length > 0 ? contactEmails.map((email) => (
                                      <span key={email} className="flex min-w-0 items-center gap-1.5">
                                        <Glyph icon={Mail} size={10} className="shrink-0 opacity-70" />
                                        <span className="min-w-0 flex-1 break-all text-left leading-4">{email}</span>
                                        {email === contact.email && (
                                          <span className="shrink-0 rounded bg-white/80 px-1 text-[9px] font-semibold text-[#1d7552]">Sending</span>
                                        )}
                                      </span>
                                    )) : (
                                      <span className="flex items-center gap-1.5"><Glyph icon={Mail} size={11} /> Email not found yet</span>
                                    )}
                                  </span>
                                </span>
                                <Glyph icon={ArrowRight} size={14} />
                              </button>
                              <div className="flex flex-wrap items-center gap-1.5 border-t border-neutral-100 bg-[#fcf9f4]/70 px-3 py-2">
                                {social?.linkedinUrl || contact.linkedinUrl ? (
                                  <a href={social?.linkedinUrl ?? contact.linkedinUrl ?? "#"} target="_blank" rel="noreferrer" aria-label="LinkedIn" className="grid size-10 place-items-center rounded-md border border-neutral-200 bg-white transition hover:border-[#26a665] hover:bg-[#dff5e9]"><LinkedInIcon /></a>
                                ) : null}
                                {social?.githubUrl ? (
                                  <a href={social.githubUrl} target="_blank" rel="noreferrer" aria-label="GitHub" className="grid size-10 place-items-center rounded-md border border-neutral-200 bg-white transition hover:bg-neutral-50"><GitHubIcon /></a>
                                ) : null}
                                {social?.twitterUrl ? (
                                  <a href={social.twitterUrl} target="_blank" rel="noreferrer" aria-label="X" className="grid size-10 place-items-center rounded-md border border-neutral-200 bg-white transition hover:bg-neutral-50"><XIcon /></a>
                                ) : null}
                                {social?.facebookUrl ? (
                                  <a href={social.facebookUrl} target="_blank" rel="noreferrer" aria-label="Facebook" className="grid size-10 place-items-center rounded-md border border-neutral-200 bg-white transition hover:bg-[#dff5e9]"><FacebookIcon /></a>
                                ) : null}
                                {social?.websiteUrl ? (
                                  <a href={social.websiteUrl} target="_blank" rel="noreferrer" aria-label="Website" className="grid size-10 place-items-center rounded-md border border-neutral-200 bg-white text-neutral-600 transition hover:bg-neutral-50"><GlobeIcon /></a>
                                ) : null}
                                {!hasEmail ? (
                                  <>
                                    <a
                                      href={contactOutPersonSearchUrl(contact.fullName, detail.lead.name, contactSearchLocation(contact, detail.lead.location))}
                                      target="_blank"
                                      rel="noreferrer"
                                      title={`Search ${contact.fullName} on ContactOut — name-only, no company/location filter`}
                                      className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 transition hover:border-[#26a665] hover:bg-[#dff5e9] max-sm:ml-0 max-sm:flex-1 max-sm:justify-center"
                                    >
                                      ContactOut <Glyph icon={ExternalLink} size={10} />
                                    </a>
                                    <a
                                      href={apolloPeopleSearchUrl(contact.fullName, detail.lead.name, contactSearchLocation(contact, detail.lead.location))}
                                      target="_blank"
                                      rel="noreferrer"
                                      title={`Search ${contact.fullName} on Apollo`}
                                      className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 transition hover:border-[#26a665] hover:bg-[#dff5e9] max-sm:flex-1 max-sm:justify-center"
                                    >
                                      Apollo <Glyph icon={ExternalLink} size={10} />
                                    </a>
                                    <button
                                      type="button"
                                      onClick={() => void findEmail(contact)}
                                      disabled={findingEmailId === contact.id}
                                      aria-busy={findingEmailId === contact.id}
                                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#1a1813] px-3 py-1.5 text-[10px] font-semibold text-white shadow-sm transition hover:-translate-y-0.5 hover:bg-[#111009] active:scale-95 disabled:opacity-60 max-sm:w-full max-sm:justify-center"
                                    >
                                      {findingEmailId === contact.id ? (
                                        <>
                                          <span className="size-3 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" /> Finding…
                                        </>
                                      ) : (
                                        <>
                                          <Glyph icon={Search} size={11} /> Find email
                                        </>
                                      )}
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {selectableEmails.length > 0 && (
                                      <span className="ml-auto flex min-w-0 items-center gap-1.5 rounded-lg border border-[#b1eecd] bg-white px-2 py-1 text-[10px] font-semibold text-[#1d7552] max-sm:ml-0 max-sm:flex-1">
                                        <BrandSelect
                                          value={contact.email ?? ""}
                                          disabled={findingEmailId === contact.id}
                                          onChange={(next) => void findEmail(contact, { primary: next })}
                                          aria-label={`Choose the sending email for ${contact.fullName}`}
                                          className="brand-select-ghost max-w-40 cursor-pointer text-[10px] font-semibold disabled:opacity-50"
                                          options={contactEmails.map((email) => ({
                                            value: email,
                                            label: `${email}${email === contact.email ? " · sending" : ""}`
                                          }))}
                                          menuMinWidth={248}
                                        />
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => selectContact(contact, { scroll: true })}
                                      className={`${selectableEmails.length > 0 ? "" : "ml-auto max-sm:ml-0 max-sm:flex-1"} inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[#26a16e] px-3 py-1.5 text-[10px] font-semibold text-white shadow-[0_8px_18px_-10px_rgba(30,133,91,.8)] transition hover:-translate-y-0.5 hover:bg-[#218a5f] hover:shadow-[0_12px_24px_-10px_rgba(30,133,91,.85)] active:scale-95`}
                                    >
                                      <Glyph icon={Send} size={11} /> Send email
                                    </button>
                                  </>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {detail.contacts.length > 0 && !detail.contacts.some((contact) => contact.email) && (
                      <div className="mt-3 rounded-lg border border-dashed border-[#a0e8c3] bg-[#f4f8f0] px-3.5 py-3">
                        <p className="text-[11px] leading-4 text-neutral-600">
                          <span className="font-semibold text-neutral-800">No emails found automatically — search manually with your remaining credits.</span>{" "}
                          Open the company search on ContactOut or Apollo, then paste the address you find onto the person’s card (or into the composer) and we’ll save it and draft straight away.
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <a href={contactOutCompanySearchUrl(detail.lead.name)} target="_blank" rel="noreferrer" title={`Search ${detail.lead.name} on ContactOut without a location filter`} className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 ring-1 ring-inset ring-neutral-200 transition hover:ring-[#26a665]">
                            ContactOut · {detail.lead.name} <Glyph icon={ExternalLink} size={10} />
                          </a>
                          <a href={apolloCompanySearchUrl(detail.lead.name, detail.lead.location)} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[10px] font-semibold text-neutral-700 ring-1 ring-inset ring-neutral-200 transition hover:ring-[#26a665]">
                            Apollo · {detail.lead.name} <Glyph icon={ExternalLink} size={10} />
                          </a>
                        </div>
                      </div>
                    )}
                  </section>

                  {selectedContact && (
                    <section id="outreach-composer" className="scroll-mt-20 md:scroll-mt-6 overflow-hidden rounded-3xl border border-neutral-200 bg-white shadow-[0_24px_60px_-40px_rgba(26,24,19,.45)]">
                      {/* Header */}
                      <header className="border-b border-neutral-200 bg-[#fcf9f4] px-5 py-4 sm:px-6">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-mono text-[9px] font-medium tracking-[.14em] text-neutral-500">STEP 4 · OUTREACH COMPOSER</p>
                            <h3 className="mt-1 truncate text-lg font-semibold tracking-[-.02em] text-neutral-900">Email {selectedContact.fullName}</h3>
                            <p className="mt-0.5 text-xs text-neutral-500">Personalized from your resume, this company, and {selectedContact.firstName}'s role.</p>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPersonViewId(selectedContact.id)}
                              className="btn-secondary btn-xs"
                            >
                              <Glyph icon={User} size={13} /> Profile
                            </button>
                            <span className="inline-flex items-center gap-1" aria-label={`Person ${composerIndex + 1} of ${detail.contacts.length}`}>
                              <button
                                type="button"
                                onClick={() => selectSiblingContact(-1)}
                                disabled={composerIndex <= 0}
                                className="icon-btn !size-8 disabled:cursor-not-allowed disabled:opacity-40"
                                aria-label="Previous person"
                                title="Previous person"
                              >
                                <Glyph icon={ChevronLeft} size={15} />
                              </button>
                              <span className="min-w-12 text-center text-[11px] font-semibold tabular-nums text-neutral-500">{composerIndex + 1} of {detail.contacts.length}</span>
                              <button
                                type="button"
                                onClick={() => selectSiblingContact(1)}
                                disabled={composerIndex < 0 || composerIndex >= detail.contacts.length - 1}
                                className="icon-btn !size-8 disabled:cursor-not-allowed disabled:opacity-40"
                                aria-label="Next person"
                                title="Next person"
                              >
                                <Glyph icon={ChevronRight} size={15} />
                              </button>
                            </span>
                          </div>
                        </div>

                        {/* Stepper: Recipient → Draft → Review & send */}
                        <ol className="mt-4 grid grid-cols-3 items-start" aria-label="Outreach steps">
                          {([
                            { step: 1 as ComposerStep, label: "Recipient", caption: composerHasEmail ? selectedContact.email ?? "" : "Find or add email" },
                            { step: 2 as ComposerStep, label: "Draft & polish", caption: drafting ? "Writing…" : composerHasDraft ? `${draftWords} words` : "AI writes for you" },
                            { step: 3 as ComposerStep, label: "Review & send", caption: detail.emailAccount ? "Follow-up in 4 days" : "Connect Gmail to send" }
                          ]).map((item, index) => {
                            const isCurrent = composerStep === item.step;
                            const isDone = draftStepsDone[index];
                            const reachable = canGoToStep(item.step);
                            return (
                              <li key={item.step} className="relative flex flex-col items-center text-center">
                                {index > 0 && (
                                  <span aria-hidden="true" className={`absolute right-1/2 top-[15px] h-0.5 w-full -translate-y-1/2 ${draftStepsDone[index - 1] || isCurrent ? "bg-[#26a665]" : "bg-neutral-200"}`} />
                                )}
                                <button
                                  type="button"
                                  onClick={() => goToStep(item.step)}
                                  disabled={!reachable || drafting || polishing}
                                  aria-current={isCurrent ? "step" : undefined}
                                  aria-label={`Step ${item.step}: ${item.label}${isDone ? " (completed)" : ""}`}
                                  className={`relative z-10 grid size-[31px] place-items-center rounded-full text-xs font-bold transition disabled:cursor-not-allowed ${
                                    isDone && !isCurrent
                                      ? "bg-[#26a16e] text-white shadow-sm"
                                      : isCurrent
                                        ? "bg-neutral-900 text-white shadow-md ring-4 ring-[#f55b43]/30"
                                        : reachable
                                          ? "border border-neutral-300 bg-white text-neutral-600 hover:border-[#26a665] hover:text-[#218a5f]"
                                          : "border border-neutral-200 bg-[#f0ece3] text-neutral-400"
                                  }`}
                                >
                                  {isDone && !isCurrent ? <Glyph icon={Check} size={14} strokeWidth={3} /> : item.step}
                                </button>
                                <span className={`mt-1.5 text-[11px] font-semibold leading-tight ${isCurrent ? "text-neutral-900" : "text-neutral-500"}`}>{item.label}</span>
                                <span className="mt-0.5 max-w-full break-all px-0.5 text-[9px] leading-tight text-neutral-400 sm:truncate sm:px-1 sm:text-[10px]">{item.caption}</span>
                              </li>
                            );
                          })}
                        </ol>
                      </header>

                      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(320px,344px)_minmax(0,1fr)] xl:grid-cols-[364px_minmax(0,1fr)]">
                        {/* Sidebar: who + where */}
                        <aside className="border-b border-neutral-200 bg-[#faf7f1] p-4 sm:p-5 lg:border-b-0 lg:border-r">
                          {/* Recipient card */}
                          <div className="relative overflow-hidden rounded-3xl border border-neutral-200 bg-white shadow-[0_16px_40px_-24px_rgba(21,89,46,0.45)] transition duration-200 hover:border-[#84e0a6] hover:shadow-[0_20px_48px_-24px_rgba(21,89,46,0.5)]">
                            <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1.5 bg-[#f55b43]" />
                            <div className="p-4 pb-4 pt-5 sm:p-5 sm:pb-4 sm:pt-6">
                              <div className="flex items-center gap-3.5">
                                <span className="shrink-0 rounded-full ring-4 ring-[#dff5e9]">
                                  <ContactAvatar contact={selectedContact} size="lg" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-base font-bold leading-tight tracking-[-.01em] text-neutral-900">{selectedContact.fullName}</p>
                                  <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-4 text-neutral-500">{selectedContact.position || "Senior team member"}</p>
                                  <p className="mt-2 flex flex-wrap items-center gap-1.5">
                                    <span className="rounded-full bg-[#f0ece3] px-2 py-0.5 text-[10px] font-semibold text-neutral-500">{sourceLabel(selectedContact.sourceProvider)}</span>
                                    {selectedContact.confidence !== null && (
                                      <span className="rounded-full bg-[#fceecd] px-2 py-0.5 text-[10px] font-semibold text-[#947015]">{selectedContact.confidence}% match</span>
                                    )}
                                    {selectedContact.emailVerified && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-[#dff5e9] px-2 py-0.5 text-[10px] font-semibold text-[#218a5f]">
                                        <Glyph icon={ShieldCheck} size={11} /> Verified
                                      </span>
                                    )}
                                  </p>
                                </div>
                              </div>
                            </div>

                            {/* Sending to — every saved address, fully visible and tickable */}
                            <div className="border-t border-dashed border-neutral-200 px-5 pb-5 pt-4">
                              <div className="flex items-center justify-between gap-2">
                                <p className="inline-flex items-center gap-2 text-sm font-bold tracking-[-.01em] text-neutral-900">
                                  <span className="grid size-7 place-items-center rounded-lg bg-[#26a16e] text-white shadow-sm">
                                    <Glyph icon={Mail} size={14} />
                                  </span>
                                  Sending to
                                </p>
                                {sidebarEmails.length > 1 && (
                                  <span className="rounded-full bg-[#dff5e9] px-2.5 py-1 text-[10px] font-bold text-[#218a5f] ring-1 ring-inset ring-[#b1eecd]">
                                    {selectedSendEmails.length} of {sidebarEmails.length} ticked
                                  </span>
                                )}
                              </div>
                              {sidebarEmails.length > 0 ? (
                                <>
                                <ul className="mt-2 grid gap-2">
                                  {sidebarEmails.map((email) => {
                                    const isPrimary = email === selectedContact.email;
                                    const ticked = selectedSendEmails.includes(email);
                                    return (
                                      <li
                                        key={email}
                                        className={`flex items-start gap-3 rounded-2xl border px-3.5 py-3 transition ${ticked ? "border-[#27a56f] bg-[#e5f7ed] shadow-[0_8px_20px_-14px_rgba(23,104,73,0.45)]" : "border-neutral-200 bg-white hover:border-neutral-300"}`}
                                      >
                                        <button
                                          type="button"
                                          role="checkbox"
                                          aria-checked={ticked}
                                          aria-label={`Send to ${email}`}
                                          onClick={() => toggleSendEmail(email)}
                                          className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border-2 transition ${ticked ? "border-[#26a16e] bg-[#26a16e] text-white shadow-sm" : "border-neutral-300 bg-white text-transparent hover:border-[#26a16e] hover:bg-[#dff5e9]"}`}
                                        >
                                          <Glyph icon={Check} size={15} strokeWidth={3} />
                                        </button>
                                        <span className="min-w-0 flex-1">
                                          <span className="flex flex-wrap items-center gap-1.5">
                                            <span className={`break-all text-[13px] font-bold leading-snug ${ticked ? "text-[#0c4d27]" : "text-neutral-600"}`}>{email}</span>
                                            {isPrimary && (
                                              <span className="shrink-0 rounded-full bg-[#26a16e] px-1.5 py-px text-[8.5px] font-bold uppercase tracking-wide text-white">
                                                Primary
                                              </span>
                                            )}
                                          </span>
                                          <span className={`mt-1 inline-flex items-center gap-1.5 text-[11px] font-semibold leading-tight ${ticked ? "text-[#26a16e]" : "text-neutral-400"}`}>
                                            <span aria-hidden="true" className={`size-1.5 rounded-full ${ticked ? "bg-[#27a56f]" : "bg-neutral-300"}`} />
                                            {ticked ? "Will receive this email" : "Not sending"}
                                          </span>
                                          {!isPrimary && (
                                            <button
                                              type="button"
                                              disabled={findingEmailId === selectedContact.id}
                                              onClick={() => void findEmail(selectedContact, { primary: email })}
                                              className="mt-1 block rounded-md bg-[#f0ece3] px-2 py-0.5 text-[10px] font-semibold text-[#218a5f] transition hover:bg-[#d2f1dd] disabled:opacity-50"
                                              aria-label={`Make ${email} the primary sending address`}
                                            >
                                              Make primary
                                            </button>
                                          )}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => void copyValue(`email:${email}`, email)}
                                          className="grid size-7 shrink-0 place-items-center rounded-full text-neutral-400 transition hover:bg-white hover:text-[#186b46] hover:shadow-sm"
                                          aria-label={`Copy ${email}`}
                                          title="Copy email"
                                        >
                                          <Glyph icon={copiedField === `email:${email}` ? Check : Copy} size={13} />
                                        </button>
                                      </li>
                                    );
                                  })}
                                </ul>
                                {sidebarEmails.length > 1 && (
                                  <>
                                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                      <button type="button" onClick={() => setSendEmailSelection(null)} className="rounded-full border border-[#a0e8c3] bg-white px-2.5 py-1 text-[11px] font-bold text-[#218a5f] shadow-sm transition hover:bg-[#dff5e9]">
                                        Tick all
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setSendEmailSelection({ contactId: selectedContact.id, emails: [] })}
                                        className="rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-bold text-neutral-500 shadow-sm transition hover:bg-neutral-50"
                                      >
                                        Untick all
                                      </button>
                                      <span className="px-1 text-[11px] font-medium text-neutral-400">then press Send once</span>
                                    </div>
                                    <p className="mt-2 text-[11.5px] leading-4 text-neutral-500">
                                      Every ticked address receives its own copy of this email (with your resume) and its own follow-up.
                                    </p>
                                  </>
                                )}
                                </>
                              ) : findingEmailId === selectedContact.id ? (
                                <div className="mt-2 flex items-center gap-2.5 rounded-2xl border border-[#b1eecd] bg-[#ebf8f1] px-3 py-3 text-xs font-medium text-[#1d7552]" role="status" aria-live="polite">
                                  <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-[#26a665] border-t-transparent" />
                                  {["Searching ContactOut…", "Verifying the address…", "Almost there…"][findingStage]}
                                </div>
                              ) : (
                                <div className="mt-2 flex items-center gap-2.5 rounded-2xl border border-dashed border-[#edc86d] bg-[#fceecd] px-3 py-3">
                                  <span className="grid size-7 shrink-0 place-items-center rounded-full border border-[#edc86d] bg-white text-[#b28219] shadow-sm">
                                    <Glyph icon={Mail} size={13} />
                                  </span>
                                  <span className="min-w-0">
                                    <span className="block text-xs font-semibold leading-tight text-[#735710]">No work email yet</span>
                                    <span className="mt-0.5 block text-[11px] leading-tight text-[#7e6119]">Add one in Step 1 to draft</span>
                                  </span>
                                </div>
                              )}

                              {(selectedContact.phoneNumber || contactOutSource?.details?.phones?.[0]) && (
                                <div className="mt-2.5 flex items-center gap-2 px-1 text-xs">
                                  <span className="text-neutral-300"><Glyph icon={Phone} size={12} /></span>
                                  <span className="min-w-0 flex-1 truncate font-medium text-neutral-700">{selectedContact.phoneNumber || contactOutSource?.details?.phones?.[0]}</span>
                                  <button
                                    type="button"
                                    onClick={() => void copyValue("phone", selectedContact.phoneNumber || contactOutSource?.details?.phones?.[0] || "")}
                                    className="shrink-0 text-neutral-300 transition hover:text-neutral-700"
                                    aria-label="Copy phone number"
                                    title="Copy phone number"
                                  >
                                    <Glyph icon={copiedField === "phone" ? Check : Copy} size={12} />
                                  </button>
                                </div>
                              )}
                            </div>

                            {(contactOutSource?.details?.summary || (contactOutSource?.details?.skills?.length ?? 0) > 0) && (
                              <div className="border-t border-neutral-100 px-5 py-4">
                                {contactOutSource?.details?.summary && (
                                  <p className="line-clamp-4 text-[11px] leading-5 text-neutral-600">{contactOutSource.details.summary}</p>
                                )}
                                {(contactOutSource?.details?.skills?.length ?? 0) > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-1">
                                    {contactOutSource?.details?.skills?.slice(0, 6).map((skill) => (
                                      <span key={skill} className="rounded-full bg-[#dff5e9] px-2 py-0.5 text-[10px] font-medium text-[#218a5f]">{skill}</span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            {sidebarSocials.length > 0 && (
                              <div className="flex items-center gap-2 border-t border-neutral-100 bg-[#fffdfa] px-5 py-3.5">
                                <span className="text-[10px] font-bold uppercase tracking-[.12em] text-neutral-400">Profiles</span>
                                {sidebarSocials.map((link) => (
                                  <a
                                    key={link.label}
                                    href={link.url!}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label={link.label}
                                    title={link.label}
                                    className={`grid size-10 place-items-center rounded-xl border border-neutral-200 bg-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md ${link.hover}`}
                                  >
                                    {link.icon}
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Company card */}
                          <div className="mt-4 rounded-3xl border border-neutral-200 bg-white p-5 shadow-[0_16px_40px_-24px_rgba(21,89,46,0.35)] transition duration-200 hover:border-[#84e0a6] hover:shadow-[0_20px_48px_-24px_rgba(21,89,46,0.45)]">
                            <div className="flex items-center gap-3">
                              <span className="shrink-0 rounded-2xl ring-4 ring-[#dff5e9]">
                                <CompanyLogo name={detail.lead.name} website={detail.lead.website} logoUrl={detail.lead.enrichment?.logoUrl ?? null} size="md" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[15px] font-bold leading-tight text-neutral-900">{detail.lead.name}</p>
                                <p className="mt-1 line-clamp-2 text-[12px] font-medium leading-tight text-neutral-500">
                                  {[detail.lead.industry, detail.lead.location].filter(Boolean).join(" · ") || "Company"}
                                </p>
                              </div>
                            </div>
                            {detail.lead.website && (
                              <a
                                className="mt-3.5 flex w-full items-center gap-1.5 rounded-xl bg-[#ebf8f1] px-3 py-2 text-[11.5px] font-semibold text-[#218a5f] ring-1 ring-inset ring-[#c9eed7] transition hover:bg-[#d8f4e2] hover:text-[#186b46]"
                                href={detail.lead.website}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <Glyph icon={Link2} size={12} />
                                <span className="min-w-0 flex-1 truncate">{companyHost(detail.lead.website)}</span>
                                <Glyph icon={ExternalLink} size={11} />
                              </a>
                            )}
                            {((detailIntel?.technologies?.length ?? 0) > 0 || detailIntel?.foundedYear) && (
                              <div className="mt-3 flex flex-wrap gap-1.5 border-t border-neutral-100 pt-3">
                                {detailIntel?.foundedYear && <span className="rounded-full bg-[#f0ece3] px-2 py-0.5 text-[10px] font-medium text-neutral-600">Founded {detailIntel.foundedYear}</span>}
                                {detailIntel?.technologies?.slice(0, 4).map((technology) => (
                                  <span key={technology} className="rounded-full bg-[#f0ece3] px-2 py-0.5 text-[10px] font-medium text-neutral-600">{technology}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        </aside>

                        {/* Main column: step content + forward/back footer */}
                        <div className="flex min-w-0 flex-col p-4 sm:p-5">
                          {composerError && (
                            <div className="mb-3 flex items-start justify-between gap-3 rounded-xl border border-[#ed9b8f] bg-[#fde0db] px-3.5 py-2.5 text-xs font-medium text-[#882316]" role="alert">
                              <p>{composerError}</p>
                              <button type="button" onClick={() => setComposerError("")} className="shrink-0 rounded px-1.5 py-0.5 font-semibold hover:bg-white/60" aria-label="Dismiss error">Dismiss</button>
                            </div>
                          )}

                          {composerStep === 1 && (
                            <div className="grid flex-1 content-start gap-3" aria-label="Step 1: recipient email">
                              {composerHasEmail ? (
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#a0e8c3] bg-[#e8f7ee] px-4 py-3.5">
                                  <div className="flex min-w-0 items-center gap-3">
                                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#26a16e] text-white"><Glyph icon={Check} size={16} strokeWidth={3} /></span>
                                    <div className="min-w-0">
                                      <p className="text-sm font-semibold text-[#186b46]">Ready to email {selectedContact.firstName}</p>
                                      <p className="truncate text-xs text-[#248961]">Sending to <span className="font-semibold">{selectedContact.email}</span>{selectedContact.emailVerified ? " · verified" : ""}</p>
                                    </div>
                                  </div>
                                  <button type="button" onClick={() => (draft ? goToStep(2) : void writeDraft(selectedContact))} disabled={drafting} className="btn-primary btn-sm shrink-0">
                                    <Glyph icon={Sparkles} size={14} /> {draft ? "Continue to draft" : "Write the email"}
                                  </button>
                                </div>
                              ) : (
                                <div>
                                  <h4 className="text-sm font-semibold text-neutral-900">Find {selectedContact.firstName}'s work email</h4>
                                  <p className="mt-0.5 text-xs leading-5 text-neutral-500">Two ways in — look it up automatically, or paste an address you found on LinkedIn. Either way we draft the email immediately after.</p>
                                </div>
                              )}

                              <div className="rounded-2xl border border-neutral-200 bg-white p-4">
                                <label htmlFor="draft-context" className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                                  Intro context <span className="font-normal normal-case tracking-normal text-neutral-400">(optional — opens the email)</span>
                                </label>
                                <textarea
                                  id="draft-context"
                                  value={draftContext}
                                  onChange={(event) => setDraftContext(event.target.value)}
                                  disabled={drafting}
                                  maxLength={1000}
                                  rows={2}
                                  placeholder="e.g. I contacted Laura Beatty about the Senior Full Stack Engineer role at PRODA — her auto-reply asked me to contact you."
                                  className="mt-1.5 min-h-[64px] w-full resize-y rounded-lg border border-neutral-200 bg-white p-2.5 text-xs leading-5 text-neutral-800 outline-none transition placeholder:text-neutral-400 focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15 disabled:opacity-50"
                                  aria-describedby="draft-context-help"
                                />
                                <p id="draft-context-help" className="mt-1 text-[10px] leading-4 text-neutral-500">
                                  Anything true we should open with — a prior contact, an auto-reply that routed you here, a referral, or the exact role. Leave blank for a direct intro. You can also add it later in Polish → Changes to apply.
                                </p>
                              </div>

                              <div className="grid gap-3 md:grid-cols-2">
                                {/* Option A: ContactOut lookup */}
                                <div className={`relative rounded-2xl border p-4 ${findingEmailId === selectedContact.id ? "border-[#26a665] bg-[#f4f8f0]" : "border-neutral-200 bg-white"}`}>
                                  <span className="grid size-10 place-items-center rounded-xl bg-[#dff5e9] text-[#218a5f]"><Glyph icon={Search} size={18} /></span>
                                  <p className="mt-3 text-sm font-semibold text-neutral-900">Look up with ContactOut</p>
                                  <p className="mt-1 text-xs leading-5 text-neutral-500">We search verified work profiles for {selectedContact.fullName} at {detail.lead.name} and save the address for you.</p>
                                  {findingEmailId === selectedContact.id ? (
                                    <div className="mt-3" role="status" aria-live="polite">
                                      <div className="workspace-progress h-1.5 rounded-full" aria-hidden="true" />
                                      <p className="mt-2 text-xs font-medium text-[#218a5f]">{["Searching ContactOut profiles…", "Verifying the work email…", "Preparing your draft…"][findingStage]}</p>
                                    </div>
                                  ) : detail.contactOutConfigured ? (
                                    <button type="button" onClick={() => void findEmail(selectedContact)} disabled={savingManualEmail} className="btn-primary btn-sm mt-3">
                                      <Glyph icon={Search} size={14} /> Look up email
                                    </button>
                                  ) : (
                                    <div className="mt-3">
                                      <button type="button" onClick={scrollToPeople} className="btn-primary btn-sm">
                                        Add my ContactOut key
                                      </button>
                                      <p className="mt-2 text-[11px] leading-4 text-neutral-500">Paste your key in the people section above <span className="text-neutral-400">(Step 3)</span> to enable lookups — no need to leave this company.</p>
                                    </div>
                                  )}
                                  {detail.contactOutConfigured && detail.contactOutSandbox && (
                                    <p className="mt-2 text-[11px] leading-4 text-amber-800">Demo/sandbox key connected — lookups return sample data.</p>
                                  )}
                                  <div className="mt-3 border-t border-neutral-100 pt-3">
                                    <p className="text-[11px] font-medium text-neutral-700">Or search manually with your ContactOut / Apollo credits — ContactOut opens a name-only search; Apollo opens filtered by name, company and location:</p>
                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                      <a href={contactOutPersonSearchUrl(selectedContact.fullName, detail.lead.name, contactSearchLocation(selectedContact, detail.lead.location))} target="_blank" rel="noreferrer" title={`Search ${selectedContact.fullName} on ContactOut — name only`} className="btn-secondary btn-sm">
                                        ContactOut <Glyph icon={ExternalLink} size={11} />
                                      </a>
                                      <a href={contactOutCompanySearchUrl(detail.lead.name)} target="_blank" rel="noreferrer" title={`Search ${detail.lead.name} on ContactOut without a location filter`} className="btn-secondary btn-sm">
                                        ContactOut · company <Glyph icon={ExternalLink} size={11} />
                                      </a>
                                      <a href={apolloPeopleSearchUrl(selectedContact.fullName, detail.lead.name, contactSearchLocation(selectedContact, detail.lead.location))} target="_blank" rel="noreferrer" title={`Search ${selectedContact.fullName} on Apollo`} className="btn-secondary btn-sm">
                                        Apollo <Glyph icon={ExternalLink} size={11} />
                                      </a>
                                    </div>
                                    <p className="mt-1.5 text-[10px] leading-4 text-neutral-500">
                                      After you find the email or phone there, paste the email in “Paste an email” — we save it to {selectedContact.firstName} and draft straight away.
                                    </p>
                                  </div>
                                </div>

                                {/* Option B: paste an email */}
                                <form
                                  className="rounded-2xl border border-neutral-200 bg-white p-4"
                                  onSubmit={(event) => { event.preventDefault(); void saveManualEmail(); }}
                                  noValidate
                                >
                                  <span className="grid size-10 place-items-center rounded-xl bg-[#fdf3e7] text-[#a42615]"><Glyph icon={Mail} size={18} /></span>
                                  <p className="mt-3 text-sm font-semibold text-neutral-900">{composerHasEmail ? "Add another email" : "Paste an email you found"}</p>
                                  <p className="mt-1 text-xs leading-5 text-neutral-500">From LinkedIn or elsewhere. Add several, separated by commas — all are saved; the first becomes the sending address.</p>
                                  <label className="mt-3 block text-[11px] font-semibold text-neutral-600" htmlFor="composer-manual-email">
                                    Email addresses{composerHasEmail ? " (add or replace)" : ""}
                                  </label>
                                  <input
                                    id="composer-manual-email"
                                    type="text"
                                    inputMode="email"
                                    autoComplete="off"
                                    spellCheck={false}
                                    value={manualEmail}
                                    onChange={(event) => { setManualEmail(event.target.value); if (manualEmailError) setManualEmailError(""); }}
                                    placeholder="pritam@conveyd.co.uk"
                                    aria-invalid={Boolean(manualEmailError)}
                                    aria-describedby={manualEmailError ? "composer-manual-email-error" : "composer-manual-email-hint"}
                                    className={`field-input mt-1.5 !h-11 ${manualEmailError ? "!border-[#e4513b] !ring-4 !ring-[#f55b43]/20" : ""}`}
                                  />
                                  <p id="composer-manual-email-hint" className="mt-1 text-[10px] text-neutral-400">We save it to this contact and draft straight away.</p>
                                  {manualParsed.valid.length > 0 && (
                                    <div className="mt-2 flex flex-wrap gap-1.5" aria-live="polite">
                                      {manualParsed.valid.map((email) => (
                                        <span key={email} className="inline-flex items-center gap-1 rounded-full bg-[#d5f2e3] px-2 py-0.5 text-[10px] font-semibold text-[#1d7552]">
                                          <Glyph icon={Check} size={10} strokeWidth={3} /> {email}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                  {manualParsed.invalid.length > 0 && !manualEmailError && (
                                    <p className="mt-2 text-[11px] font-medium text-[#ab2614]" aria-live="polite">Check: “{manualParsed.invalid[0]}” isn't a complete email yet{manualParsed.invalid.length > 1 ? ` (+${manualParsed.invalid.length - 1} more)` : ""}.</p>
                                  )}
                                  {manualEmailError && (
                                    <p id="composer-manual-email-error" className="mt-2 rounded-lg bg-[#fde0db] px-2.5 py-1.5 text-[11px] font-medium text-[#882316]" role="alert">{manualEmailError}</p>
                                  )}
                                  <button type="submit" disabled={savingManualEmail || findingEmailId === selectedContact.id || manualParsed.valid.length === 0} className="btn-primary btn-sm mt-3">
                                    {composerHasEmail ? "Save email addresses" : "Save email & draft"}
                                  </button>
                                </form>
                              </div>

                              {/* Readiness checklist */}
                              <div className="rounded-2xl border border-neutral-200 bg-[#fcf9f4] p-4">
                                <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">Before you can send</p>
                                <ul className="mt-2.5 grid gap-2 sm:grid-cols-3">
                                  {[
                                    { done: composerHasEmail, label: "Work email found" },
                                    { done: Boolean(detail.resumeFileName), label: "Resume on file" },
                                    { done: Boolean(detail.emailAccount), label: "Gmail connected" }
                                  ].map((item) => (
                                    <li key={item.label} className="flex items-center gap-2 text-xs font-medium text-neutral-700">
                                      <span className={`grid size-5 shrink-0 place-items-center rounded-full ${item.done ? "bg-[#26a16e] text-white" : "border border-neutral-300 bg-white text-transparent"}`}>
                                        <Glyph icon={Check} size={11} strokeWidth={3} />
                                      </span>
                                      {item.label}
                                    </li>
                                  ))}
                                </ul>
                                {!detail.emailAccount && (
                                  <p className="mt-2.5 text-[11px] leading-4 text-neutral-500">You can draft now and connect Gmail on the review step — sending unlocks automatically.</p>
                                )}
                              </div>
                            </div>
                          )}

                          {composerStep === 2 && (
                            <div className="grid flex-1 content-start gap-3" aria-label="Step 2: draft and polish">
                              {drafting ? (
                                <WritingSheet
                                  title={`Writing a personalized email for ${selectedContact.firstName}`}
                                  subtitle={`${selectedPersona?.label ?? "Detected role"} · from your resume and ${detail.lead.name}'s research`}
                                  lines={[
                                    "Reading your resume and strongest proof of work…",
                                    `Researching ${detail.lead.name} and the team…`,
                                    `Writing for ${selectedContact.firstName} as ${selectedPersona?.label ?? "a general contact"}…`,
                                    "Shaping the ask and drafting your follow-up…"
                                  ]}
                                  steps={[
                                    "Reading your resume",
                                    `Researching ${detail.lead.name}`,
                                    `Writing for ${selectedContact.firstName}'s role`,
                                    "Adding your follow-up"
                                  ]}
                                  activeStep={draftStage}
                                  scribbleLines={7}
                                />
                              ) : !composerHasEmail ? (
                                <div className="rounded-2xl border border-dashed border-neutral-300 bg-[#fffdfa] px-5 py-10 text-center">
                                  <p className="text-sm font-semibold text-neutral-800">An email address comes first</p>
                                  <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-neutral-500">We draft as soon as {selectedContact.firstName} has a work email — so nothing is ever written for the wrong person.</p>
                                  <button type="button" onClick={() => setComposerStep(1)} className="btn-primary btn-sm mt-4">
                                    <Glyph icon={ArrowLeft} size={14} /> Back to Recipient
                                  </button>
                                </div>
                              ) : !draft ? (
                                <div className="rounded-2xl border border-dashed border-neutral-300 bg-[#fffdfa] px-5 py-10 text-center">
                                  <p className="text-sm font-semibold text-neutral-800">No draft yet for {selectedContact.firstName}</p>
                                  <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-neutral-500">Personalized from your resume, {detail.lead.name}'s research, and this role — never a generic template.</p>
                                  <button type="button" onClick={() => void writeDraft(selectedContact)} className="btn-primary btn-sm mt-4">
                                    <Glyph icon={Sparkles} size={14} /> Write the email
                                  </button>
                                </div>
                              ) : (
                                <>
                                  {/* Who this email is written for */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#d9ebe0] bg-[#f7fbf8] px-3.5 py-2.5">
                                    <div className="min-w-0">
                                      <p className="text-[10px] font-semibold uppercase tracking-wide text-[#4d7a64]">Writing for</p>
                                      <p className="mt-0.5 text-xs font-semibold text-neutral-900">
                                        {selectedPersona?.label}
                                        <span className="ml-2 font-normal text-neutral-500">
                                          {recipientPersonaOverride
                                            ? "you chose this"
                                            : selectedPersona?.source === "generic"
                                              ? "no clear title — balanced email"
                                              : "auto-detected from their title"}
                                        </span>
                                      </p>
                                    </div>
                                    <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-500">
                                      <span className="hidden sm:inline">Adjust role</span>
                                      <select
                                        aria-label="Recipient type the email is written for"
                                        value={recipientPersonaOverride}
                                        disabled={polishing || drafting}
                                        onChange={(event) => setRecipientPersonaOverride(event.target.value)}
                                        className="rounded-lg border border-neutral-200 bg-white px-2 py-1.5 text-[11px] font-medium text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-2 focus:ring-[#26a665]/20 disabled:opacity-50"
                                      >
                                        <option value="">Auto — {selectedContact.recipientPersona?.label ?? personaInfoFor(selectedContact.position, "", null).label}</option>
                                        {RECIPIENT_PERSONA_OPTIONS.map((option) => (
                                          <option key={option.id} value={option.id}>{option.label}</option>
                                        ))}
                                      </select>
                                    </label>
                                  </div>
                                  {recipientPersonaOverride && recipientPersonaOverride !== (selectedContact.recipientPersona?.persona ?? personaInfoFor(selectedContact.position, "", null).persona) && (
                                    <p className="rounded-xl border border-[#f0d9a8] bg-[#fff8e8] px-3 py-2 text-[11px] leading-5 text-[#7a5410]">
                                      Re-write or polish the draft below to apply the “{selectedPersona?.label}” angle.
                                    </p>
                                  )}
                                  {draftRevealing && (
                                    <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#1d7552]" role="status" aria-live="polite">
                                      <span className="size-1.5 animate-pulse rounded-full bg-[#26a16e]" aria-hidden="true" />
                                      Writing your draft word by word…
                                    </p>
                                  )}

                                  {/* Toolbar */}
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="inline-flex rounded-full border border-neutral-200 bg-[#f0ece3] p-1" role="tablist" aria-label="Editor view">
                                      {([
                                        { id: "edit" as const, label: "Edit", icon: PenLine },
                                        { id: "preview" as const, label: "Preview", icon: Eye }
                                      ]).map((tab) => (
                                        <button
                                          key={tab.id}
                                          type="button"
                                          role="tab"
                                          aria-selected={draftView === tab.id}
                                          onClick={() => setDraftView(tab.id)}
                                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold transition ${draftView === tab.id ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500 hover:text-neutral-800"}`}
                                        >
                                          <Glyph icon={tab.icon} size={12} /> {tab.label}
                                        </button>
                                      ))}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <button type="button" onClick={() => void writeDraft(selectedContact)} disabled={drafting || polishing} className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[10px] font-medium text-neutral-600 transition hover:border-[#26a665] hover:bg-[#f3f7ef] hover:text-[#218a5f] disabled:opacity-50">
                                        <Glyph icon={RotateCcw} size={11} /> Rewrite
                                      </button>
                                      <button type="button" onClick={() => setComposerEditor("body")} disabled={polishing} className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[10px] font-medium text-neutral-700 transition hover:border-[#26a665] hover:bg-[#f3f7ef] hover:text-[#218a5f] disabled:opacity-50">
                                        <Glyph icon={Expand} size={11} /> Full screen
                                      </button>
                                      <button type="button" onClick={() => void copyValue("body", draft.body)} className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[10px] font-medium text-neutral-600 hover:bg-neutral-50">
                                        <Glyph icon={copiedField === "body" ? Check : Copy} size={11} /> {copiedField === "body" ? "Copied" : "Copy"}
                                      </button>
                                    </div>
                                  </div>

                                  {polishNotice && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#a0e8c3] bg-[#d5f2e3] px-3.5 py-2.5 text-xs text-[#186b46]" role="status">
                                      <p className="inline-flex items-center gap-1.5"><Glyph icon={Wand2} size={13} /> {polishNotice}</p>
                                      {polishSnapshot && (
                                        <button type="button" onClick={undoPolish} className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-[#1d7552] shadow-sm transition hover:bg-[#f4f8f0]">
                                          <Glyph icon={RotateCcw} size={11} /> Undo polish
                                        </button>
                                      )}
                                    </div>
                                  )}
                                  {polishError && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ed9b8f] bg-[#fde0db] px-3.5 py-2.5 text-xs font-medium text-[#882316]" role="alert">
                                      <p>{polishError}</p>
                                      <button type="button" onClick={() => void polishDraft()} disabled={polishing} className="shrink-0 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-[#882316] shadow-sm hover:bg-[#fff5ee] disabled:opacity-50">Try again</button>
                                    </div>
                                  )}

                                  {/* Editor / preview with polish overlay */}
                                  <div className="relative grid gap-3">
                                    {draftView === "preview" ? (
                                      <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm" aria-label="Email preview">
                                        <div className="grid gap-1 border-b border-neutral-100 bg-[#fcf9f4] px-4 py-3 text-xs">
                                          <p className="flex min-w-0 gap-2"><span className="w-12 shrink-0 font-semibold text-neutral-400">From</span><span className="min-w-0 flex-1 break-all font-medium text-neutral-800">{detail.emailAccount?.email ?? "your Gmail (connect on review step)"}</span></p>
                                          <p className="flex min-w-0 gap-2"><span className="w-12 shrink-0 font-semibold text-neutral-400">To</span><span className="min-w-0 flex-1 break-all font-medium text-neutral-800">{selectedSendEmails.join(" · ") || selectedContact.email}</span></p>
                                          <p className="flex min-w-0 gap-2"><span className="w-12 shrink-0 font-semibold text-neutral-400">Subject</span><span className="min-w-0 flex-1 break-words font-semibold text-neutral-900">{draft.subject || "—"}</span></p>
                                        </div>
                                        <p className="max-h-96 overflow-y-auto whitespace-pre-wrap px-4 py-3.5 text-sm leading-6 text-neutral-800">
                                          {bodyStream.displayed}
                                          {draftRevealing && <span className="stream-caret" aria-hidden="true" />}
                                        </p>
                                        <p className="flex flex-wrap items-center gap-1.5 border-t border-neutral-100 bg-[#fcf9f4] px-4 py-2 text-[10px] text-neutral-500">
                                          <Glyph icon={Paperclip} size={11} /> Resume attached automatically
                                        </p>
                                      </div>
                                    ) : (
                                      <div className="grid gap-3">
                                        <div className="rounded-2xl border border-neutral-200 bg-white shadow-sm transition focus-within:border-[#26a665] focus-within:ring-4 focus-within:ring-[#26a665]/15">
                                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 px-4 py-2">
                                            <label htmlFor="composer-subject" className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">Subject</label>
                                            <span className={`text-[10px] tabular-nums ${draft.subject.length > 170 ? "font-semibold text-[#ab2614]" : "text-neutral-400"}`}>{draft.subject.length}/200</span>
                                          </div>
                                          <input
                                            id="composer-subject"
                                            className="w-full border-0 bg-transparent px-4 py-2.5 text-sm font-medium text-neutral-900 outline-none placeholder:text-neutral-400"
                                            value={draftRevealing ? subjectStream.displayed : draft.subject}
                                            onChange={(event) => setDraft({ ...draft, subject: event.target.value })}
                                            maxLength={200}
                                            placeholder="Subject line"
                                            disabled={polishing || draftRevealing}
                                          />
                                        </div>
                                        <div className="rounded-2xl border border-neutral-200 bg-white shadow-sm transition focus-within:border-[#26a665] focus-within:ring-4 focus-within:ring-[#26a665]/15">
                                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 px-4 py-2">
                                            <label htmlFor="composer-body" className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">Message</label>
                                            <span className="text-[10px] tabular-nums text-neutral-400">{draftWords} words · {draft.body.length.toLocaleString()}/10,000</span>
                                          </div>
                                          <textarea
                                            id="composer-body"
                                            className="min-h-56 w-full resize-y border-0 bg-transparent px-4 py-3 text-sm leading-6 text-neutral-800 outline-none [field-sizing:content]"
                                            value={draftRevealing ? bodyStream.displayed : draft.body}
                                            onChange={(event) => setDraft({ ...draft, body: event.target.value })}
                                            maxLength={10000}
                                            placeholder="Write your message"
                                            disabled={polishing || draftRevealing}
                                            aria-busy={draftRevealing}
                                          />
                                        </div>
                                      </div>
                                    )}

                                    {(polishing || polishRevealing) && (
                                      <div className="absolute inset-0 z-10 flex items-center justify-center overflow-y-auto rounded-2xl bg-white/85 p-4 backdrop-blur-[3px]">
                                        <WritingSheet
                                          className="w-full max-w-md"
                                          title={polishing ? "Polishing your email" : "Writing the polished draft"}
                                          subtitle={polishInstructions.trim()
                                            ? "Your requested changes are applied while facts, links and sign-off stay protected."
                                            : "Your facts, links and sign-off stay exactly as they are — only the wording improves."}
                                          lines={[
                                            "Reading your draft closely…",
                                            polishInstructions.trim() ? "Applying your requested changes…" : "Polishing tone, flow and clarity…",
                                            "Checking facts, links, length and sign-off…"
                                          ]}
                                          scribbleLines={6}
                                        />
                                      </div>
                                    )}
                                  </div>

                                  {/* Polish panel */}
                                  <div id="polish-panel" className="scroll-mt-20 md:scroll-mt-6 rounded-2xl border border-[#b1eecd] bg-[#f4f8f0] p-4">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
                                        <span className="grid size-7 place-items-center rounded-lg bg-[#26a16e] text-white"><Glyph icon={Wand2} size={14} /></span>
                                        Polish this email
                                      </p>
                                      <span className="rounded-full bg-white px-2 py-0.5 text-[9px] font-semibold text-[#248961] ring-1 ring-[#b1eecd]">Undo anytime</span>
                                    </div>
                                    <p className="mt-1.5 text-xs leading-5 text-neutral-500">Keep the same facts, links and sign-off by default — or describe exactly what you want changed. Pick a tone and length, then polish.</p>
                                    <div className="mt-3">
                                      <label htmlFor="polish-instructions" className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                                        Changes to apply <span className="font-normal normal-case tracking-normal text-neutral-400">(optional)</span>
                                      </label>
                                      <textarea
                                        id="polish-instructions"
                                        value={polishInstructions}
                                        onChange={(event) => setPolishInstructions(event.target.value)}
                                        disabled={polishing}
                                        maxLength={1000}
                                        rows={2}
                                        placeholder="e.g. Shorten the intro, focus on backend work, and ask for a quick 15-minute call."
                                        className="mt-1.5 min-h-[64px] w-full resize-y rounded-lg border border-neutral-200 bg-white p-2.5 text-xs leading-5 text-neutral-800 outline-none transition placeholder:text-neutral-400 focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15 disabled:opacity-50"
                                        aria-describedby="polish-instructions-help"
                                      />
                                      <p id="polish-instructions-help" className="mt-1 text-[10px] leading-4 text-neutral-500">
                                        Tell AI exactly what to change — these instructions are applied during polishing. Leave blank to preserve the current structure.
                                      </p>
                                    </div>
                                    <p className="mt-3 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Tone</p>
                                    <div className="mt-1.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Polish tone">
                                      {polishToneOptions.map((option) => (
                                        <button
                                          key={option.id}
                                          type="button"
                                          role="radio"
                                          aria-checked={polishTone === option.id}
                                          onClick={() => setPolishTone(option.id)}
                                          disabled={polishing}
                                          className={`rounded-xl border px-3 py-1.5 text-left transition disabled:opacity-50 ${polishTone === option.id ? "border-[#26a16e] bg-[#26a16e] text-white shadow-sm" : "border-neutral-200 bg-white text-neutral-700 hover:border-[#26a665] hover:bg-[#f3f7ef]"}`}
                                        >
                                          <span className="block text-xs font-semibold leading-tight">{option.label}</span>
                                          <span className={`block text-[9px] leading-tight ${polishTone === option.id ? "text-white/75" : "text-neutral-400"}`}>{option.caption}</span>
                                        </button>
                                      ))}
                                    </div>
                                    <p className="mt-3 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Length</p>
                                    <div className="mt-1.5 inline-flex flex-wrap rounded-full border border-neutral-200 bg-white p-1" role="radiogroup" aria-label="Polish length">
                                      {polishLengthOptions.map((option) => (
                                        <button
                                          key={option.id}
                                          type="button"
                                          role="radio"
                                          aria-checked={polishLength === option.id}
                                          onClick={() => setPolishLength(option.id)}
                                          disabled={polishing}
                                          className={`rounded-full px-3 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${polishLength === option.id ? "bg-neutral-900 text-white shadow-sm" : "text-neutral-500 hover:text-neutral-900"}`}
                                        >
                                          {option.label}
                                        </button>
                                      ))}
                                    </div>
                                    <div className="mt-3.5 flex flex-wrap items-center gap-2">
                                      <button type="button" onClick={() => void polishDraft()} disabled={polishing || drafting || !draft.subject.trim() || !draft.body.trim()} className="btn-primary btn-sm">
                                        <Glyph icon={Wand2} size={14} /> Polish email
                                      </button>
                                      <span className="text-[11px] text-neutral-400">{draftWords} words now{polishLength !== "keep" ? ` · aiming ~${Math.round(draftWords * (polishLength === "shorter" ? 0.75 : 0.6))} words (${polishLength === "shorter" ? "−25%" : "−40%"})` : ""}</span>
                                    </div>
                                  </div>

                                  <p className="rounded-lg bg-[#ebf8f1] px-3 py-2 text-[11px] leading-5 text-[#248961]">
                                    Drafted from your resume and live company research. Edit anything above — polishing protects your facts, links and sign-off unless you explicitly ask to change them.
                                  </p>
                                </>
                              )}
                            </div>
                          )}

                          {composerStep === 3 && (
                            <div className="grid flex-1 content-start gap-3" aria-label="Step 3: review and send">
                              {!detail.emailAccount ? (
                                <div className="rounded-2xl border border-[#efce7e] bg-[#fceecd] p-4">
                                  <p className="text-sm font-semibold text-[#735710]">Connect Gmail to send</p>
                                  <p className="mt-1 text-xs leading-5 text-[#7e6119]">ApplyEmail sends from your own Gmail and schedules the follow-up automatically. You'll come straight back to {selectedContact.firstName}.</p>
                                  <div className="mt-3">
                                    <GmailConnectButton returnTo={`/companies?lead=${encodeURIComponent(detail.lead.id)}&contact=${encodeURIComponent(selectedContact.id)}`} />
                                  </div>
                                </div>
                              ) : (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#a0e8c3] bg-[#e8f7ee] px-4 py-3 text-xs text-[#186b46]">
                                  <p className="inline-flex items-center gap-1.5"><GmailIcon className="size-4" /> Sending from <span className="font-semibold">{detail.emailAccount.email}</span></p>
                                  {detail.emailAccount.needsRefresh && <span className="text-[#248961]">token refreshes automatically</span>}
                                </div>
                              )}

                              {draft ? (
                                <>
                                  <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm">
                                    <div className="grid gap-1 border-b border-neutral-100 bg-[#fcf9f4] px-4 py-3 text-xs">
                                      <p className="flex min-w-0 gap-2"><span className="w-14 shrink-0 font-semibold text-neutral-400">To</span><span className="min-w-0 flex-1 break-all font-medium text-neutral-800">{selectedContact.fullName} · {selectedSendEmails.join(" · ") || selectedContact.email || "—"}</span></p>
                                      <p className="flex min-w-0 gap-2"><span className="w-14 shrink-0 font-semibold text-neutral-400">Subject</span><span className="min-w-0 flex-1 break-words font-semibold text-neutral-900">{draft.subject || "—"}</span></p>
                                      <p className="flex gap-2"><span className="w-14 shrink-0 font-semibold text-neutral-400">Attach</span><span className="inline-flex items-center gap-1 text-neutral-600"><Glyph icon={Paperclip} size={11} /> Resume</span></p>
                                    </div>
                                    <p className="max-h-64 overflow-y-auto whitespace-pre-wrap px-4 py-3.5 text-sm leading-6 text-neutral-800">{draft.body}</p>
                                  </div>

                                  <div className="rounded-2xl border border-neutral-200 bg-[#fcf9f4]">
                                    <button
                                      type="button"
                                      onClick={() => setFollowUpOpen((open) => !open)}
                                      aria-expanded={followUpOpen}
                                      className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
                                    >
                                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-800">
                                        <Glyph icon={PenLine} size={13} /> Automatic follow-up · 4 days
                                        <span className="font-normal text-neutral-400">— only if no reply</span>
                                      </span>
                                      <span className={`text-neutral-400 transition-transform ${followUpOpen ? "rotate-180" : ""}`}><Glyph icon={ChevronDown} size={14} /></span>
                                    </button>
                                    {followUpOpen && (
                                      <div className="grid gap-2.5 border-t border-neutral-200 px-4 py-3">
                                        <label className="grid gap-1 text-[11px] font-medium text-neutral-600">Follow-up subject
                                          <input className="field-input !h-10" value={draft.followUpSubject} onChange={(event) => setDraft({ ...draft, followUpSubject: event.target.value })} maxLength={200} />
                                        </label>
                                        <div className="grid gap-1">
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11px] font-medium text-neutral-600">Follow-up body</span>
                                            <button type="button" onClick={() => setComposerEditor("followUp")} className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[10px] font-medium text-neutral-600 transition hover:border-[#26a665] hover:bg-[#f3f7ef] hover:text-[#218a5f]">
                                              <Glyph icon={Expand} size={11} /> Full screen
                                            </button>
                                          </div>
                                          <textarea className="min-h-24 rounded-lg border border-neutral-200 bg-white p-3 text-xs leading-5 outline-none transition focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15" value={draft.followUpBody} onChange={(event) => setDraft({ ...draft, followUpBody: event.target.value })} maxLength={4000} />
                                        </div>
                                        <p className="text-[10px] leading-4 text-neutral-500">Sent only if there is no reply in the Gmail thread. Edit it now, or polish it from the Draft step.</p>
                                      </div>
                                    )}
                                  </div>

                                  <div className="rounded-2xl border border-neutral-200 bg-white p-4">
                                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">Ready to send?</p>
                                    <ul className="mt-2 grid gap-1.5 text-xs text-neutral-700 sm:grid-cols-2">
                                      {[
                                        { done: composerHasEmail, label: `Recipient email${selectedContact.email ? ` (${selectedContact.email})` : ""}` },
                                        { done: Boolean(draft.subject.trim()), label: "Subject added" },
                                        { done: Boolean(draft.body.trim()), label: `Message written (${draftWords} words)` },
                                        { done: Boolean(detail.emailAccount), label: "Gmail connected" }
                                      ].map((item) => (
                                        <li key={item.label} className="flex items-center gap-2">
                                          <span className={`grid size-5 shrink-0 place-items-center rounded-full ${item.done ? "bg-[#26a16e] text-white" : "border border-neutral-300 text-transparent"}`}>
                                            <Glyph icon={Check} size={11} strokeWidth={3} />
                                          </span>
                                          <span className="min-w-0 break-words">{item.label}</span>
                                        </li>
                                      ))}
                                    </ul>
                                    <button
                                      type="button"
                                      onClick={() => { goToStep(2); requestAnimationFrame(() => document.getElementById("polish-panel")?.scrollIntoView({ behavior: "smooth", block: "center" })); }}
                                      className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#218a5f] underline decoration-[#8fe4b9] underline-offset-4 hover:text-[#186b46]"
                                    >
                                      <Glyph icon={Wand2} size={13} /> Polish once more before sending
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <div className="rounded-2xl border border-dashed border-neutral-300 bg-[#fffdfa] px-5 py-8 text-center">
                                  <p className="text-xs text-neutral-500">Write the draft first, then come back here to review and send.</p>
                                  <button type="button" onClick={() => setComposerStep(2)} className="btn-primary btn-sm mt-3">
                                    <Glyph icon={ArrowLeft} size={13} /> Back to Draft
                                  </button>
                                </div>
                              )}
                              {sendNotice && <p className="rounded-xl border border-[#a0e8c3] bg-[#d5f2e3] px-3.5 py-2.5 text-xs leading-5 text-[#1d7552]" role="status">{sendNotice}</p>}
                            </div>
                          )}

                          {/* Forward / back footer */}
                          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-3.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => composerStep === 1 ? scrollToPeople() : goToStep((composerStep - 1) as ComposerStep)}
                                disabled={drafting || polishing || sending}
                                className="btn-ghost btn-sm disabled:opacity-50"
                              >
                                <Glyph icon={ArrowLeft} size={14} />
                                {composerStep === 1 ? "People list" : composerStep === 2 ? "Back · Recipient" : "Back · Draft"}
                              </button>
                              {draft && (
                                <button
                                  type="button"
                                  onClick={discardDraft}
                                  disabled={sending}
                                  className="btn-ghost btn-sm disabled:opacity-50"
                                  title="Your writing is auto-saved as a draft — closing never loses it"
                                >
                                  <Glyph icon={Check} size={14} /> Save draft & close
                                </button>
                              )}
                            </div>
                            <p className="hidden text-[11px] font-medium text-neutral-400 md:block" aria-live="polite">
                              Step {composerStep} of 3
                              {composerStep === 1 && (composerHasEmail ? " · email ready" : " · add an email to continue")}
                              {composerStep === 2 && (composerHasDraft ? " · polish, then continue" : " · finish the draft to continue")}
                              {composerStep === 3 && (detail.emailAccount ? " · ready when you are" : " · connect Gmail to send")}
                              {draft && (savingDraft
                                ? " · Saving draft…"
                                : draftSavedAt
                                  ? ` · Draft saved ${draftSavedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                                  : " · Draft auto-saves as you write")}
                            </p>
                            {composerStep === 1 && (
                              <button
                                type="button"
                                onClick={() => (draft ? goToStep(2) : void writeDraft(selectedContact))}
                                disabled={!composerHasEmail || drafting || findingEmailId === selectedContact.id}
                                className="btn-primary btn-sm"
                              >
                                {draft ? "Continue to draft" : "Write email & continue"} <Glyph icon={ArrowRight} size={14} />
                              </button>
                            )}
                            {composerStep === 2 && (
                              <button
                                type="button"
                                onClick={() => goToStep(3)}
                                disabled={!composerHasDraft || drafting || polishing}
                                className="btn-primary btn-sm"
                              >
                                Continue to send <Glyph icon={ArrowRight} size={14} />
                              </button>
                            )}
                            {composerStep === 3 && (
                              <button
                                type="button"
                                onClick={requestSendEmail}
                                disabled={sending || !composerHasEmail || selectedSendEmails.length === 0 || !detail.emailAccount || !draft?.subject.trim() || !draft?.body.trim()}
                                title={
                                  !detail.emailAccount
                                    ? "Connect Gmail above to send"
                                    : selectedSendEmails.length === 0
                                      ? "Tick at least one email address on the left to send"
                                      : !draft?.subject.trim() || !draft?.body.trim()
                                        ? "Add a subject and message before sending"
                                        : undefined
                                }
                                className="btn-primary btn-sm"
                              >
                                {sending
                                  ? <span className="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
                                  : <Glyph icon={Send} size={14} />}
                                {sending
                                  ? "Sending…"
                                  : selectedSendEmails.length > 1
                                    ? `Send to all ${selectedSendEmails.length} emails`
                                    : "Send email"}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </section>
                  )}

                  <section data-reveal className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                    <p className="font-mono text-[9px] font-medium tracking-[.14em] text-neutral-500">ACTIVITY</p>
                    <h3 className="mt-1 text-xl font-semibold tracking-[-0.02em]">Drafts, sent emails &amp; follow-ups</h3>
                    {detail.messages.length === 0 ? (
                      <p className="mt-3 rounded-lg border border-dashed border-slate-300 bg-[#fffdfa] px-4 py-5 text-center text-xs text-neutral-500">Nothing sent yet. Pick a person above to write and send the first email — once their email is found we draft from your resume and research, send straight to Gmail, and follow up automatically.</p>
                    ) : (
                      <ul className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
                        {detail.messages.map((message) => (
                          <li key={message.id} className="min-w-0 rounded-xl border border-slate-200 p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="break-words text-xs font-semibold text-neutral-800">{message.subject}</p>
                                <p className="mt-0.5 break-words text-[11px] leading-5 text-neutral-500">To {message.contact.fullName} · {message.contact.email || "no email"} · {formatDateTime(message.sentAt ?? message.createdAt)}</p>
                              </div>
                              <span className="flex items-center gap-1.5">
                                {message.status === "DRAFT" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const target = detail.contacts.find((contact) => contact.id === message.contactId);
                                      if (target) selectContact(target, { scroll: true });
                                    }}
                                    className="rounded-full bg-[#26a16e] px-2.5 py-1 text-[10px] font-bold text-white shadow-sm transition hover:bg-[#218a5f]"
                                  >
                                    Open draft
                                  </button>
                                )}
                                <span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${message.status === "DRAFT" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}`}>{message.status.replace(/_/g, " ")}</span>
                              </span>
                            </div>
                            {message.followUps.map((followUp) => (
                              <p key={followUp.id} className={`mt-2 break-words rounded-md px-2 py-1 text-[10px] leading-4 ${
                                followUp.status === "PENDING" ? "bg-amber-50 text-amber-900" :
                                followUp.status === "SENT" ? "bg-emerald-50 text-emerald-900" :
                                "bg-slate-50 text-slate-600"
                              }`}>
                                Follow-up {followUp.status.toLowerCase()}
                                {followUp.status === "PENDING" ? ` · scheduled ${formatDate(followUp.scheduledFor)}` : ""}
                                {followUp.sentAt ? ` · sent ${formatDateTime(followUp.sentAt)}` : ""}
                                {followUp.cancelReason ? ` · ${followUp.cancelReason}` : ""}
                              </p>
                            ))}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              ) : null}
            </div>
          </div>

          {personView && detail && (
            <PersonModal
              contact={personView}
              companyName={detail.lead.name}
              companyLocation={detail.lead.location}
              photoUrl={personViewSource?.contactOut?.photoUrl ?? null}
              profile={personViewSource?.contactOut ?? null}
              evidenceUrl={personViewSource?.evidenceUrl ?? null}
              reason={personViewSource?.reason ?? null}
              findingEmail={findingEmailId === personView.id}
              onClose={() => setPersonViewId(null)}
              onFindEmail={() => {
                setPersonViewId(null);
                void findEmail(personView);
                scrollToComposer();
              }}
              onSaveManualEmails={(emails) => {
                setPersonViewId(null);
                void findEmail(personView, { emails });
                scrollToComposer();
              }}
              onSelectEmail={(email) => {
                setPersonViewId(null);
                void findEmail(personView, { primary: email });
                scrollToComposer();
              }}
              onSavePhone={(phone) => saveManualPhone(personView, phone)}
              onWrite={() => {
                setPersonViewId(null);
                selectContact(personView, { scroll: true });
              }}
            />
          )}
        </div>,
        document.body
      )}

      <PromptEditor
        open={composerEditor === "body" && Boolean(draft)}
        onClose={() => setComposerEditor(null)}
        onSave={(value) => {
          setDraft((current) => (current ? { ...current, body: value } : current));
          setComposerEditor(null);
        }}
        title="Write your outreach email"
        eyebrow="MESSAGE"
        subtitle="Edit in a focused full-screen surface. Nothing sends until you review and press send."
        value={draft?.body ?? ""}
        maxLength={10000}
        saveLabel="Use this message"
        placeholder="Write your message"
      />

      <PromptEditor
        open={composerEditor === "followUp" && Boolean(draft)}
        onClose={() => setComposerEditor(null)}
        onSave={(value) => {
          setDraft((current) => (current ? { ...current, followUpBody: value } : current));
          setComposerEditor(null);
        }}
        title="Write your follow-up"
        eyebrow="AUTOMATIC FOLLOW-UP"
        subtitle="Sent only if there is no reply in the Gmail thread. Keep it short and reference your first note."
        value={draft?.followUpBody ?? ""}
        maxLength={4000}
        saveLabel="Use this follow-up"
        placeholder="Hi {{firstName}}, …"
      />

      <SendingOverlay
        open={findingAutoLookup}
        eyebrow={drafting ? "WRITING DRAFT" : "FINDING EMAIL"}
        statusLabel={drafting ? "Writing" : "Searching"}
        icon={Search}
        title={
          drafting && findingContact
            ? `Writing ${findingContact.firstName}'s email`
            : findingContact
              ? `Finding ${findingContact.firstName}'s work email`
              : "Finding the work email"
        }
        subtitle={
          drafting && findingContact
            ? `Email found — writing a personal draft for ${findingContact.fullName} from your resume.`
            : findingContact && detail
              ? `Searching verified profiles for ${findingContact.fullName} at ${detail.lead.name} — this can take a few seconds.`
              : "Searching verified work profiles — this can take a few seconds."
        }
        steps={[
          "Searching work profiles at this company",
          "Verifying the email address",
          "Saving it to this person",
          "Writing your draft next"
        ]}
        stepIntervalMs={1700}
      />

      {draft && selectedContact && detail && (
        <SendEmailDialog
          open={sendConfirmOpen}
          title={
            selectedSendEmails.length > 1
              ? `Send this email to ${selectedSendEmails.length} addresses?`
              : `Send this email to ${selectedContact.fullName}?`
          }
          description="Review the recipient, subject and message one last time before it leaves."
          recipients={selectedSendEmails.map((email) =>
            selectedSendEmails.length > 1 ? email : `${selectedContact.fullName} <${email}>`
          )}
          subject={draft.subject}
          body={draft.body}
          senderEmail={detail.emailAccount?.email}
          resumeFileName={detail.resumeFileName}
          resumeAttached
          followUpNote="Automatic follow-up in 4 days if there's no reply"
          note={
            selectedSendEmails.length > 1
              ? "Each ticked address gets its own copy and its own follow-up."
              : undefined
          }
          busy={sending}
          onCancel={() => {
            if (!sending) setSendConfirmOpen(false);
          }}
          onConfirm={() => {
            setSendConfirmOpen(false);
            void sendEmail();
          }}
        />
      )}

      <SendingOverlay
        open={sending}
        eyebrow="SENDING"
        statusLabel="Sending"
        title={selectedSendEmails.length > 1 ? `Sending to all ${selectedSendEmails.length} emails` : "Sending your email"}
        subtitle={
          selectedSendEmails.length > 1
            ? `${selectedSendEmails.length} addresses for ${selectedContact?.fullName ?? "your contact"} — each gets its own copy and follow-up`
            : `To ${selectedContact?.fullName ?? "your contact"} at ${selectedContact?.email ?? "the selected address"}`
        }
        rows={
          selectedSendEmails.length > 1
            ? [{ label: "To", value: `${selectedSendEmails.length} recipients · ${selectedContact?.fullName ?? "your contact"}` }]
            : selectedContact?.email
              ? [{ label: "To", value: `${selectedContact.fullName} <${selectedContact.email}>` }]
              : undefined
        }
        attachmentName={detail?.resumeFileName ?? null}
        steps={[
          "Preparing your message",
          "Attaching your resume",
          "Sending from your Gmail",
          "Scheduling the follow-up"
        ]}
        footnote={
          selectedSendEmails.length > 1
            ? "Each ticked address gets its own copy and follow-up. Keep this tab open."
            : "Sending from your Gmail with your resume attached. Keep this tab open."
        }
      />
    </main>
  );
}
