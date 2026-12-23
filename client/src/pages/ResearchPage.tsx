import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { request, uploadFile } from "../lib/api.js";
import { toast } from "../lib/feedback.js";
import {
  clearFinishedResearchRun,
  getResearchRunState,
  hasResearchRunState,
  startResearchRun,
  type ResearchRunResponse
} from "../lib/research-run-store.js";
import type { ResearchFilters, ResearchModel, ResearchRun, ResearchRunSummary, ResumeProfile, ResumeRecord } from "../types/research.js";
import { Glyph } from "../components/Glyph.js";
import { AlertCircle, ArrowLeft, ArrowRight, BadgeCheck, Building2, Check, Circle, Compass, Database, Expand, Eye, FileText, Fish, Globe, ListChecks, MapPin, RefreshCw, RotateCcw, Search, Server, ShieldCheck, SlidersHorizontal, Sparkles, Target } from "lucide-react";
import { ResumePickerModal } from "../components/ResumePickerModal.js";
import { PromptEditor } from "../components/PromptEditor.js";
import { FullscreenModal } from "../components/FullscreenModal.js";
import { CompanyLogo } from "../components/CompanyLogo.js";
import { BrandSelect } from "../components/BrandSelect.js";
import { YCombinatorIcon, LinkedInIcon } from "../components/Icons.js";
import type { CompanyEnrichment } from "../types/research.js";
import type { BillingSummary } from "../lib/billing-api.js";
import type { User } from "../types/user.js";

type ModelReadiness = {
  models: ResearchModel[];
  aiConfigured: boolean;
  searchConfigured: boolean;
};

const defaultModel = "google/gemini-2.5-flash";
type ResearchStep = "resume" | "search" | "results";
const researchStepOrder: ResearchStep[] = ["resume", "search", "results"];

/**
 * On-device draft so leaving Research (Companies, Contacts, browser Back…)
 * and returning restores the exact previous state: brief, filters, model,
 * profile edits, the step you were on, and the results you were viewing —
 * the same forward/back behaviour as the outreach composer.
 */
type ResearchDraft = {
  prompt?: string;
  maxTeamSize?: string;
  industries?: string;
  locations?: string;
  remoteFriendly?: boolean;
  resultLimit?: string;
  selectedModel?: string;
  step?: ResearchStep;
  reviewingCriteria?: boolean;
  completedRunId?: string | null;
  profileDraft?: ResumeProfile | null;
  editingProfile?: boolean;
};

function readResearchDraft(key: string): ResearchDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResearchDraft;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

const briefPresets = [
  {
    label: "Remote SaaS",
    text: "Find 10-15 remote-friendly B2B SaaS product companies (Seed to Series B) where a full-stack TypeScript/React/Node engineer can own features end to end and work directly with product and design. Skip agencies, consultancies and outsourcing shops."
  },
  {
    label: "Climate tech",
    text: "Find early-stage climate and energy software product companies building for renewable energy, the grid or decarbonisation, where full-stack TypeScript, React and Node.js experience is directly useful. Skip consultancies and non-software companies."
  },
  {
    label: "AI products",
    text: "Find product companies building practical AI applications where I can contribute across backend systems, frontend product work and third-party model integrations. Prefer small teams shipping a real product; skip AI consultancies and agencies."
  },
  {
    label: "Fintech",
    text: "Find growing fintech product companies where my TypeScript, React, Node.js, PostgreSQL and AWS experience fits their platform work. Prefer real product teams over agencies, staffing firms and consultancies."
  }
];

const researchStepLabels = [
  "Generating the research prompt from your resume & filters",
  "Searching live sources across official sites, YC, Wellfound, LinkedIn & job boards",
  "Switching to the backup provider automatically if one struggles",
  "Extracting company, funding, founder & hiring details",
  "Calculating your resume-grounded match score"
];

/** Lines typed out live under the spinner, one per research stage. */
const researchStreamMessages = [
  "Building your research prompt from your resume and filters…",
  "Searching live sources — official sites, YC, Wellfound, LinkedIn…",
  "Backup provider standing by in case the first search struggles…",
  "Pulling funding, founders, team size and hiring signals…",
  "Scoring every match against your resume…"
];

/** Providers appear only when their stage actually kicks in. */
const researchProviders = [
  { name: "TinyFish", stage: 1, icon: Fish },
  { name: "Steel.dev", stage: 2, icon: Server },
  { name: "Tavily", stage: 3, icon: Globe }
] as const;

const researchStepIcons = [FileText, Search, RefreshCw, Database, Target];

