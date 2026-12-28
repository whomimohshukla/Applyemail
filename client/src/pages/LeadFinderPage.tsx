import { useEffect, useState, type FormEvent } from "react";
import { Glyph } from "../components/Glyph.js";
import { SendingOverlay } from "../components/SendingOverlay.js";
import { CompanyLogo } from "../components/CompanyLogo.js";
import { LinkedInIcon } from "../components/Icons.js";
import { getBillingSummary, type BillingSummary } from "../lib/billing-api.js";
import { BILLING_CHANGED_EVENT, toast } from "../lib/feedback.js";
import {
  discoverLeadFinder,
  saveLeadFinderPeople,
  type LeadFinderPerson,
  type LeadFinderResult,
  type LeadFinderSaveResponse
} from "../lib/lead-finder-api.js";
import {
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  Info,
  Link2,
  Mail,
  MapPin,
  Phone,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Telescope,
  UserPlus,
  UserRound,
  UsersRound
} from "lucide-react";

type Navigate = (path: string, state?: unknown) => void;

const inputHints = [
  "LinkedIn company URL",
  "Company website",
  "LinkedIn profile",
  "Person or company name"
];

const steps = [
  {
    icon: ScanSearch,
    title: "Identify the exact company",
    copy: "A website domain or LinkedIn page anchors the company, so same-name businesses on other domains never get mixed in."
  },
  {
    icon: ShieldCheck,
    title: "Verify public evidence",
    copy: "Founders, leaders, and hiring contacts are pulled from official pages and public profiles, then checked against the company."
  },
  {
    icon: UserRound,
    title: "Rank the best person to email",
    copy: "People are ordered by seniority, role, and how closely they match your background. Save the best fit straight to People."
  }
];

function personKey(person: LeadFinderPerson) {
  return person.linkedinUrl || `${person.fullName.trim().toLowerCase()}|${person.evidenceUrl}`;
}

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function displayUrl(url: string) {
  return url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function fitTone(person: LeadFinderPerson) {
  if (person.isBestMatch) return "bg-[#26a665]";
  if (person.fitScore >= 75) return "bg-[#28a468]";
  if (person.fitScore >= 55) return "bg-[#f55b43]";
  return "bg-[#cfc7b9]";
}

export function LeadFinderPage({ navigate }: { navigate: Navigate }) {
  const [query, setQuery] = useState("");
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingTarget, setSavingTarget] = useState("");
  const [result, setResult] = useState<LeadFinderResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [saveResult, setSaveResult] = useState<LeadFinderSaveResponse | null>(null);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [saveError, setSaveError] = useState("");
  const [limitHit, setLimitHit] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadBilling = () => {
      void getBillingSummary()
        .then((summary) => {
          if (!cancelled) setBilling(summary);
        })
        .catch(() => undefined);
    };
    loadBilling();
    window.addEventListener(BILLING_CHANGED_EVENT, loadBilling);
    return () => {
      cancelled = true;
      window.removeEventListener(BILLING_CHANGED_EVENT, loadBilling);
    };
  }, []);

  const monthlyLimit = billing?.limits.monthlySearches ?? null;
  const monthlyUsed = billing?.usage.monthlySearches ?? 0;
  const monthlyPercent = monthlyLimit ? Math.min(100, Math.round((monthlyUsed / monthlyLimit) * 100)) : 0;
  const outOfMonthly = Boolean(
    billing && !billing.isAdmin && monthlyLimit !== null && monthlyUsed >= monthlyLimit
  );
  const outOfDaily = Boolean(
    billing &&
    !billing.isAdmin &&
    billing.limits.dailySearches !== null &&
    billing.usage.dailySearches >= billing.limits.dailySearches
  );
  const usageLimited = outOfMonthly || outOfDaily || limitHit;
  const showPlanBanner = Boolean(billing && !billing.isAdmin && (!billing.premium || usageLimited));
  const resetLabel = billing
    ? new Date(billing.usage.resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : "";

  const unsavedPeople = result ? result.people.filter((person) => !savedKeys.has(personKey(person))) : [];
  const selectedPeople = unsavedPeople.filter((person) => selected.has(personKey(person)));
  const allSelected = unsavedPeople.length > 0 && selectedPeople.length === unsavedPeople.length;

  function toggleSelected(key: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allSelected) {
      setSelected(new Set());
      return;
    }
    setSelected(new Set(unsavedPeople.map(personKey)));
  }

  async function handleDiscover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = query.trim();
    if (input.length < 2) {
      setError("Paste a LinkedIn URL, company website, person name, or company name first.");
      setErrorCode("");
      return;
    }
    if (discovering || saving) return;

    setDiscovering(true);
    setError("");
    setErrorCode("");
    setLimitHit(false);
    setSaveError("");
    setSaveResult(null);
    setSavedKeys(new Set());
    setSelected(new Set());
    setResult(null);

    try {
      const response = await discoverLeadFinder(input);
      const next = response.result;
      setResult(next);
      const best = next.people.find((person) => person.isBestMatch) ?? next.people[0];
      if (best) setSelected(new Set([personKey(best)]));
      if (next.people.length > 0) {
        toast.success(`${next.company.name} found`, {
          description: `${next.people[0]!.fullName} is the best-fit contact.`
        });
      } else {
        toast.info(`${next.company.name} found`, {
          description: "No named people could be verified yet — check the public sources below."
        });
      }
    } catch (discoverError) {
      const message = discoverError instanceof Error
        ? discoverError.message
        : "Lead Finder could not complete that search.";
      const code = (discoverError as Error & { code?: string }).code ?? "";
      setError(message);
      setErrorCode(code);
      if (code === "RESEARCH_LIMIT") setLimitHit(true);
      toast.error(message, {
        description: code === "RESEARCH_LIMIT"
          ? "Open Plans to keep searching now, or wait for your allowance to reset."
          : undefined
      });
    } finally {
      setDiscovering(false);
      window.dispatchEvent(new Event(BILLING_CHANGED_EVENT));
    }
  }

  async function savePeople(people: LeadFinderPerson[]) {
    if (!result || saving || discovering) return;
    const pending = people.filter((person) => !savedKeys.has(personKey(person)));
    if (pending.length === 0) {
      toast.info("Those people are already saved to People.");
      return;
    }

    const target = pending.length === 1 ? pending[0]!.fullName : `${pending.length} people`;
    setSavingTarget(target);
    setSaving(true);
    setSaveError("");

    try {
      const saved = await saveLeadFinderPeople({
        query: result.query,
        company: {
          name: result.company.name,
          website: result.company.website,
          domain: result.company.domain,
          linkedinUrl: result.company.linkedinUrl,
          industry: result.company.industry,
          description: result.company.description,
          location: result.company.location,
          teamSize: result.company.teamSize,
          evidence: result.company.evidence
        },
        people: pending.map((person) => ({
          fullName: person.fullName,
          position: person.position,
          company: person.company,
          linkedinUrl: person.linkedinUrl,
          location: person.location,
          evidenceUrl: person.evidenceUrl,
          reason: person.reason,
          fitScore: person.fitScore
        }))
      });

      const savedCount = saved.contacts.length;
      setSaveResult(saved);
      setSavedKeys((current) => {
        const next = new Set(current);
        pending.forEach((person) => next.add(personKey(person)));
        return next;
      });
      setSelected((current) => {
        const next = new Set(current);
        pending.forEach((person) => next.delete(personKey(person)));
        return next;
      });
      const message = `Saved ${savedCount} ${savedCount === 1 ? "person" : "people"} to People${
        saved.emailsFound > 0 ? ` · ${saved.emailsFound} email${saved.emailsFound === 1 ? "" : "s"} found` : ""
      }.`;
      toast.success(message, {
        description: saved.warnings.length > 0 ? saved.warnings[0] : undefined
      });
    } catch (saveFailure) {
      const message = saveFailure instanceof Error
        ? saveFailure.message
        : "Could not save those people to People.";
      setSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
      setSavingTarget("");
    }
  }

  const savingTitle = savingTarget ? `Saving ${savingTarget} to People` : "Saving to People";

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-28 text-neutral-900 sm:pb-0">
      <section className="mx-auto w-full max-w-6xl px-6 py-9 max-sm:px-4 max-sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="eyebrow">Lead Finder</p>
            <h1 className="page-title">Find the right person to contact</h1>
            <p className="page-subtitle">
              Paste a company LinkedIn URL, company website, person's LinkedIn or name, or a company name.
              ApplyEmail finds the company, verifies the public details, and ranks the best-fit person to reach out to.
            </p>
            {billing && (billing.isAdmin || billing.premium) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="chip chip-navy">
                  {billing.isAdmin
                    ? "Admin · unlimited searches"
                    : `${billing.planName} · ${billing.usage.remainingSearches ?? 0} ${
                        billing.usage.remainingSearches === 1 ? "search" : "searches"
                      } left`}
                </span>
                <span className="chip chip-teal">
                  <CheckCircle2 size={12} /> Verified email lookup included
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => navigate("/contacts")}
            className="btn-ghost !min-h-11 !text-sm max-sm:w-full max-sm:justify-center"
          >
            <Glyph icon={UsersRound} size={15} /> Open People
          </button>
        </div>

        {showPlanBanner && billing && (
          <div className={`upgrade-banner mt-6 ${usageLimited ? "is-limit" : ""}`}>
            <span className="upgrade-banner-icon" aria-hidden="true">
              <Glyph icon={Sparkles} size={17} />
            </span>
            <div className="upgrade-banner-copy">
              <p className="upgrade-banner-title">
                {outOfDaily && !outOfMonthly
                  ? `You've reached the ${billing.limits.dailySearches}-search daily limit`
                  : usageLimited
                    ? `You've used all ${monthlyLimit} ${billing.planName} searches this period`
                    : `Free plan · ${billing.usage.remainingSearches ?? 0} of ${monthlyLimit} searches left this month`}
              </p>
              <p className="upgrade-banner-body">
                {outOfDaily && !outOfMonthly
                  ? "Your daily allowance resets tomorrow. Lead Finder uses the same research allowance as company searches."
                  : usageLimited
                    ? `Your allowance resets on ${resetLabel}. Upgrade now to keep searching, or wait for the reset.`
                    : "Lead Finder research is included on Free. Upgrade to Starter or Pro to unlock verified work emails, phone numbers, and AI-written drafts for the people you save."}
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
                onClick={() => navigate("/billing")}
                className="btn-primary btn-sm"
              >
                Upgrade plan
                <Glyph icon={ArrowRight} size={14} />
              </button>
            </div>
          </div>
        )}

        <section className="glass-card mt-6 p-5 sm:p-7">
          <div className="flex items-start gap-4">
            <span
              className="hidden size-12 shrink-0 place-items-center rounded-2xl bg-[#0e412f] text-[#fcd571] shadow-[0_16px_30px_-18px_rgba(26,24,19,.9)] sm:grid"
              aria-hidden="true"
            >
              <Glyph icon={Telescope} size={22} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[22px] font-semibold tracking-[-0.035em] text-neutral-900">
                  Who do you want to reach?
                </h2>
                <span className="chip chip-cream">Uses 1 research search</span>
              </div>
              <p className="mt-1 text-[13px] leading-6 text-neutral-500">
                One pointer is enough. We confirm the exact company, skip namesakes, and rank the people most worth contacting.
              </p>

              <form className="mt-4" onSubmit={handleDiscover}>
                <label htmlFor="lead-finder-input" className="sr-only">
                  Company or person link, website, or name
                </label>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <span className="relative min-w-0 flex-1">
                    <span
                      className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400"
                      aria-hidden="true"
                    >
                      <Glyph icon={Link2} size={17} />
                    </span>
                    <input
                      id="lead-finder-input"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Paste a LinkedIn URL, company website, or type a person or company name"
                      className="field-input w-full !h-12 !rounded-xl !pl-11 !pr-4"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={discovering || saving}
                      maxLength={500}
                    />
                  </span>
                  <button
                    type="submit"
                    disabled={discovering || saving || !query.trim()}
                    className="btn-primary shrink-0 !min-h-12 !rounded-xl !px-5 max-sm:w-full"
                    aria-busy={discovering}
                  >
                    <Glyph icon={Telescope} size={16} />
                    {discovering ? "Finding…" : "Find best contact"}
                  </button>
                </div>
              </form>

              <div className="mt-3.5 flex flex-wrap items-center gap-2 text-[11.5px] text-neutral-500">
                <span className="font-semibold text-neutral-600">Works with</span>
                {inputHints.map((hint) => (
                  <span key={hint} className="rounded-full border border-[#e6dfd2] bg-white/80 px-2.5 py-1">
                    {hint}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {error && (
          <div className="alert alert-error mt-4" role="alert">
            <p>{error}</p>
            <div className="flex shrink-0 items-center gap-1">
              {errorCode === "RESEARCH_LIMIT" && (
                <button
                  type="button"
                  className="alert-dismiss"
                  onClick={() => navigate("/billing")}
                >
                  See plans
                </button>
              )}
              <button
                type="button"
                className="alert-dismiss"
                onClick={() => {
                  setError("");
                  setErrorCode("");
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {!result && !discovering && (
          <>
            <section className="mt-6 grid gap-4 md:grid-cols-3" aria-label="How Lead Finder works">
              {steps.map((step, index) => {
                const Icon = step.icon;
                return (
                  <div key={step.title} className="card-dark p-5">
                    <div className="flex items-center justify-between">
                      <span
                        className="grid size-10 place-items-center rounded-xl bg-[#f0ece3] text-[#3f3a2f]"
                        aria-hidden="true"
                      >
                        <Icon size={18} />
                      </span>
                      <span className="font-mono text-[10px] font-semibold tracking-[.2em] text-neutral-400">
                        0{index + 1}
                      </span>
                    </div>
                    <h2 className="mt-4 text-[15px] font-semibold text-neutral-900">{step.title}</h2>
                    <p className="mt-1.5 text-[12.5px] leading-6 text-neutral-500">{step.copy}</p>
                  </div>
                );
              })}
            </section>
            <p className="mx-auto mt-4 max-w-2xl text-center text-[11.5px] leading-5 text-[#163a2a]">
              Results stay anchored to the company's own domain or LinkedIn page, so same-name companies on
              different domains are never mixed in. You can search without a resume — adding one only improves fit ranking.
            </p>
          </>
        )}

        {result && (
          <div className="mt-7 animate-in">
            <div>
              <p className="eyebrow">Company found</p>
              <h2 className="mt-1 font-display text-[26px] font-semibold tracking-[-0.04em] text-neutral-900">
                {result.company.name}
              </h2>
              <p className="mt-1 text-[12.5px] text-[#163a2a]">
                Results for “{result.query}” ·{" "}
                {result.inputType === "person" ? "started from a person" : "started from a company"}
              </p>
            </div>

            {result.warnings.length > 0 && (
              <div className="alert alert-warning mt-4" role="status">
                <div className="flex min-w-0 gap-2.5">
                  <Glyph icon={Info} size={15} className="mt-0.5 shrink-0" />
                  <ul className="grid gap-1">
                    {result.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            <section className="glass-card mt-4 p-5 sm:p-6" aria-label={`${result.company.name} details`}>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <CompanyLogo name={result.company.name} website={result.company.website} size="lg" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-[23px] font-semibold tracking-[-0.03em] text-neutral-900">
                      {result.company.name}
                    </h3>
                    {result.company.industry && (
                      <span className="chip chip-teal">{result.company.industry}</span>
                    )}
                  </div>
                  {result.company.description && (
                    <p className="mt-2 max-w-3xl text-[13.5px] leading-6 text-neutral-600">
                      {result.company.description}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] text-neutral-600">
                    {result.company.website && (
                      <a
                        href={result.company.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 font-medium text-neutral-700 underline decoration-neutral-300 underline-offset-4 transition hover:text-neutral-900"
                      >
                        <Globe size={14} aria-hidden="true" />
                        {displayUrl(result.company.website)}
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    )}
                    {result.company.linkedinUrl && (
                      <a
                        href={result.company.linkedinUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 font-medium text-[#1e855b] underline decoration-[#1e855b]/30 underline-offset-4"
                      >
                        <span className="inline-flex shrink-0 scale-[.78]" aria-hidden="true">
                          <LinkedInIcon />
                        </span>
                        LinkedIn page
                      </a>
                    )}
                    {result.company.location && (
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin size={14} aria-hidden="true" />
                        {result.company.location}
                      </span>
                    )}
                    {result.company.teamSize !== null && (
                      <span className="inline-flex items-center gap-1.5">
                        <UsersRound size={14} aria-hidden="true" />
                        {result.company.teamSize.toLocaleString()} people
                      </span>
                    )}
                    {!result.company.website && result.company.domain && (
                      <span className="inline-flex items-center gap-1.5">
                        <Globe size={14} aria-hidden="true" />
                        {result.company.domain}
                      </span>
                    )}
                  </div>

                  {result.company.evidence.length > 0 && (
                    <details className="group mt-3.5">
                      <summary className="cursor-pointer list-none text-[12px] font-semibold text-neutral-500 transition hover:text-neutral-800">
                        View {result.company.evidence.length} public source
                        {result.company.evidence.length === 1 ? "" : "s"}
                        <span className="ml-1 inline-block transition group-open:rotate-180" aria-hidden="true">
                          ▾
                        </span>
                      </summary>
                      <ul className="mt-2 grid gap-1.5">
                        {result.company.evidence.slice(0, 5).map((source, index) => (
                          <li key={`${source.url}-${index}`} className="min-w-0 text-[12px] text-neutral-500">
                            <a
                              href={source.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-1.5 transition hover:text-neutral-800"
                            >
                              <ExternalLink size={11} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{source.title || source.url}</span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              </div>
            </section>

            <section className="mt-6" aria-label="Ranked people">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="eyebrow">Ranked contacts</p>
                  <h3 className="mt-1 font-display text-[21px] font-semibold tracking-[-0.03em] text-neutral-900">
                    {result.people.length > 0
                      ? `Best-fit people at ${result.company.name}`
                      : "No verified people yet"}
                  </h3>
                  <p className="mt-1 max-w-2xl text-[12.5px] leading-5 text-neutral-500">
                    {result.people.length > 0
                      ? "Ordered by seniority, role, and fit with the background on file."
                      : "We couldn't confirm a named decision-maker from public sources for this company."}
                  </p>
                </div>
                {unsavedPeople.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="text-[12px] font-semibold text-neutral-600 underline underline-offset-4 transition hover:text-neutral-900"
                  >
                    {allSelected ? "Clear selection" : "Select all"}
                  </button>
                )}
              </div>

              {saveError && (
                <div className="alert alert-error mt-4" role="alert">
                  <p>{saveError}</p>
                  <button type="button" className="alert-dismiss" onClick={() => setSaveError("")}>
                    Dismiss
                  </button>
                </div>
              )}

              {saveResult && (
                <section className="alert alert-success mt-4 items-start" role="status" id="lead-finder-saved">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 size={16} className="shrink-0 text-[#1e835a]" aria-hidden="true" />
                      <p className="text-[13.5px] font-semibold text-[#144932]">
                        Saved {saveResult.contacts.length}{" "}
                        {saveResult.contacts.length === 1 ? "person" : "people"} to People
                        {saveResult.emailsFound > 0
                          ? ` · ${saveResult.emailsFound} email${saveResult.emailsFound === 1 ? "" : "s"} found`
                          : ""}
                      </p>
                    </div>
                    <ul className="mt-3 grid gap-2">
                      {saveResult.contacts.map((contact) => (
                        <li
                          key={contact.id}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[#a0e8c3] bg-white/70 px-3 py-2 text-[12.5px]"
                        >
                          <span className="font-semibold text-neutral-900">{contact.fullName}</span>
                          {contact.position && <span className="text-neutral-600">{contact.position}</span>}
                          {contact.email ? (
                            <span className="inline-flex items-center gap-1 text-[#1b6d50]">
                              <Mail size={13} aria-hidden="true" /> {contact.email}
                            </span>
                          ) : (
                            <span className="text-neutral-500">
                              {result.premium ? "No email found yet" : "Email lookup on paid plans"}
                            </span>
                          )}
                          {contact.phoneNumber && (
                            <span className="inline-flex items-center gap-1 text-neutral-700">
                              <Phone size={13} aria-hidden="true" /> {contact.phoneNumber}
                            </span>
                          )}
                          {contact.location && (
                            <span className="inline-flex items-center gap-1 text-neutral-500">
                              <MapPin size={13} aria-hidden="true" /> {contact.location}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    {saveResult.warnings.length > 0 && (
                      <ul className="mt-2.5 grid gap-1 text-[12px] leading-5 text-[#7e5e16]">
                        {saveResult.warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    )}
                    <div className="mt-3.5 flex flex-wrap gap-2 max-sm:flex-col max-sm:items-stretch">
                      <button
                        type="button"
                        onClick={() => navigate("/contacts")}
                        className="btn-primary btn-sm"
                      >
                        <Glyph icon={UsersRound} size={14} /> Open People
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          navigate(`/companies?lead=${encodeURIComponent(saveResult.leadId)}`)
                        }
                        className="btn-ghost btn-sm"
                      >
                        <Glyph icon={Building2} size={14} /> Open company
                      </button>
                      {!result.premium && (
                        <button
                          type="button"
                          onClick={() => navigate("/billing")}
                          className="btn-ghost btn-sm"
                        >
                          <Glyph icon={Sparkles} size={14} /> Unlock emails
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="alert-dismiss"
                    onClick={() => setSaveResult(null)}
                  >
                    Dismiss
                  </button>
                </section>
              )}

              {result.people.length > 0 ? (
                <>
                  <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-[#e6dfd2] bg-white/80 px-4 py-3">
                    <p className="text-[12.5px] font-semibold text-neutral-700">
                      {selectedPeople.length > 0
                        ? `${selectedPeople.length} selected`
                        : "Pick one or more people to save"}
                    </p>
                    <p className="text-[12px] text-neutral-500">
                      {result.premium
                        ? "Verified email lookup runs for each saved person."
                        : "Free saves profiles without email lookup."}
                    </p>
                    <button
                      type="button"
                      onClick={() => void savePeople(selectedPeople)}
                      disabled={saving || discovering || selectedPeople.length === 0}
                      className="btn-primary btn-sm ml-auto max-sm:w-full"
                    >
                      <Glyph icon={UserPlus} size={15} />
                      {saving
                        ? "Saving…"
                        : selectedPeople.length > 0
                          ? `Save ${selectedPeople.length} ${selectedPeople.length === 1 ? "person" : "people"} to People`
                          : "Save selected to People"}
                    </button>
                  </div>

                  <div className="mt-4 grid gap-4 md:grid-cols-2">
                    {result.people.map((person) => {
                      const key = personKey(person);
                      const isSaved = savedKeys.has(key);
                      const isSelected = selected.has(key);
                      return (
                        <article
                          key={key}
                          className={`card-glow flex flex-col p-5 ${
                            person.isBestMatch && result.people.length > 1
                              ? "md:col-span-2 !border-[#7bdead] bg-[#fbfdf7]"
                              : ""
                          } ${isSelected && !isSaved ? "!border-[#26a665] ring-1 ring-[#26a665]/35" : ""}`}
                        >
                          <div className="flex items-start gap-3">
                            <span
                              className="grid size-12 shrink-0 place-items-center rounded-full border border-[#b1eecd] bg-[#dff5e9] text-[13px] font-semibold text-[#1e835a]"
                              aria-hidden="true"
                            >
                              {initialsOf(person.fullName)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <h4 className="truncate text-[15.5px] font-semibold text-neutral-900">
                                  {person.fullName}
                                </h4>
                                <span className={`chip ${person.isBestMatch ? "chip-sky" : "chip-teal"}`}>
                                  {person.isTarget ? "Your search" : person.fitLabel}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[13px] font-medium text-neutral-700">
                                {person.position || "Role not listed"}
                              </p>
                              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-neutral-500">
                                <span className="inline-flex items-center gap-1">
                                  <Building2 size={12} aria-hidden="true" />
                                  {person.company || result.company.name}
                                </span>
                                {person.location && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="inline-flex items-center gap-1">
                                      <MapPin size={12} aria-hidden="true" />
                                      {person.location}
                                    </span>
                                  </>
                                )}
                              </p>
                            </div>
                            {isSaved ? (
                              <span className="chip chip-teal shrink-0">
                                <Check size={12} aria-hidden="true" /> Saved
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => toggleSelected(key)}
                                aria-pressed={isSelected}
                                aria-label={
                                  isSelected
                                    ? `Deselect ${person.fullName}`
                                    : `Select ${person.fullName}`
                                }
                                className={`grid size-6 shrink-0 place-items-center rounded-full border text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#26a665] ${
                                  isSelected
                                    ? "border-transparent bg-[#17150f] text-white"
                                    : "border-neutral-300 bg-white text-transparent hover:border-[#26a665]"
                                }`}
                              >
                                <Glyph icon={Check} size={12} strokeWidth={3} />
                              </button>
                            )}
                          </div>

                          {person.reason && (
                            <p className="mt-3 text-[13px] leading-6 text-neutral-600">{person.reason}</p>
                          )}

                          <div className="mt-3.5 flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-100">
                              <div
                                className={`h-full rounded-full ${fitTone(person)}`}
                                style={{ width: `${Math.max(6, Math.min(100, person.fitScore))}%` }}
                              />
                            </div>
                            <span className="font-mono text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                              Fit {person.fitScore}
                            </span>
                          </div>

                          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-neutral-100 pt-3.5">
                            {person.linkedinUrl && (
                              <a
                                href={person.linkedinUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-ghost btn-xs"
                              >
                                <span className="scale-[.8]" aria-hidden="true">
                                  <LinkedInIcon />
                                </span>
                                LinkedIn
                              </a>
                            )}
                            <a
                              href={person.evidenceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn-ghost btn-xs"
                            >
                              <Glyph icon={ExternalLink} size={13} /> Source
                            </a>
                            <div className="ml-auto">
                              {isSaved ? (
                                <span className="text-[11.5px] font-semibold text-[#1d7552]">
                                  In People
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void savePeople([person])}
                                  disabled={saving || discovering}
                                  className="btn-primary btn-xs"
                                >
                                  <Glyph icon={UserPlus} size={13} /> Save
                                </button>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="empty-state mt-4">
                  <span className="empty-icon" aria-hidden="true">
                    <Glyph icon={UserRound} size={22} />
                  </span>
                  <h3 className="empty-title">No named people verified yet</h3>
                  <p className="empty-copy">
                    We found {result.company.name}
                    {result.company.domain ? ` (${result.company.domain})` : ""}, but couldn't confirm a named
                    decision-maker from public sources. Try pasting a specific person's LinkedIn profile URL,
                    or check the company's team page.
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {result.company.website && (
                      <a
                        href={result.company.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-ghost btn-sm"
                      >
                        <Glyph icon={ExternalLink} size={14} /> Open website
                      </a>
                    )}
                    {result.company.linkedinUrl && (
                      <a
                        href={result.company.linkedinUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-ghost btn-sm"
                      >
                        <span className="scale-[.8]" aria-hidden="true">
                          <LinkedInIcon />
                        </span>
                        Open LinkedIn page
                      </a>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </section>

      <SendingOverlay
        open={discovering}
        eyebrow="LEAD FINDER"
        statusLabel="Searching"
        icon={Telescope}
        title="Finding your best contact"
        subtitle={
          query.trim()
            ? `Reading “${query.trim().slice(0, 90)}${query.trim().length > 90 ? "…" : ""}” — confirming the company and ranking its people.`
            : "Confirming the company and ranking its people."
        }
        steps={[
          "Reading the link or name",
          "Confirming the exact company",
          "Scanning founders, leaders, and hiring contacts",
          "Ranking the best-fit person to contact"
        ]}
        stepIntervalMs={1600}
      />

      <SendingOverlay
        open={saving}
        eyebrow="SAVING CONTACTS"
        statusLabel="Saving"
        icon={UserPlus}
        title={savingTitle}
        subtitle={
          billing?.premium
            ? "Matching the company, saving the profile, and looking up verified contact details."
            : "Matching the company and adding the profile to your People directory."
        }
        steps={[
          "Confirming the company match",
          "Saving to your People directory",
          billing?.premium ? "Looking up verified work emails" : "Skipping email lookup on Free",
          "Refreshing your contacts"
        ]}
        stepIntervalMs={1300}
      />
    </main>
  );
}