function splitList(value: string) {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function splitLines(value: string) {
  return value.split("\n").map((item) => item.trim()).filter(Boolean);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function hiringSignal(evidence: ResearchRun["companies"][number]["evidence"]) {
  const text = evidence.map((source) => `${source.title} ${source.content}`).join(" ");
  const hasJobSource = evidence.some((source) =>
    /(?:wellfound\.com\/jobs|jobs\.ashbyhq\.com|boards\.greenhouse\.io|jobs\.lever\.co|\/careers?(?:\/|$))/i.test(source.url)
  );
  if (hasJobSource || /\b(apply now|apply for|job opening|open role|open position|currently hiring|we're hiring|we are hiring|vacancy|careers at)\b/i.test(text)) {
    return "Hiring or job-listing signal found — verify it is still active";
  }
  if (/\b(no open roles|no current openings|no vacancies|not currently hiring)\b/i.test(text)) {
    return "A source says there are no open roles";
  }
  return "No public job listing verified — direct contact may still be worthwhile";
}

export function ResearchPage({
  user,
  billing,
  onRefreshBilling,
  onUpgrade,
  onOpenCompanies,
  onOpenCompany
}: {
  user: User;
  billing: BillingSummary | null;
  onRefreshBilling: () => void;
  onUpgrade: () => void;
  onOpenCompanies: () => void;
  onOpenCompany: (leadId: string) => void;
}) {
  const draftKey = `applyemail:research-draft:v1:${user.id}`;
  // "New search" deep link: clear the saved draft before it is read so the
  // workspace opens on a genuinely fresh brief instead of the previous chat.
  const startingFresh = new URLSearchParams(window.location.search).get("new") === "1";
  if (startingFresh) {
    window.localStorage.removeItem(draftKey);
    clearFinishedResearchRun(user.id);
  }
  const savedDraftRef = useRef<ResearchDraft | null | undefined>(undefined);
  if (savedDraftRef.current === undefined) savedDraftRef.current = startingFresh ? null : readResearchDraft(draftKey);
  const savedDraft = savedDraftRef.current;
  const hydratedRef = useRef(false);
  const openedRunFromUrl = useRef(false);
  const [resume, setResume] = useState<ResumeRecord | null>(null);
  const [profileDraft, setProfileDraft] = useState<ResumeProfile | null>(null);
  const [editingProfile, setEditingProfile] = useState(savedDraft?.editingProfile ?? false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMessage, setProfileMessage] = useState("");
  const [models, setModels] = useState<ModelReadiness | null>(null);
  const [runs, setRuns] = useState<ResearchRunSummary[]>([]);
  const [selectedModel, setSelectedModel] = useState(savedDraft?.selectedModel || defaultModel);
  const [prompt, setPrompt] = useState(savedDraft?.prompt ?? "");
  const [maxTeamSize, setMaxTeamSize] = useState(savedDraft?.maxTeamSize ?? "");
  const [industries, setIndustries] = useState(savedDraft?.industries ?? "");
  const [locations, setLocations] = useState(savedDraft?.locations ?? "");
  const [remoteFriendly, setRemoteFriendly] = useState(savedDraft?.remoteFriendly ?? false);
  const [resultLimit, setResultLimit] = useState(savedDraft?.resultLimit ?? "10");
  const [loadingPage, setLoadingPage] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [researching, setResearching] = useState(false);
  const [researchStage, setResearchStage] = useState(0);
  const [streamedText, setStreamedText] = useState("");
  const [providersUsed, setProvidersUsed] = useState<string[]>([]);
  const researchStageTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [completedRun, setCompletedRun] = useState<ResearchRun | null>(null);
  const [openingRunId, setOpeningRunId] = useState("");
  const [error, setError] = useState("");
  const [activeStep, setActiveStep] = useState<ResearchStep>(
    savedDraft?.step && researchStepOrder.includes(savedDraft.step) ? savedDraft.step : "resume"
  );
  const [resumeError, setResumeError] = useState("");
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [preferencesMessage, setPreferencesMessage] = useState("");
  const [reviewingCriteria, setReviewingCriteria] = useState(Boolean(savedDraft?.reviewingCriteria && savedDraft?.prompt?.trim()));
  const [limitReached, setLimitReached] = useState(false);
  const [resumeModalOpen, setResumeModalOpen] = useState(false);
  const [promptEditorOpen, setPromptEditorOpen] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(false);
  const resumeStepRef = useRef<HTMLElement>(null);
  const searchStepRef = useRef<HTMLElement>(null);
  const resultsStepRef = useRef<HTMLElement>(null);

  const modelOptions = useMemo(() => models?.models ?? [], [models]);

  const hasResults = Boolean(completedRun);

  function canGoToStep(step: ResearchStep) {
    if (step === "resume") return true;
    if (step === "search") return loadingPage || Boolean(resume);
    return loadingPage || researching || hasResults;
  }

  function jumpToStep(step: ResearchStep) {
    // Same guarded forward/back rules as the outreach composer: never land
    // on a step whose input doesn't exist yet — explain and go to the
    // step that unblocks it instead.
    if (step === "search" && !resume && !loadingPage) {
      toast.info("Add your resume first", { description: "Your resume powers the company matching. Upload it in Step 1, then set your search." });
      setActiveStep("resume");
      resumeStepRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (step === "results" && !completedRun && !researching && !loadingPage) {
      toast.info("No results yet", { description: "Review your brief in Step 2 and run a search — matches will appear here." });
      const fallback: ResearchStep = resume ? "search" : "resume";
      setActiveStep(fallback);
      (fallback === "search" ? searchStepRef.current : resumeStepRef.current)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setActiveStep(step);
    const target = {
      resume: resumeStepRef.current,
      search: searchStepRef.current,
      results: resultsStepRef.current
    }[step];
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Streaming typewriter: each research stage types its status line live,
  // character by character, then holds with a blinking cursor.
  useEffect(() => {
    if (!researching) {
      setStreamedText("");
      return;
    }
    const full = researchStreamMessages[Math.min(researchStage, researchStreamMessages.length - 1)];
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStreamedText(full);
      return;
    }
    setStreamedText("");
    let index = 0;
    const timer = window.setInterval(() => {
      index += 2;
      setStreamedText(full.slice(0, index));
      if (index >= full.length) window.clearInterval(timer);
    }, 16);
    return () => window.clearInterval(timer);
  }, [researching, researchStage]);

  // Save the working draft whenever anything changes (after the initial
  // server load, so defaults never overwrite a restored draft).
  useEffect(() => {
    if (!hydratedRef.current) return;
    const draft: ResearchDraft = {
      prompt,
      maxTeamSize,
      industries,
      locations,
      remoteFriendly,
      resultLimit,
      selectedModel,
      step: activeStep,
      reviewingCriteria,
      completedRunId: completedRun?.id ?? null,
      profileDraft,
      editingProfile
    };
    try {
      window.localStorage.setItem(draftKey, JSON.stringify(draft));
    } catch {
      // Storage unavailable (private mode / quota) — the page still works.
    }
  }, [
    draftKey, prompt, maxTeamSize, industries, locations, remoteFriendly, resultLimit,
    selectedModel, activeStep, reviewingCriteria, completedRun?.id, profileDraft, editingProfile
  ]);

  // Scroll-spy: the active step follows whichever section is in view, so
  // scrolling back up / down behaves like previous-forward navigation.
  useEffect(() => {
    const sections: [ResearchStep, HTMLElement | null][] = [
      ["resume", resumeStepRef.current],
      ["search", searchStepRef.current],
      ["results", resultsStepRef.current]
    ];
    if (sections.some(([, element]) => !element)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const match = sections.find(([, element]) => element === entry.target);
          if (match) setActiveStep(match[0]);
        });
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0 }
    );
    sections.forEach(([, element]) => observer.observe(element!));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    // A live or just-finished background run is newer than the saved draft;
    // the reattach effect below restores it once the page mounts again.
    const storeHasRun = hasResearchRunState(user.id);
    void Promise.allSettled([
      request<{ resume: ResumeRecord | null }>("/research/resume"),
      request<{ runs: ResearchRunSummary[] }>("/research/runs"),
      request<ModelReadiness>("/research/models"),
      request<{ preferences: ResearchFilters }>("/research/preferences")
    ]).then(([resumeResult, runResult, readiness, preferencesResult]) => {
      if (!active) return;
      const failures: string[] = [];
      if (resumeResult.status === "fulfilled") {
        setResume(resumeResult.value.resume);
        // A restored on-device draft wins over server defaults so returning
        // to this page never loses unsaved edits.
        setProfileDraft(savedDraft?.profileDraft ?? resumeResult.value.resume?.profile ?? null);
        if (!savedDraft?.prompt && !startingFresh) setPrompt(resumeResult.value.resume?.suggestedPrompt ?? "");
        if (savedDraft?.step === "search" && resumeResult.value.resume) setActiveStep("search");
      } else {
        failures.push(resumeResult.reason instanceof Error ? resumeResult.reason.message : "Could not load your resume.");
      }
      if (runResult.status === "fulfilled") {
        setRuns(runResult.value.runs);
        const restoreRunId = storeHasRun ? null : savedDraft?.completedRunId;
        const restoreSummary = restoreRunId
          ? runResult.value.runs.find((run) => run.id === restoreRunId)
          : undefined;
        if (restoreSummary && restoreSummary.status === "COMPLETED") {
          void request<{ run: ResearchRun }>(`/research/runs/${encodeURIComponent(restoreSummary.id)}`)
            .then((restored) => {
              if (!active) return;
              setCompletedRun(restored.run);
              if (savedDraft?.step === "results") setActiveStep("results");
            })
            .catch(() => {
              // Recent searches still list it — one click reopens it.
            });
        }
      } else {
        failures.push(runResult.reason instanceof Error ? runResult.reason.message : "Could not load recent research chats.");
      }
      if (readiness.status === "fulfilled") {
        setModels(readiness.value);
        setSelectedModel(
          readiness.value.models.some((model) => model.id === savedDraft?.selectedModel)
            ? (savedDraft!.selectedModel as string)
            : readiness.value.models.find((model) => model.id === defaultModel)?.id ?? readiness.value.models[0]?.id ?? defaultModel
        );
      } else {
        failures.push(readiness.reason instanceof Error ? readiness.reason.message : "Could not load AI model configuration.");
      }
      const hasSavedFilters = savedDraft && (
        savedDraft.maxTeamSize !== undefined || savedDraft.industries !== undefined ||
        savedDraft.locations !== undefined || savedDraft.remoteFriendly !== undefined ||
        savedDraft.resultLimit !== undefined
      );
      if (preferencesResult.status === "fulfilled" && !hasSavedFilters) {
        setMaxTeamSize(preferencesResult.value.preferences.maxTeamSize?.toString() ?? "");
        setIndustries(preferencesResult.value.preferences.industries.join(", "));
        setLocations(preferencesResult.value.preferences.locations.join(", "));
        setRemoteFriendly(preferencesResult.value.preferences.remoteFriendly);
        setResultLimit(Math.max(10, preferencesResult.value.preferences.resultLimit).toString());
      } else if (preferencesResult.status === "rejected") {
        failures.push(preferencesResult.reason instanceof Error ? preferencesResult.reason.message : "Could not load your saved research preferences.");
      }
      if (failures.length > 0) {
        setError(failures.join(" "));
        toast.error(failures[0], { description: "Some saved workspace data couldn't be loaded. Reload the page to try again." });
      }
    }).finally(() => {
      if (active) {
        hydratedRef.current = true;
        setLoadingPage(false);
        if (startingFresh) {
          window.history.replaceState({}, "", "/workspace");
          setPrompt("");
          setCompletedRun(null);
          setActiveStep("resume");
        }
      }
    });
    return () => { active = false; };
  }, []);

  async function handleUploadFile(file: File) {
    setResumeError("");
    if (!/\.(pdf|docx)$/i.test(file.name)) {
      setResumeError("Choose a PDF or DOCX resume.");
      toast.error("Choose a PDF or DOCX resume.");
      return false;
    }
    if (file.size > 8 * 1024 * 1024) {
      setResumeError("Resume files must be 8 MB or smaller.");
      toast.error("Resume files must be 8 MB or smaller.");
      return false;
    }
    if (!models?.aiConfigured) {
      setResumeError("Resume analysis is not configured. Add an OpenAI or Gemini API key to server/.env first.");
      toast.error("Resume analysis is not configured yet.");
      return false;
    }
    setUploading(true);
    try {
      const result = await uploadFile<{ resume: ResumeRecord }>("/research/resume", file, selectedModel);
      setResume(result.resume);
      setProfileDraft(result.resume.profile);
      setPrompt(result.resume.suggestedPrompt);
      setResumeError("");
      setActiveStep("search");
      toast.success("Resume analyzed — your profile is ready.", {
        description: "We drafted a research brief from your experience. Review it in Step 2."
      });
      window.setTimeout(() => {
        searchStepRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 120);
      return true;
    } catch (uploadError) {
      const message = uploadError instanceof Error ? uploadError.message : "Could not analyze this resume.";
      setResumeError(message);
      toast.error(message, { description: "Check the file and try uploading again." });
      return false;
    } finally {
      setUploading(false);
    }
  }

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await handleUploadFile(file);
  }

  function updateProfileDraft<K extends keyof ResumeProfile>(key: K, value: ResumeProfile[K]) {
    setProfileDraft((current) => current ? { ...current, [key]: value } : current);
  }

  async function saveResumeProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profileDraft) return;
    const refreshSuggestedPrompt = !resume || prompt === resume.suggestedPrompt;
    setSavingProfile(true);
    setResumeError("");
    setProfileMessage("");
    try {
      const result = await request<{ resume: ResumeRecord }>("/research/resume/profile", {
        method: "PATCH",
        body: JSON.stringify(profileDraft)
      });
      setResume(result.resume);
      setProfileDraft(result.resume.profile);
      if (refreshSuggestedPrompt) setPrompt(result.resume.suggestedPrompt);
      setEditingProfile(false);
      setProfileMessage(refreshSuggestedPrompt
        ? "Resume profile saved and your suggested brief was refreshed."
        : "Resume profile saved. Your edited search brief was kept.");
      toast.success("Resume profile saved.");
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : "Could not save your resume profile.";
      setResumeError(message);
      toast.error(message);
    } finally {
      setSavingProfile(false);
    }
  }

  async function saveResearchPreferences() {
    setSavingPreferences(true);
    setPreferencesMessage("");
    setError("");
    const preferences: ResearchFilters = {
      maxTeamSize: maxTeamSize.trim() ? Number(maxTeamSize) : null,
      industries: splitList(industries),
      locations: splitList(locations),
      remoteFriendly,
      resultLimit: Number(resultLimit)
    };
    try {
      const result = await request<{ preferences: ResearchFilters }>("/research/preferences", {
        method: "PUT",
        body: JSON.stringify(preferences)
      });
      setMaxTeamSize(result.preferences.maxTeamSize?.toString() ?? "");
      setIndustries(result.preferences.industries.join(", "));
      setLocations(result.preferences.locations.join(", "));
      setRemoteFriendly(result.preferences.remoteFriendly);
      setResultLimit(result.preferences.resultLimit.toString());
      setPreferencesMessage("Search preferences saved for your next search.");
      toast.success("Search preferences saved.");
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : "Could not save your search preferences.";
      setError(message);
      toast.error(message, { description: "Your filters are still saved as a draft on this device." });
    } finally {
      setSavingPreferences(false);
    }
  }

  function applyRunResult(result: ResearchRunResponse) {
    setProvidersUsed(result.providersUsed ?? []);
    setCompletedRun(result.run);
    setRuns((current) => [{
      id: result.run.id,
      prompt: result.run.prompt,
      filters: result.run.filters,
      modelId: result.run.modelId,
      status: result.run.status,
      error: result.run.error,
      createdAt: result.run.createdAt,
      companyCount: result.run.companies.length
    }, ...current.filter((run) => run.id !== result.run.id)].slice(0, 20));
  }

  function applyRunError(researchError: unknown) {
    const message = researchError instanceof Error ? researchError.message : "Company research could not be completed.";
    const code = (researchError as Error & { code?: string }).code;
    const limitHit = code === "RESEARCH_LIMIT";
    setLimitReached(limitHit);
    setError(message);
    // Pull the latest history so a failed run doesn't leave stale chips.
    void request<{ runs: ResearchRunSummary[] }>("/research/runs")
      .then((history) => setRuns(history.runs))
      .catch(() => undefined);
  }

  // A run started before a sidebar detour keeps going in the background store.
  // On returning to this page, pick its progress — or its finished result —
  // back up instead of making the user think the search was lost.
  useEffect(() => {
    const state = getResearchRunState(user.id);
    if (state.active) {
      setResearching(true);
      setActiveStep("results");
      setError("");
      setLimitReached(false);
      const elapsed = Date.now() - state.active.startedAt;
      setResearchStage(Math.min(4, Math.floor(elapsed / 5500)));
      if (researchStageTimer.current) clearInterval(researchStageTimer.current);
      researchStageTimer.current = setInterval(() => {
        setResearchStage((stage) => (stage >= 4 ? stage : stage + 1));
      }, 5500);
      let cancelled = false;
      void state.active.promise
        .then((result) => {
          if (!cancelled) applyRunResult(result);
        })
        .catch((researchError: unknown) => {
          if (!cancelled) applyRunError(researchError);
        })
        .finally(() => {
          if (cancelled) return;
          if (researchStageTimer.current) {
            clearInterval(researchStageTimer.current);
            researchStageTimer.current = null;
          }
          setResearching(false);
          onRefreshBilling();
        });
      return () => {
        cancelled = true;
        if (researchStageTimer.current) {
          clearInterval(researchStageTimer.current);
          researchStageTimer.current = null;
        }
      };
    }
    if (state.finished) {
      setActiveStep("results");
      setError("");
      setLimitReached(false);
      applyRunResult(state.finished.result);
      return;
    }
    if (state.failed) {
      setActiveStep("results");
      setLimitReached(state.failed.code === "RESEARCH_LIMIT");
      setError(state.failed.message);
    }
  }, [user.id]);

  async function startResearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reviewingCriteria) {
      setReviewingCriteria(true);
      jumpToStep("search");
      return;
    }

    const monthlyLimit = billing?.limits.monthlySearches ?? null;
    const dailyLimit = billing?.limits.dailySearches ?? null;
    const overMonthly = Boolean(
      billing && !billing.isAdmin && monthlyLimit !== null &&
      billing.usage.monthlySearches >= monthlyLimit
    );
    const overDaily = Boolean(
      billing && !billing.isAdmin && dailyLimit !== null &&
      billing.usage.dailySearches >= dailyLimit
    );
    if (overMonthly || overDaily) {
      const resetDate = billing
        ? new Date(billing.usage.resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })
        : "the start of your next period";
      const message = overDaily
        ? `You've reached the daily limit of ${dailyLimit} searches. Try again tomorrow.`
        : `You've used all ${monthlyLimit} ${billing?.planName ?? ""} searches for this period. They reset on ${resetDate}.`;
      setLimitReached(true);
      setError(message);
      toast.error(message, { description: "See plans to keep searching now, or wait for your allowance to reset." });
      jumpToStep("search");
      return;
    }

    setLimitReached(false);
    setError("");
    setResumeError("");
    setReviewingCriteria(false);
    setCompletedRun(null);
    setResearching(true);
    setResearchStage(0);
    setProvidersUsed([]);
    setActiveStep("results");
    window.setTimeout(() => {
      resultsStepRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    if (researchStageTimer.current) clearInterval(researchStageTimer.current);
    researchStageTimer.current = setInterval(() => {
      setResearchStage((stage) => (stage >= 4 ? stage : stage + 1));
    }, 5500);
    try {
      const result = await startResearchRun(user.id, {
        prompt,
        modelId: selectedModel,
        filters: {
          maxTeamSize: maxTeamSize.trim() ? Number(maxTeamSize) : null,
          industries: splitList(industries),
          locations: splitList(locations),
          remoteFriendly,
          resultLimit: Number(resultLimit)
        }
      });
      applyRunResult(result);
    } catch (researchError) {
      applyRunError(researchError);
    } finally {
      if (researchStageTimer.current) {
        clearInterval(researchStageTimer.current);
        researchStageTimer.current = null;
      }
      setResearching(false);
      onRefreshBilling();
    }
  }

  async function openRun(run: ResearchRunSummary) {
    clearFinishedResearchRun(user.id);
    setPrompt(run.prompt);
    setSelectedModel(models?.models.some((model) => model.id === run.modelId)
      ? run.modelId
      : models?.models[0]?.id ?? run.modelId);
    setMaxTeamSize(run.filters.maxTeamSize?.toString() ?? "");
    setIndustries(run.filters.industries.join(", "));
    setLocations(run.filters.locations.join(", "));
    setRemoteFriendly(run.filters.remoteFriendly);
    setResultLimit(Math.max(10, run.filters.resultLimit).toString());
    setOpeningRunId(run.id);
    if (run.status === "COMPLETED") {
      try {
        const result = await request<{ run: ResearchRun }>(`/research/runs/${encodeURIComponent(run.id)}`);
        setCompletedRun(result.run);
      } catch (openError) {
        const message = openError instanceof Error ? openError.message : "Could not open this research chat.";
        setError(message);
        toast.error(message, { description: "Try opening it again from Recent chats in the sidebar." });
        setOpeningRunId("");
        return;
      }
    } else {
      setCompletedRun({ ...run, companies: [] });
    }
    setError("");
    setOpeningRunId("");
    setActiveStep("results");
    window.setTimeout(() => {
      resultsStepRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  }

  function startNewSearch() {
    clearFinishedResearchRun(user.id);
    setPrompt("");
    setMaxTeamSize("");
    setIndustries("");
    setLocations("");
    setRemoteFriendly(false);
    setResultLimit("10");
    setReviewingCriteria(false);
    setCompletedRun(null);
    setError("");
    setResumeError("");
    setLimitReached(false);
    setPreferencesMessage("");
    setProfileMessage("");
    window.history.replaceState({}, "", "/workspace");
    const target: ResearchStep = resume ? "search" : "resume";
    setActiveStep(target);
    window.setTimeout(() => {
      (target === "search" ? searchStepRef.current : resumeStepRef.current)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    toast.success("Fresh search ready", {
      description: resume
        ? "Your resume is kept — write a new brief for your next target list."
        : "Add your resume to start matching against your experience."
    });
  }

  // Deep link from the sidebar's Recent chats list.
  useEffect(() => {
    if (loadingPage || openedRunFromUrl.current) return;
    const runId = new URLSearchParams(window.location.search).get("run");
    if (!runId) {
      openedRunFromUrl.current = true;
      return;
    }
    const run = runs.find((item) => item.id === runId);
    if (!run) return;
    openedRunFromUrl.current = true;
    void openRun(run);
  }, [loadingPage, runs]);

  const monthlyLimit = billing?.limits.monthlySearches ?? null;
  const monthlyUsed = billing?.usage.monthlySearches ?? 0;
  const monthlyPercent = monthlyLimit ? Math.min(100, Math.round((monthlyUsed / monthlyLimit) * 100)) : 0;
  const dailyLimit = billing?.limits.dailySearches ?? null;
  const dailyUsed = billing?.usage.dailySearches ?? 0;
  const outOfSearches = Boolean(
    billing && !billing.isAdmin && monthlyLimit !== null && monthlyUsed >= monthlyLimit
  );
  const outOfDailySearches = Boolean(
    billing && !billing.isAdmin && dailyLimit !== null && dailyUsed >= dailyLimit
  );
  const usageLimited = outOfSearches || outOfDailySearches || limitReached;
  const showUpgradeBanner = Boolean(billing && !billing.isAdmin && (!billing.premium || usageLimited));
  const resetLabel = billing
    ? new Date(billing.usage.resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : "";

  const briefReady = prompt.trim().length >= 10;
  const filtersActive = Boolean(maxTeamSize.trim() || industries.trim() || locations.trim() || remoteFriendly);
  const aiReady = Boolean(models?.aiConfigured && models.searchConfigured);
  const readinessItems: { key: string; label: string; hint: string; done: boolean; step: ResearchStep }[] = [
    {
      key: "resume",
      label: "Resume profile",
      hint: resume ? "Skills and experience extracted" : "Upload a PDF or DOCX resume",
      done: Boolean(resume),
      step: "resume"
    },
    {
      key: "brief",
      label: "Research brief",
      hint: briefReady ? "Ready to guide your search" : "Describe the companies you want",
      done: briefReady,
      step: "search"
    },
    {
      key: "providers",
      label: "AI & live search",
      hint: aiReady ? "Providers connected" : "Waiting for API configuration",
      done: aiReady,
      step: "search"
    }
  ];
  const readinessDone = readinessItems.filter((item) => item.done).length;
  const readinessPercent = Math.round((readinessDone / readinessItems.length) * 100);
  const currentStepIndex = researchStepOrder.indexOf(activeStep) + 1;
  const nextReadiness = readinessItems.find((item) => !item.done);
  const profileInitials = (resume?.profile.fullName || user.name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  return (
    <main className="workspace-ui app-aurora rp-page min-h-screen pb-24 text-neutral-900 sm:pb-0">
      <div className="mx-auto w-full max-w-7xl px-5 py-6 max-sm:px-4 max-sm:py-5 sm:px-6 sm:py-8">
        <header className="rp-intro">
          <div className="rp-intro-copy">
            <p className="rp-intro-kicker">Company research</p>
            <h1 className="rp-intro-title">Find companies that fit you</h1>
            <p className="rp-intro-sub">
              Upload your resume, describe the kind of company you want, and review real matches with links you can check yourself.
            </p>
          </div>
          <div className="rp-intro-actions">
            <button type="button" onClick={onOpenCompanies} className="rp-intro-btn">
              <Glyph icon={Building2} size={15} />
              Saved companies
            </button>
            <button type="button" onClick={startNewSearch} className="rp-intro-btn is-primary">
              <Glyph icon={RotateCcw} size={14} />
              New search
            </button>
          </div>
        </header>

        {showUpgradeBanner && billing && (
          <div className={`upgrade-banner mt-4 ${usageLimited ? "is-limit" : ""}`}>
            <span className="upgrade-banner-icon" aria-hidden="true">
              <Glyph icon={Sparkles} size={17} />
            </span>
            <div className="upgrade-banner-copy">
              <p className="upgrade-banner-title">
                {outOfDailySearches && !outOfSearches
                  ? `You've reached the ${dailyLimit}-search daily limit`
                  : usageLimited
                    ? `You've used all ${monthlyLimit} ${billing.planName} searches this period`
                    : billing.premium
                      ? `${billing.planName} plan · ${billing.usage.remainingSearches ?? 0} searches left`
                      : `Free plan · ${billing.usage.remainingSearches ?? 0} of ${monthlyLimit} searches left this month`}
              </p>
              <p className="upgrade-banner-body">
                {outOfDailySearches && !outOfSearches
                  ? `Your daily allowance resets tomorrow. Monthly searches ${billing.premium ? "are still available on your plan" : "repeat each month on Free"}.`
                  : usageLimited
                    ? `Your allowance resets on ${resetLabel}. Upgrade now for a larger allowance and keep searching.`
                    : billing.premium
                      ? "Verified emails, sending, and campaigns are unlocked on your plan."
                      : "Upgrade to Starter or Pro to unlock verified emails, phone numbers, sending, campaigns, and follow-ups."}
              </p>
            </div>
            {monthlyLimit !== null && (
              <div
                className="upgrade-banner-track"
                role="progressbar"
                aria-label="Monthly search usage"
                aria-valuemin={0}
                aria-valuemax={monthlyLimit}
                aria-valuenow={monthlyUsed}
              >
                <span style={{ width: `${monthlyPercent}%` }} />
              </div>
            )}
            <div className="upgrade-banner-actions">
              <button
                type="button"
                onClick={onUpgrade}
                className={billing.premium ? "btn-ghost btn-sm" : "btn-primary btn-sm"}
              >
                {billing.premium ? "Manage plan" : "Upgrade plan"}
                <Glyph icon={ArrowRight} size={14} />
              </button>
            </div>
          </div>
        )}

        <nav className="rp-stepper" aria-label="Research steps">
          <div className="rp-stepper-head">
            <span className="rp-stepper-eyebrow">
              <Glyph icon={Compass} size={13} />
              Your research path
            </span>
            <span className="rp-stepper-progress-label">
              Step {currentStepIndex} of {researchStepOrder.length}
            </span>
          </div>
          <ol className="rp-stepper-list">
            {([
              {
                step: "resume" as ResearchStep,
                number: "1",
                label: "Add your resume",
                caption: loadingPage ? "Loading…" : resume ? "Profile ready" : "Start here",
                done: Boolean(resume),
                icon: FileText
              },
              {
                step: "search" as ResearchStep,
                number: "2",
                label: "Set your search",
                caption: completedRun ? "Brief used" : prompt.trim().length >= 10 ? "Brief ready" : "Describe your goals",
                done: Boolean(completedRun),
                icon: SlidersHorizontal
              },
              {
                step: "results" as ResearchStep,
                number: "3",
                label: "Review matches",
                caption: researching ? "Searching live sources" : completedRun ? `${completedRun.companies.length} results` : "Sources included",
                done: completedRun?.status === "COMPLETED",
                icon: Target
              }
            ]).map((item) => {
              const isCurrent = activeStep === item.step;
              const reachable = canGoToStep(item.step);
              const isBusy = item.step === "results" && researching;
              return (
                <li key={item.step} className="rp-step-item min-w-0">
                  <button
                    type="button"
                    onClick={() => jumpToStep(item.step)}
                    disabled={!reachable || (researching && item.step !== "results")}
                    aria-current={isCurrent ? "step" : undefined}
                    aria-label={`Step ${item.number}: ${item.label}`}
                    className={`rp-step ${isCurrent ? "is-current" : ""} ${item.done ? "is-done" : ""} ${isBusy ? "is-busy" : ""}`}
                  >
                    <span className={`rp-step-num ${item.done && !isCurrent ? "is-done" : ""}`}>
                      {item.done && !isCurrent
                        ? <Glyph icon={Check} size={15} strokeWidth={3} />
                        : isBusy
                          ? <span className="rp-step-spinner" aria-hidden="true" />
                          : isCurrent
                            ? <Glyph icon={item.icon} size={16} />
                            : item.number}
                    </span>
                    <span className="rp-step-copy min-w-0 flex-1">
                      <span className="rp-step-label">{item.label}</span>
                      <span className="rp-step-caption">
                        {item.caption}
                        {isBusy && (
                          <span className="rp-step-dots" aria-hidden="true">
                            <i /><i /><i />
                          </span>
                        )}
                      </span>
                    </span>
                    {isCurrent && <span className="rp-step-live" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="rp-stepper-rail" aria-hidden="true">
            {researchStepOrder.map((step, index) => {
              const stepNumber = index + 1;
              return (
                <span
                  key={step}
                  className={`rp-stepper-seg ${stepNumber <= currentStepIndex ? "is-filled" : ""} ${stepNumber === currentStepIndex ? "is-current" : ""}`}
                >
                  <i />
                </span>
              );
            })}
          </div>
        </nav>

        <div className="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="grid min-w-0 gap-5">
            {/* Step 1 — Resume */}
            <section
              id="resume-step"
              ref={resumeStepRef}
              className="rp-card rp-section"
              style={{ "--rp-delay": "40ms" } as CSSProperties}
            >
              <div className="rp-card-head">
                <div className="flex min-w-0 items-start gap-3.5">
                  <span className={`rp-step-badge ${resume ? "is-done" : "is-active"}`}>
                    {resume ? <Glyph icon={Check} size={18} strokeWidth={2.8} /> : <Glyph icon={FileText} size={17} />}
                  </span>
                  <div className="min-w-0">
                    <p className="rp-kicker">Step 1 · Your profile</p>
                    <h2 className="rp-title">Start with your resume</h2>
                    <p className="rp-desc">We use your skills and experience to explain why each company may fit your next move.</p>
                  </div>
                </div>
                <span className={`rp-status ${resume ? "is-ready" : ""}`}>
                  <span className="rp-status-dot" aria-hidden="true" />
                  {resume ? "Profile ready" : "Not added yet"}
                </span>
              </div>

              <div className="rp-card-body">
                {loadingPage ? (
                  <div className="rp-inline-loading" role="status">
                    <span className="rp-spinner is-dark" aria-hidden="true" />
                    <p>Loading your saved resume and workspace…</p>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setResumeModalOpen(true)}
                      className={`rp-upload ${resume ? "is-ready" : ""}`}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-3.5">
                        <span className="rp-upload-icon" aria-hidden="true">
                          <Glyph icon={FileText} size={20} />
                        </span>
                        <span className="min-w-0">
                          <span className="rp-upload-title">
                            {resume ? resume.fileName : "Add your resume to unlock matching"}
                          </span>
                          <span className="rp-upload-sub">
                            {resume
                              ? `${resume.profile.headline || resume.profile.fullName || user.name}${resume.profile.skills.length ? ` · ${resume.profile.skills.slice(0, 4).join(", ")}` : ""}`
                              : "Choose a PDF or DOCX up to 8 MB. Your profile stays editable."}
                          </span>
                        </span>
                      </span>
                      <span className="rp-upload-cta">
                        {uploading ? "Analyzing…" : resume ? "Choose resume" : "Upload resume"}
                      </span>
                    </button>

                    {resume && (
                      <div className="rp-continue-row">
                        <p className="rp-copy-sm text-[#6b6457]">
                          Resume looks good? Continue to describe your ideal companies.
                        </p>
                        <button
                          type="button"
                          onClick={() => jumpToStep("search")}
                          className="btn-primary !min-h-9 !rounded-lg !px-3.5 !text-xs"
                        >
                          Continue to search
                          <Glyph icon={ArrowRight} size={14} />
                        </button>
                      </div>
                    )}
                  </>
                )}

                {resume && (
                  <div className="rp-skill-row">
                    <span className="rp-skill-label">Skills found</span>
                    <div className="flex flex-wrap gap-1.5">
                      {resume.profile.skills.slice(0, 8).map((skill) => (
                        <span className="rp-skill" key={skill}>{skill}</span>
                      ))}
                      {resume.profile.skills.length > 8 && (
                        <span className="rp-skill is-more">+{resume.profile.skills.length - 8} more</span>
                      )}
                    </div>
                  </div>
                )}

                {resume && profileDraft && (
                  <div className="mt-4 border-t border-[#efeae0] pt-4">
                    {!editingProfile ? (
                      <div className="rp-profile-preview">
                        <span className="rp-avatar" aria-hidden="true">{profileInitials}</span>
                        <div className="min-w-0 flex-1">
                          <p className="rp-kicker">Extracted profile</p>
                          <p className="rp-copy-sm mt-1 line-clamp-3 text-[#575044]">
                            {resume.profile.summary || "Review your extracted experience before using it for company matching."}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => { setProfileMessage(""); setEditingProfile(true); }}
                          className="rp-mini-btn shrink-0"
                        >
                          Review or edit
                        </button>
                      </div>
                    ) : (
                      <form className="rp-editor grid gap-3" onSubmit={(event) => void saveResumeProfile(event)}>
                        <div className="flex items-center justify-between gap-2">
                          <p className="rp-editor-title">Review and correct extracted details</p>
                          <span className="rp-editor-note">Changes are used in matching &amp; email sign-off</span>
                        </div>
                        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                          <label className="rp-field">
                            <span className="rp-field-label">Full name</span>
                            <input className="rp-input" value={profileDraft.fullName} onChange={(event) => updateProfileDraft("fullName", event.target.value)} maxLength={120} />
                          </label>
                          <label className="rp-field">
                            <span className="rp-field-label">Headline</span>
                            <input className="rp-input" value={profileDraft.headline} onChange={(event) => updateProfileDraft("headline", event.target.value)} maxLength={200} />
                          </label>
                          <label className="rp-field">
                            <span className="rp-field-label">Location</span>
                            <input className="rp-input" value={profileDraft.location} onChange={(event) => updateProfileDraft("location", event.target.value)} maxLength={160} />
                          </label>
                          <label className="rp-field">
                            <span className="rp-field-label">Years of experience</span>
                            <input className="rp-input" type="number" min="0" max="80" value={profileDraft.yearsExperience ?? ""} onChange={(event) => updateProfileDraft("yearsExperience", event.target.value ? Number(event.target.value) : null)} />
                          </label>
                        </div>
                        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                          <label className="rp-field">
                            <span className="rp-field-label">Current role <span className="rp-field-hint">used in email sign-off</span></span>
                            <input className="rp-input" value={profileDraft.currentRole ?? ""} onChange={(event) => updateProfileDraft("currentRole", event.target.value)} placeholder="Founding Full Stack Engineer" maxLength={160} />
                          </label>
                          <label className="rp-field">
                            <span className="rp-field-label">Email <span className="rp-field-hint">used in email sign-off</span></span>
                            <input className="rp-input" type="email" value={profileDraft.email ?? ""} onChange={(event) => updateProfileDraft("email", event.target.value)} placeholder="you@example.com" maxLength={254} />
                          </label>
                          <label className="rp-field">
                            <span className="rp-field-label">Phone <span className="rp-field-hint">used in email sign-off</span></span>
                            <input className="rp-input" type="tel" value={profileDraft.phone ?? ""} onChange={(event) => updateProfileDraft("phone", event.target.value)} placeholder="+91 …" maxLength={40} />
                          </label>
                        </div>
                        <label className="rp-field">
                          <span className="rp-field-label">Professional summary</span>
                          <textarea className="rp-textarea min-h-20" value={profileDraft.summary} onChange={(event) => updateProfileDraft("summary", event.target.value)} maxLength={1200} />
                        </label>
                        <label className="rp-field">
                          <span className="rp-field-label">Skills <span className="rp-field-hint">comma-separated</span></span>
                          <textarea className="rp-textarea min-h-16" value={profileDraft.skills.join(", ")} onChange={(event) => updateProfileDraft("skills", splitList(event.target.value))} />
                        </label>
                        <label className="rp-field">
                          <span className="rp-field-label">Roles <span className="rp-field-hint">comma-separated</span></span>
                          <textarea className="rp-textarea min-h-16" value={profileDraft.roles.join(", ")} onChange={(event) => updateProfileDraft("roles", splitList(event.target.value))} />
                        </label>
                        <label className="rp-field">
                          <span className="rp-field-label">Industries <span className="rp-field-hint">comma-separated</span></span>
                          <textarea className="rp-textarea min-h-16" value={profileDraft.industries.join(", ")} onChange={(event) => updateProfileDraft("industries", splitList(event.target.value))} />
                        </label>
                        <label className="rp-field">
                          <span className="rp-field-label">Achievements <span className="rp-field-hint">one per line</span></span>
                          <textarea className="rp-textarea min-h-20" value={profileDraft.achievements.join("\n")} onChange={(event) => updateProfileDraft("achievements", splitLines(event.target.value))} />
                        </label>
                        <label className="rp-field">
                          <span className="rp-field-label">Projects <span className="rp-field-hint">one per line</span></span>
                          <textarea className="rp-textarea min-h-20" value={profileDraft.projects.join("\n")} onChange={(event) => updateProfileDraft("projects", splitLines(event.target.value))} />
                        </label>
                        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                          {([
                            ["portfolio", "Portfolio"],
                            ["github", "GitHub"],
                            ["linkedin", "LinkedIn"],
                            ["website", "Website"]
                          ] as const).map(([key, label]) => {
                            const links = profileDraft.links ?? { portfolio: "", github: "", linkedin: "", website: "" };
                            return (
                              <label key={key} className="rp-field">
                                <span className="rp-field-label">{label} <span className="rp-field-hint">used in emails</span></span>
                                <input
                                  className="rp-input"
                                  value={links[key]}
                                  onChange={(event) => updateProfileDraft("links", { ...links, [key]: event.target.value })}
                                  placeholder="https://..."
                                  maxLength={300}
                                />
                              </label>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                          <button type="button" onClick={() => { setProfileDraft(resume.profile); setEditingProfile(false); }} className="btn-ghost !min-h-9 !rounded-lg !px-3 !text-xs">
                            Cancel
                          </button>
                          <button type="submit" disabled={savingProfile} className="btn-primary !min-h-9 !rounded-lg !px-3.5 !text-xs disabled:opacity-50">
                            {savingProfile ? "Saving profile…" : "Save profile"}
                          </button>
                        </div>
                      </form>
                    )}
                    {profileMessage && (
                      <div className="alert alert-success mt-3" role="status">
                        <span className="flex items-start gap-2">
                          <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-[#4f6e44] text-white" aria-hidden="true">
                            <Glyph icon={Check} size={11} strokeWidth={3} />
                          </span>
                          {profileMessage}
                        </span>
                        <button type="button" onClick={() => setProfileMessage("")} className="alert-dismiss" aria-label="Dismiss saved profile message">Dismiss</button>
                      </div>
                    )}
                  </div>
                )}
                {resumeError && <div className="alert alert-error mt-3" role="alert">{resumeError}</div>}
                <p className="rp-note mt-3">
                  Your resume is analyzed by your selected AI provider. Company searches use a compact profile; your full resume is not sent to web search.
                </p>
              </div>
            </section>

            {/* Step 2 — Brief & filters */}
            <section
              id="search-step"
              ref={searchStepRef}
              className="rp-card rp-section"
              style={{ "--rp-delay": "120ms" } as CSSProperties}
            >
              <div className="rp-card-head">
                <div className="flex min-w-0 items-start gap-3.5">
                  <span className={`rp-step-badge ${resume ? "is-active" : ""}`}>
                    {resume ? <Glyph icon={SlidersHorizontal} size={17} /> : "2"}
                  </span>
                  <div className="min-w-0">
                    <p className="rp-kicker">Step 2 · Your brief</p>
                    <h2 className="rp-title">Describe the companies you want to find</h2>
                    <p className="rp-desc">Start from the brief we wrote for you, or pick a focus below. Every word is editable.</p>
                  </div>
                </div>
                <span className={`rp-status ${briefReady ? "is-ready" : ""}`}>
                  <span className="rp-status-dot" aria-hidden="true" />
                  {briefReady ? "Brief ready" : "Draft needed"}
                </span>
              </div>

              <div className="rp-card-body">
                {models && (!models.aiConfigured || !models.searchConfigured) && (
                  <div className="alert alert-warning mb-4">
                    {!models.aiConfigured && <>Configure <code>OPENAI_API_KEY</code> or <code>GEMINI_API_KEY</code>. </>}
                    {!models.searchConfigured && <>Configure <code>TAVILY_API_KEY</code> for live web search. </>}
                    Add them to <code>server/.env</code> and restart the API.
                  </div>
                )}

                <form onSubmit={(event) => void startResearch(event)}>
                  <div className="rp-prompt-panel">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="rp-kicker">Research brief</p>
                        <p className="rp-copy-sm mt-1 text-[#6b6457]">
                          Name the stage, market and must-haves, and say what to skip (agencies, consultancies, job boards). Specific briefs produce stronger matches.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPromptEditorOpen(true)}
                        className="rp-mini-btn shrink-0"
                      >
                        <Glyph icon={Expand} size={13} />
                        Full screen
                      </button>
                    </div>

                    <div
                      className="rp-prompt-wrap mt-3 cursor-text"
                      onClick={(event) => {
                        const target = event.target as HTMLElement;
                        if (target.closest("textarea") || target.closest("button")) return;
                        (document.getElementById("research-prompt") as HTMLTextAreaElement | null)?.focus();
                      }}
                    >
                      <label className="sr-only" htmlFor="research-prompt">Research prompt</label>
                      <textarea
                        id="research-prompt"
                        className="rp-prompt"
                        value={prompt}
                        onChange={(event) => setPrompt(event.target.value)}
                        maxLength={3000}
                        placeholder="Find 10-15 remote-friendly B2B SaaS product companies (Seed to Series B) where a full-stack TypeScript/React/Node engineer can own features end to end. Skip agencies and consultancies."
                        required
                      />
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#ece7dc] pt-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rp-preset-label">
                          <Glyph icon={Sparkles} size={11} /> Presets
                        </span>
                        {briefPresets.map((preset) => {
                          const active = prompt === preset.text;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => setPrompt(preset.text)}
                              className={`rp-preset ${active ? "is-active" : ""}`}
                            >
                              {active && <Glyph icon={Check} size={11} strokeWidth={3} />}
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                      <span className={`rp-counter ${prompt.length > 2700 ? "text-[#a64221]" : "text-[#8a8375]"}`}>
                        {prompt.length.toLocaleString()}/3,000
                      </span>
                    </div>
                  </div>

                  <div className="rp-panel">
                    <div className="rp-panel-head">
                      <div className="flex items-start gap-2.5">
                        <span className="rp-panel-icon" aria-hidden="true">
                          <Glyph icon={SlidersHorizontal} size={16} />
                        </span>
                        <div>
                          <p className="rp-panel-title">Refine your search</p>
                          <p className="rp-panel-sub">Optional — the brief guides relevance, these filters enforce hard limits.</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMaxTeamSize("");
                          setIndustries("");
                          setLocations("");
                          setRemoteFriendly(false);
                          setResultLimit("10");
                        }}
                        className="rp-reset-btn"
                      >
                        <Glyph icon={RotateCcw} size={12} /> Reset filters
                      </button>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-3.5 max-sm:grid-cols-1">
                      <label className="rp-field">
                        <span className="rp-field-label">AI model</span>
                        <BrandSelect
                          className="rp-input"
                          value={selectedModel}
                          onChange={setSelectedModel}
                          disabled={modelOptions.length === 0}
                          options={
                            modelOptions.length === 0
                              ? [{ value: "", label: "No configured models" }]
                              : modelOptions.map((model) => ({
                                  value: model.id,
                                  label: `${model.label} · ${model.provider}`
                                }))
                          }
                          menuMinWidth={260}
                        />
                      </label>
                      <label className="rp-field">
                        <span className="rp-field-label">Maximum team size</span>
                        <input className="rp-input" type="number" min="1" max="100000" value={maxTeamSize} onChange={(event) => setMaxTeamSize(event.target.value)} placeholder="No maximum" />
                      </label>
                      <label className="rp-field">
                        <span className="rp-field-label">Industries <span className="rp-field-hint">comma-separated</span></span>
                        <input className="rp-input" value={industries} onChange={(event) => setIndustries(event.target.value)} placeholder="Climate tech, healthcare" />
                      </label>
                      <label className="rp-field">
                        <span className="rp-field-label">Locations <span className="rp-field-hint">comma-separated</span></span>
                        <input className="rp-input" value={locations} onChange={(event) => setLocations(event.target.value)} placeholder="United States, Canada" />
                      </label>
                      <label className="rp-field">
                        <span className="rp-field-label">Number of companies</span>
                        <BrandSelect
                          className="rp-input"
                          value={resultLimit}
                          onChange={setResultLimit}
                          options={[10, 15, 20].map((limit) => ({
                            value: String(limit),
                            label: `${limit} companies`
                          }))}
                          menuMinWidth={184}
                        />
                      </label>
                      <label className="rp-toggle-row">
                        <span className="flex flex-col">
                          <span className="rp-toggle-title">Remote-friendly only</span>
                          <span className="rp-toggle-sub">Hide teams with no remote evidence</span>
                        </span>
                        <span className="relative inline-flex shrink-0">
                          <input className="peer sr-only" type="checkbox" checked={remoteFriendly} onChange={(event) => setRemoteFriendly(event.target.checked)} />
                          <span className="h-6 w-10 rounded-full bg-[#d8d2c5] transition peer-checked:bg-[#4f6e44] peer-focus-visible:ring-4 peer-focus-visible:ring-[#8fae78]/25" aria-hidden="true" />
                          <span className="pointer-events-none absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-sm transition peer-checked:translate-x-4" aria-hidden="true" />
                        </span>
                      </label>
                    </div>
                  </div>

                  {reviewingCriteria && (
                    <section className="rp-review" aria-label="Review search criteria">
                      <div className="rp-review-head">
                        <span className="rp-review-check" aria-hidden="true">
                          <Glyph icon={Check} size={11} strokeWidth={3} />
                        </span>
                        <p>Review before search</p>
                      </div>
                      <div className="p-4">
                        <p className="rp-review-text whitespace-pre-wrap">{prompt}</p>
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {splitList(industries).map((value) => (
                            <span key={`industry-${value}`} className="rp-filter-chip">{value}</span>
                          ))}
                          {splitList(locations).map((value) => (
                            <span key={`location-${value}`} className="rp-filter-chip">{value}</span>
                          ))}
                          {maxTeamSize && <span className="rp-filter-chip">Up to {maxTeamSize} people</span>}
                          {remoteFriendly && <span className="rp-filter-chip">Verified remote-friendly</span>}
                          {!splitList(industries).length && !splitList(locations).length && !maxTeamSize && !remoteFriendly && (
                            <span className="rp-review-note">No structured filters — matching the written brief</span>
                          )}
                        </div>
                        <p className="rp-review-note mt-3">
                          Structured filters are enforced; your prompt guides the relevance ranking. Confirm when the brief looks right.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#d9e5cf] pt-3">
                          <span className="rp-review-note">Changed your mind? Go back and edit — nothing is lost.</span>
                          <button
                            type="button"
                            onClick={() => setReviewingCriteria(false)}
                            className="rp-mini-btn"
                          >
                            <Glyph icon={ArrowLeft} size={12} /> Back to editing
                          </button>
                        </div>
                      </div>
                    </section>
                  )}

                  <div className="rp-action-bar">
                    <div className="min-w-0 max-w-md lg:flex-1">
                      <p className="rp-action-note">
                        Every search skips companies you have already seen, so you always get fresh matches. Sources are cited; fit scores are estimates.
                      </p>
                      <p className="rp-saved-note">
                        <Glyph icon={Check} size={11} strokeWidth={3} /> Brief &amp; filters saved on this device — restored when you return
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
                      <button
                        type="button"
                        onClick={() => jumpToStep("resume")}
                        disabled={researching}
                        className="btn-ghost !min-h-11 !px-4 !text-sm disabled:opacity-50 max-sm:w-full max-sm:justify-center"
                      >
                        <Glyph icon={ArrowLeft} size={14} /> Back · Resume
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveResearchPreferences()}
                        disabled={loadingPage || researching || savingPreferences}
                        className="btn-ghost !min-h-11 !px-4 !text-sm disabled:opacity-50 max-sm:w-full max-sm:justify-center"
                      >
                        {savingPreferences ? "Saving…" : "Save as my defaults"}
                      </button>
                      <button
                        className="btn-primary disabled:cursor-not-allowed max-sm:w-full max-sm:justify-center"
                        disabled={loadingPage || researching || !resume || !prompt.trim() || !models?.aiConfigured || !models.searchConfigured}
                      >
                        <Glyph icon={reviewingCriteria ? Search : Sparkles} size={15} />
                        {reviewingCriteria ? "Confirm and find companies" : "Review search"}
                      </button>
                    </div>
                  </div>

                  {preferencesMessage && (
                    <div className="alert alert-success mt-4" role="status">
                      <span className="flex items-start gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[#4f6e44] text-white" aria-hidden="true">
                          <Glyph icon={Check} size={11} strokeWidth={3} />
                        </span>
                        {preferencesMessage}
                      </span>
                      <button type="button" onClick={() => setPreferencesMessage("")} className="alert-dismiss" aria-label="Dismiss saved preferences message">Dismiss</button>
                    </div>
                  )}
                </form>
              </div>
            </section>

            {/* Step 3 — Results */}
            <section
              id="results-step"
              ref={resultsStepRef}
              className="rp-card rp-section"
              style={{ "--rp-delay": "200ms" } as CSSProperties}
              aria-live={researching ? "polite" : undefined}
              aria-busy={researching}
            >
              <div className="rp-card-head">
                <div className="flex min-w-0 items-start gap-3.5">
                  <span className={`rp-step-badge ${completedRun?.status === "COMPLETED" ? "is-done" : researching ? "is-active" : ""}`}>
                    {completedRun?.status === "COMPLETED"
                      ? <Glyph icon={Check} size={18} strokeWidth={2.8} />
                      : <Glyph icon={Target} size={17} />}
                  </span>
                  <div className="min-w-0">
                    <p className="rp-kicker">Step 3 · Matches</p>
                    <h2 className="rp-title">Your company matches</h2>
                    <p className="rp-desc">Results and source links appear here, and matches are saved automatically.</p>
                  </div>
                </div>
                {completedRun?.status === "COMPLETED" && completedRun.companies.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => setResultsOpen(true)} className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center">
                      <Glyph icon={Eye} size={14} /> Quick summary
                    </button>
                    <button type="button" onClick={onOpenCompanies} className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center">
                      <Glyph icon={Building2} size={14} /> Open saved companies
                    </button>
                  </div>
                )}
              </div>

              <div className="rp-card-body">
                {researching ? (
                  <div className="mt-1" role="status" aria-live="polite">
                    <div className="rp-loading">
                      <div className="rp-loading-head">
                        <span className="rp-loader-mark">
                          <span className="rp-spinner" aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="rp-kicker text-[#4f6e44]">Live research</p>
                          <p className="rp-loading-title">Researching real companies…</p>
                          <p className="rp-typewrite" aria-hidden="true">
                            {streamedText}
                            <span className="type-cursor" />
                          </p>
                          <span className="sr-only">
                            Researching live companies — step {Math.min(researchStage + 1, researchStepLabels.length)} of {researchStepLabels.length}:{" "}
                            {researchStepLabels[Math.min(researchStage, researchStepLabels.length - 1)]}. Usually 20–40 seconds.
                          </span>
                          <div className="rp-provider-row" aria-hidden="true">
                            {researchProviders
                              .filter((provider) => researchStage >= provider.stage)
                              .map((provider) => {
                                const providerDone = researchStage > provider.stage;
                                return (
                                  <span
                                    key={provider.name}
                                    className={`rp-provider ${providerDone ? "is-done" : "is-active"}`}
                                  >
                                    {providerDone
                                      ? <Glyph icon={Check} size={11} strokeWidth={3} />
                                      : <Glyph icon={provider.icon} size={12} />}
                                    {provider.name}
                                  </span>
                                );
                              })}
                            {researchStage >= 2 && (
                              <span className="rp-fallback-note fade-in">automatic fallback ready</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <ol className="rp-stage-list" aria-label="Research progress">
                        {researchStepLabels.slice(0, researchStage + 1).map((label, index) => {
                          const state = index < researchStage ? "done" : "active";
                          return (
                            <li key={label} className={`rp-stage ${state === "done" ? "is-done" : "is-active"}`}>
                              <span className={`rp-stage-dot ${state === "done" ? "is-done" : ""}`}>
                                {state === "done"
                                  ? <Glyph icon={Check} size={12} strokeWidth={3} />
                                  : <Glyph icon={researchStepIcons[index]} size={11} />}
                              </span>
                              <span className="rp-stage-label">
                                {label}
                                {state === "active" && (
                                  <span className="ml-1.5 inline-flex items-center gap-0.5 align-middle" aria-hidden="true">
                                    {[0, 1, 2].map((dot) => (
                                      <span
                                        key={dot}
                                        className="rp-bounce-dot"
                                        style={{ animationDelay: `${dot * 140}ms` }}
                                      />
                                    ))}
                                  </span>
                                )}
                              </span>
                            </li>
                          );
                        })}
                      </ol>
                      <div className="workspace-progress mt-4 h-1.5 rounded-full" aria-hidden="true" />
                    </div>

                    <ul className="mt-4 grid gap-3" aria-label="Company result placeholders">
                      {[0, 1, 2].map((item) => (
                        <li key={item} className="rp-skeleton" style={{ animationDelay: `${item * 160}ms` }}>
                          <div className="flex items-center gap-3">
                            <div className="size-11 rounded-xl bg-[#eae4d8]" />
                            <div className="min-w-0 flex-1">
                              <div className="h-3.5 w-1/3 rounded bg-[#eae4d8]" />
                              <div className="mt-2 h-2.5 w-2/3 rounded bg-[#f0ece3]" />
                            </div>
                            <div className="h-8 w-16 rounded-lg bg-[#eae4d8]" />
                          </div>
                          <div className="mt-3 h-2.5 w-5/6 rounded bg-[#f0ece3]" />
                          <div className="mt-2 h-2.5 w-3/5 rounded bg-[#f0ece3]" />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : error ? (
                  <div className="rp-error-box mt-1" role="alert">
                    <span className="rp-error-icon" aria-hidden="true">
                      <Glyph icon={AlertCircle} size={16} />
                    </span>
                    <p className="rp-error-text min-w-0 flex-1">{error}</p>
                    <div className="flex shrink-0 items-center gap-2">
                      {limitReached && (
                        <button type="button" className="rp-error-cta" onClick={onUpgrade}>
                          See plans
                        </button>
                      )}
                      <button
                        type="button"
                        className="rp-error-dismiss"
                        onClick={() => { setError(""); setLimitReached(false); }}
                        aria-label="Dismiss error"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ) : completedRun?.status === "FAILED" ? (
                  <div className="rp-state-box is-error mt-1" role="alert">
                    <span className="rp-state-icon" aria-hidden="true">
                      <Glyph icon={AlertCircle} size={20} />
                    </span>
                    <div>
                      <p className="rp-state-title">This search could not be completed</p>
                      <p className="rp-state-text">{completedRun.error || "Retry this saved brief when your providers are available."}</p>
                      <button type="button" onClick={() => jumpToStep("search")} className="btn-ghost btn-sm mt-3">
                        <Glyph icon={ArrowLeft} size={13} /> Adjust brief &amp; retry
                      </button>
                    </div>
                  </div>
                ) : completedRun?.status === "PENDING" ? (
                  <div className="rp-state-box is-warning mt-1" role="status">
                    <span className="rp-state-icon" aria-hidden="true">
                      <Glyph icon={RefreshCw} size={20} />
                    </span>
                    <div>
                      <p className="rp-state-title">This search is still in progress</p>
                      <p className="rp-state-text">It may have stopped before results were saved. Start the search again to retry.</p>
                      <button type="button" onClick={() => jumpToStep("search")} className="btn-ghost btn-sm mt-3">
                        <Glyph icon={ArrowLeft} size={13} /> Back to brief
                      </button>
                    </div>
                  </div>
                ) : completedRun ? (
                  completedRun.companies.length === 0 ? (
                    <div className="rp-empty mt-1">
                      <span className="rp-empty-icon" aria-hidden="true">
                        <Glyph icon={Compass} size={22} />
                      </span>
                      <p className="rp-empty-title">No matches found this time</p>
                      <p className="rp-empty-text">
                        Try widening your location or industry criteria, or clear the team-size limit. Your search brief and filters are saved on this device.
                      </p>
                      <button type="button" onClick={() => jumpToStep("search")} className="btn-ghost btn-sm mt-4">
                        <Glyph icon={ArrowLeft} size={13} /> Adjust your brief
                      </button>
                    </div>
                  ) : (
                    <div className="mt-1">
                      <div className="rp-results-summary">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rp-results-count">
                            {completedRun.companies.length} evidence-backed {completedRun.companies.length === 1 ? "match" : "matches"} found
                          </span>
                          {providersUsed.length > 0 && (
                            <span className="rp-provider-badge">
                              <span className="rp-live-dot" aria-hidden="true" />
                              Live search: {providersUsed.join(" → ")}
                            </span>
                          )}
                        </div>
                        <p className="rp-results-hint">Review sources before reaching out</p>
                      </div>

                      {completedRun.companies.length < Math.max(10, completedRun.filters.resultLimit) && (
                        <div className="alert alert-warning mb-3" role="status">
                          We found {completedRun.companies.length} verified matches, below your target of {Math.max(10, completedRun.filters.resultLimit)}. We won’t invent companies to fill the list. Broaden the industry or location filters and search again.
                        </div>
                      )}

                      <ul className="rp-results-list">
                        {completedRun.companies.map((company, index) => {
                          const intel = (company.enrichment ?? null) as CompanyEnrichment | null;
                          const host = (() => {
                            try { return new URL(company.website).hostname.replace(/^www\./, ""); } catch { return company.website; }
                          })();
                          const links = [
                            { label: "Website", url: company.website, tone: "ink" as const },
                            { label: "LinkedIn", url: intel?.linkedinUrl ?? null, tone: "linkedin" as const },
                            { label: "Wellfound", url: intel?.wellfoundUrl ?? null, tone: "sage" as const },
                            { label: intel?.ycBatch ? `YC ${intel.ycBatch}` : "YC", url: intel?.ycUrl ?? null, tone: "orange" as const },
                            { label: "X", url: intel?.twitterUrl ?? null, tone: "ink" as const },
                            { label: "Crunchbase", url: intel?.crunchbaseUrl ?? null, tone: "ink" as const },
                            { label: "Careers", url: intel?.careersUrl ?? null, tone: "ink" as const },
                            ...(intel?.jobBoardUrls ?? []).slice(0, 2).map((url) => ({ label: "Open role", url, tone: "sage" as const }))
                          ].filter((link) => Boolean(link.url));
                          const score = Math.max(0, Math.min(100, Number(company.score) || 0));
                          return (
                            <li
                              key={company.id}
                              className="rp-company"
                              style={{ "--rp-i": String(index) } as CSSProperties}
                            >
                              <div className="rp-company-top">
                                <span className="rp-rank max-sm:hidden" aria-hidden="true">
                                  {String(index + 1).padStart(2, "0")}
                                </span>
                                <CompanyLogo name={company.name} website={company.website} logoUrl={intel?.logoUrl ?? null} size="md" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <h3 className="rp-company-name">{company.name}</h3>
                                    {intel?.ycBatch && (
                                      <span className="rp-tag is-yc">
                                        <YCombinatorIcon className="size-3 rounded-[2px]" /> YC {intel.ycBatch}
                                      </span>
                                    )}
                                    {company.remoteFriendly === true && <span className="rp-tag is-remote">Remote</span>}
                                    {intel?.fundingStage && (
                                      <span className="rp-tag is-funding">
                                        {intel.fundingStage}{intel.fundingTotal ? ` · ${intel.fundingTotal}` : ""}
                                      </span>
                                    )}
                                    {intel?.foundedYear && <span className="rp-tag">Founded {intel.foundedYear}</span>}
                                  </div>
                                  <p className="rp-company-meta">
                                    {[company.industry, company.location, company.teamSize ? `~${company.teamSize} people` : "", host].filter(Boolean).join(" · ") || "Company details are still being verified"}
                                  </p>
                                </div>
                                <div className="rp-score" aria-label={`Fit score ${score} out of 100`}>
                                  <span className="rp-score-line">
                                    <span className="rp-score-num">{company.score}</span>
                                    <span className="rp-score-den">/100</span>
                                  </span>
                                  <span className="rp-score-bar" aria-hidden="true">
                                    <span style={{ width: `${score}%` }} />
                                  </span>
                                  <span className="rp-score-label">Fit score</span>
                                </div>
                              </div>

                              <div className="rp-company-body">
                                <p className="rp-company-desc">{company.description}</p>

                                <div className="rp-why">
                                  <span className="rp-why-label">
                                    <Glyph icon={BadgeCheck} size={12} /> Why it fits
                                  </span>
                                  <p className="rp-why-text mt-1">{company.fitReason}</p>
                                </div>

                                {intel?.matchReasons && intel.matchReasons.length > 0 && (
                                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                                    {intel.matchReasons.slice(0, 4).map((reason) => (
                                      <span key={reason} className="rp-reason">{reason}</span>
                                    ))}
                                  </div>
                                )}

                                {(intel?.technologies?.length ?? 0) > 0 && (
                                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                    <span className="rp-mini-label">Stack</span>
                                    {intel?.technologies?.slice(0, 6).map((technology) => (
                                      <span key={technology} className="rp-stack-chip">{technology}</span>
                                    ))}
                                  </div>
                                )}

                                <div className="rp-signal">
                                  <span className="rp-signal-label">
                                    <Glyph icon={Target} size={12} /> Hiring signal
                                  </span>
                                  <p>{intel?.hiringSignals || hiringSignal(company.evidence)}</p>
                                </div>

                                {intel?.founders && intel.founders.length > 0 && (
                                  <div className="rp-founders">
                                    <p className="rp-mini-label">Founders &amp; leadership</p>
                                    <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                                      {intel.founders.slice(0, 4).map((founder) => (
                                        <li key={`${founder.name}-${founder.role}`} className="flex items-center gap-2">
                                          <span className="rp-founder-avatar">
                                            {founder.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}
                                          </span>
                                          <span className="min-w-0">
                                            <span className="rp-founder-name">{founder.name}</span>
                                            <span className="rp-founder-role">{founder.role || "Founder"}</span>
                                          </span>
                                          {founder.linkedinUrl && (
                                            <a
                                              className="ml-auto shrink-0 rounded p-0.5 transition hover:opacity-80"
                                              href={founder.linkedinUrl}
                                              target="_blank"
                                              rel="noreferrer"
                                              aria-label={`Open ${founder.name} on LinkedIn`}
                                              title={`${founder.name} on LinkedIn`}
                                            >
                                              <LinkedInIcon />
                                            </a>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                              </div>

                              <div className="rp-company-footer">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  {links.map((link) => (
                                    <a
                                      key={`${link.label}-${link.url}`}
                                      className={`rp-link ${link.tone === "linkedin" || link.tone === "sage" ? "is-sage" : link.tone === "orange" ? "is-orange" : ""}`}
                                      href={link.url!}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      {link.label}
                                    </a>
                                  ))}
                                  {company.evidence.slice(0, 2).map((source) => (
                                    <a
                                      key={source.url}
                                      className="rp-link is-source"
                                      href={source.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      title={source.title || "Source"}
                                    >
                                      {source.title || "Source"}
                                    </a>
                                  ))}
                                </div>
                                {company.leadId && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenCompany(company.leadId!)}
                                    className="btn-primary btn-sm shrink-0 max-sm:w-full max-sm:justify-center"
                                  >
                                    Find people &amp; email
                                    <Glyph icon={ArrowRight} size={13} />
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )
                ) : (
                  <div className="rp-empty mt-1">
                    <span className="rp-empty-icon" aria-hidden="true">
                      <Glyph icon={Search} size={21} />
                    </span>
                    <p className="rp-empty-title">Your matches will show up here</p>
                    <p className="rp-empty-text">
                      {loadingPage
                        ? "We’re checking your workspace and previous searches."
                        : resume
                          ? "Review your brief above and select Find matching companies. We’ll show the results and their sources here."
                          : "First upload your resume above. Then describe the companies you want to find and start your search."}
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      {!loadingPage && !resume && (
                        <button
                          type="button"
                          onClick={() => jumpToStep("resume")}
                          className="btn-primary btn-sm"
                        >
                          <Glyph icon={FileText} size={13} /> Add your resume
                        </button>
                      )}
                      {!loadingPage && resume && (
                        <button
                          type="button"
                          onClick={() => jumpToStep("search")}
                          className="btn-ghost btn-sm"
                        >
                          <Glyph icon={SlidersHorizontal} size={13} /> Go to your brief
                        </button>
                      )}
                    </div>
                    <div className="rp-empty-points">
                      <span><Glyph icon={ShieldCheck} size={12} /> Sources cited</span>
                      <span><Glyph icon={Building2} size={12} /> Real companies only</span>
                      <span><Glyph icon={Check} size={12} /> Saved automatically</span>
                    </div>
                  </div>
                )}

                <div className="rp-result-footer">
                  <button
                    type="button"
                    onClick={() => jumpToStep("search")}
                    disabled={researching}
                    className="btn-ghost btn-sm disabled:opacity-50 max-sm:flex-1 max-sm:justify-center"
                  >
                    <Glyph icon={ArrowLeft} size={14} /> Back · Search brief
                  </button>
                  <p className="rp-step-note hidden md:block" aria-live="polite">
                    Step 3 of 3{completedRun ? " · matches saved" : researching ? " · searching…" : " · results appear here after your first search"}
                  </p>
                  <span className="rp-step-note" aria-hidden="true">Step 3 of 3</span>
                </div>
              </div>
            </section>
          </div>

          <aside className="rp-aside lg:sticky lg:top-[116px]">
            <section className="rp-aside-card">
              <div className="rp-aside-head">
                <div className="flex items-center gap-2.5">
                  <span className="rp-panel-icon" aria-hidden="true">
                    <Glyph icon={ListChecks} size={15} />
                  </span>
                  <h2 className="rp-aside-title">Search readiness</h2>
                </div>
                <span className="rp-readiness-pill">{readinessDone}/{readinessItems.length} ready</span>
              </div>
              <div className="rp-aside-body">
                <div
                  className="rp-readiness-bar"
                  role="progressbar"
                  aria-label="Search readiness"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={readinessPercent}
                >
                  <span style={{ width: `${readinessPercent}%` }} />
                </div>
                <ul className="mt-2">
                  {readinessItems.map((item) => (
                    <li key={item.key} className={`rp-check-row ${item.done ? "is-done" : ""}`}>
                      <span className="rp-check-icon" aria-hidden="true">
                        {item.done ? <Glyph icon={Check} size={11} strokeWidth={3} /> : <Glyph icon={Circle} size={10} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="rp-check-title">{item.label}</span>
                        <span className="rp-check-sub">{item.hint}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => jumpToStep(nextReadiness?.step ?? "search")}
                  disabled={loadingPage || researching}
                  className={`${readinessDone === readinessItems.length ? "btn-ghost" : "btn-primary"} btn-sm mt-3 w-full disabled:opacity-50`}
                >
                  {nextReadiness
                    ? nextReadiness.key === "resume"
                      ? "Add your resume"
                      : "Continue to brief"
                    : "Review your search"}
                  <Glyph icon={ArrowRight} size={14} />
                </button>
                <p className="rp-note mt-3">
                  {filtersActive ? "Custom filters will be applied as hard limits. " : "No filters set — matching follows your written brief. "}
                  Sources are cited and matches are saved to your companies.
                </p>
              </div>
            </section>

            {resume && (
              <section className="rp-aside-card">
                <div className="rp-accent-bar" aria-hidden="true" />
                <div className="rp-aside-head">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="rp-avatar is-lg" aria-hidden="true">{profileInitials}</span>
                    <div className="min-w-0">
                      <p className="rp-kicker">Your profile</p>
                      <h2 className="rp-aside-title truncate">{resume.profile.headline || resume.profile.fullName || user.name}</h2>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setResumeModalOpen(true)}
                    className="rp-mini-btn shrink-0"
                  >
                    Change
                  </button>
                </div>
                <div className="rp-aside-body">
                  <div className="rp-profile-meta">
                    <span className="inline-flex items-center gap-1">
                      <Glyph icon={MapPin} size={12} />
                      {resume.profile.location || "Location not specified"}
                    </span>
                    <span>
                      {resume.profile.yearsExperience !== null && resume.profile.yearsExperience > 0
                        ? `${resume.profile.yearsExperience} yrs experience`
                        : "Experience not specified"}
                    </span>
                  </div>
                  {resume.profile.summary && (
                    <p className="rp-copy-sm mt-3 line-clamp-4 text-[#575044]">{resume.profile.summary}</p>
                  )}
                  {resume.profile.skills.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {resume.profile.skills.slice(0, 5).map((skill) => (
                        <span key={skill} className="rp-skill">{skill}</span>
                      ))}
                      {resume.profile.skills.length > 5 && (
                        <span className="rp-skill is-more">+{resume.profile.skills.length - 5}</span>
                      )}
                    </div>
                  )}
                </div>
              </section>
            )}
          </aside>
        </div>
      </div>

      <ResumePickerModal
        open={resumeModalOpen}
        onClose={() => setResumeModalOpen(false)}
        resume={resume}
        uploading={uploading}
        aiConfigured={Boolean(models?.aiConfigured)}
        onUpload={(file) => handleUploadFile(file)}
        onUse={() => {
          setResumeModalOpen(false);
          setActiveStep("search");
          jumpToStep("search");
        }}
      />

      <PromptEditor
        open={promptEditorOpen}
        onClose={() => setPromptEditorOpen(false)}
        onSave={(value) => {
          setPrompt(value);
          setPromptEditorOpen(false);
        }}
        title="Write your research brief"
        subtitle="Describe the companies you want. We’ll use this with your resume and filters to find real, evidence-backed matches."
        value={prompt}
        maxLength={3000}
        saveLabel="Use this brief"
        placeholder="Find 10-15 remote-friendly B2B SaaS product companies (Seed to Series B) where a full-stack TypeScript/React/Node engineer can own features end to end. Skip agencies and consultancies."
        presets={briefPresets}
      />

      <FullscreenModal
        open={resultsOpen}
        onClose={() => setResultsOpen(false)}
        eyebrow="RESEARCH COMPLETE"
        title={`${completedRun?.companies.length ?? 0} companies worth a closer look`}
        subtitle="Ranked by fit, with sources included. Open a company to meet the decision-makers behind it."
        footer={
          <>
            <p className="text-xs text-slate-500">Top matches shown — open the full list for every result.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setResultsOpen(false)} className="btn-ghost !min-h-10 !text-[13px]">
                Review inline
              </button>
              <button
                type="button"
                onClick={() => { setResultsOpen(false); onOpenCompanies(); }}
                className="btn-primary !min-h-10 !text-[13px]"
              >
                Open all matches
                <Glyph icon={ArrowRight} size={14} />
              </button>
            </div>
          </>
        }
      >
        {(completedRun?.companies.length ?? 0) === 0 ? (
          <p className="rp-empty-note">No companies came back this time. Try widening the filters or rewording your brief.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {completedRun?.companies.slice(0, 6).map((company, index) => {
              const score = Math.max(0, Math.min(100, Number(company.score) || 0));
              const intel = (company.enrichment ?? null) as CompanyEnrichment | null;
              return (
                <div
                  key={company.id}
                  className="rp-summary-card"
                  style={{ "--rp-i": String(index) } as CSSProperties}
                >
                  <div className="flex items-start justify-between gap-2">
                    <CompanyLogo name={company.name} website={company.website} logoUrl={intel?.logoUrl ?? null} size="sm" />
                    <span className="rp-score rp-score-compact" aria-label={`Fit score ${score} out of 100`}>
                      <span className="rp-score-line">
                        <span className="rp-score-num">{company.score}</span>
                        <span className="rp-score-den">/100</span>
                      </span>
                      <span className="rp-score-bar" aria-hidden="true">
                        <span style={{ width: `${score}%` }} />
                      </span>
                    </span>
                  </div>
                  <h3 className="mt-3 truncate text-sm font-semibold text-[#1a1813]">{company.name}</h3>
                  <p className="rp-small mt-0.5 truncate text-[#8a8375]">
                    {[company.industry, company.location, company.teamSize ? `~${company.teamSize} people` : ""].filter(Boolean).join(" · ") || "Details still being verified"}
                  </p>
                  <p className="mt-2 line-clamp-3 flex-1 text-xs leading-5 text-[#575044]">
                    {company.fitReason || company.description || "A strong potential fit for your background."}
                  </p>
                  <button
                    type="button"
                    onClick={() => { setResultsOpen(false); onOpenCompany(company.leadId ?? ""); }}
                    className="rp-summary-link"
                  >
                    Meet the decision-makers
                    <Glyph icon={ArrowRight} size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </FullscreenModal>
    </main>
  );
}
