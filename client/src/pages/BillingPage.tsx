import { useEffect, useState } from "react";
import { ArrowLeft, BadgeCheck, CalendarDays, Check, ShieldCheck, Sparkles } from "lucide-react";
import { Glyph } from "../components/Glyph.js";
import { PlanCards } from "../components/PlanCards.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { BILLING_CHANGED_EVENT, toast } from "../lib/feedback.js";
import {
  cancelSubscription,
  checkoutPlan,
  getBillingSummary,
  selectFreePlan,
  type BillingSummary,
  type PlanId
} from "../lib/billing-api.js";

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

function percentUsed(summary: BillingSummary) {
  const limit = summary.limits.monthlySearches;
  if (!limit) return 0;
  return Math.min(100, Math.round((summary.usage.monthlySearches / limit) * 100));
}

export function BillingPage({ navigate }: { navigate: (path: string, state?: unknown) => void }) {
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyPlan, setBusyPlan] = useState<PlanId | null>(null);
  const [pending, setPending] = useState<"free" | "cancel" | null>(null);

  useEffect(() => {
    void load();
  }, []);

  async function load() {
    setLoading(true);
    setLoadError("");
    try {
      setSummary(await getBillingSummary());
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load your plan.";
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  function published(next: BillingSummary) {
    setSummary(next);
    window.dispatchEvent(new Event(BILLING_CHANGED_EVENT));
  }

  async function choose(plan: PlanId) {
    if (!summary || busyPlan || summary.isAdmin || plan === summary.plan) return;
    if (plan === "FREE") {
      setPending("free");
      return;
    }

    setBusyPlan(plan);
    try {
      const next = await checkoutPlan(plan);
      published(next);
      toast.success(`${next.planName} is active. Every outreach feature is unlocked.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change your plan.");
    } finally {
      setBusyPlan(null);
    }
  }

  async function confirmChange() {
    if (!pending) return;
    const action = pending;
    setBusyPlan("FREE");
    try {
      const next = action === "cancel" ? await cancelSubscription() : await selectFreePlan();
      published(next);
      toast.success(
        action === "cancel"
          ? "Your plan is cancelled. You're now on Free."
          : "You're on the Free plan. 3 searches are included each month."
      );
      setPending(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update your plan.");
    } finally {
      setBusyPlan(null);
    }
  }

  const used = summary?.usage.monthlySearches ?? 0;
  const limit = summary?.limits.monthlySearches ?? null;
  const usedPercent = summary ? percentUsed(summary) : 0;
  const meterTone = usedPercent >= 100 ? "is-danger" : usedPercent >= 75 ? "is-warning" : "";
  const paidFeatures = [
    "Verified work emails and phone numbers",
    "AI-written, fully editable outreach",
    "Sending with automatic follow-ups",
    "Campaigns and the full contacts directory",
    "Full sent history with follow-up tracking",
    "Email and phone lookups on every contact"
  ];

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
      <section className="mx-auto w-full max-w-6xl px-6 py-10 max-sm:px-4 max-sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Plan &amp; billing</p>
            <h1 className="page-title">Plans that match your <span className="gradient-text">pace</span></h1>
            <p className="page-subtitle">
              Start free with 3 searches a month. Upgrade for more searches, verified emails,
              sending, and campaigns. Switch or cancel any time.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate("/workspace")}
            className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center"
          >
            <Glyph icon={ArrowLeft} size={14} /> Back to workspace
          </button>
        </div>

        {loadError && !summary && (
          <div className="alert alert-error mt-5" role="alert">
            <p>{loadError}</p>
            <button type="button" onClick={() => void load()} className="alert-dismiss">
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="mt-6 grid gap-5" role="status" aria-live="polite" aria-busy="true">
            <span className="sr-only">Loading your plan…</span>
            <div className="h-44 animate-pulse rounded-2xl border border-neutral-200 bg-white" />
            <div className="grid gap-4 lg:grid-cols-3">
              {[0, 1, 2].map((item) => (
                <div key={item} className="h-96 animate-pulse rounded-2xl border border-neutral-200 bg-white" />
              ))}
            </div>
          </div>
        ) : summary ? (
          <>
            <section className="card-dark border-dark mt-6 overflow-hidden">
              <div className="grid gap-5 p-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <p className="eyebrow">Current plan</p>
                    {summary.isAdmin ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#fcd571] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#7e5e16]">
                        <ShieldCheck size={12} aria-hidden="true" /> Admin
                      </span>
                    ) : summary.premium ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#dbf4e7] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#218a5f]">
                        <BadgeCheck size={12} aria-hidden="true" /> Active
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-neutral-600">
                        Free
                      </span>
                    )}
                  </div>
                  <h2 className="mt-2 text-2xl font-semibold tracking-[-0.03em]">{summary.planName}</h2>
                  <p className="mt-1 max-w-xl text-sm leading-6 text-neutral-600">
                    {summary.isAdmin
                      ? "Admin access: unlimited searches and every outreach feature, with no daily cap."
                      : summary.plan === "FREE"
                        ? "Research three sets of companies each month. Upgrade when you're ready to reach out."
                        : "Every outreach feature is unlocked, including verified emails, sending, and campaigns."}
                  </p>

                  {!summary.isAdmin && (
                    <div className="mt-5 max-w-xl">
                      <div className="flex flex-wrap items-end justify-between gap-2">
                        <p className="text-[13px] font-semibold text-neutral-800">
                          {used} of {limit ?? "∞"} searches used
                        </p>
                        <p className="text-[11px] font-medium text-neutral-500">
                          {summary.usage.remainingSearches === null
                            ? "Unlimited"
                            : `${summary.usage.remainingSearches} left this month`}
                        </p>
                      </div>
                      <div className={`usage-meter mt-2 ${meterTone}`} role="progressbar" aria-valuemin={0} aria-valuemax={limit ?? 100} aria-valuenow={used} aria-label="Monthly search usage">
                        <span style={{ width: `${usedPercent}%` }} />
                      </div>
                      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-500">
                        <span>Up to {summary.limits.dailySearches} searches per day</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {summary.plan === "FREE" ? "Monthly free searches reset" : "Allowance resets"}{" "}
                          {formatDate(summary.usage.resetsAt)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{summary.usage.dailySearches} used today</span>
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-3 sm:min-w-52 sm:items-end">
                  {summary.isAdmin ? (
                    <p className="text-2xl font-semibold tracking-[-0.04em] sm:text-right">
                      Admin access
                    </p>
                  ) : (
                    <p className="text-3xl font-semibold tracking-[-0.04em] sm:text-right">
                      ₹{summary.priceInr.toLocaleString("en-IN")}
                      <span className="text-sm font-medium text-neutral-500"> / month</span>
                    </p>
                  )}
                  {summary.currentPeriodEnd && (
                    <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 sm:justify-end">
                      <CalendarDays size={13} aria-hidden="true" />
                      Renews {formatDate(summary.currentPeriodEnd)}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2 sm:justify-end">
                    <button
                      type="button"
                      onClick={() => navigate("/workspace")}
                      className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center"
                    >
                      Continue researching
                    </button>
                    {summary.premium && !summary.isAdmin && (
                      <button
                        type="button"
                        onClick={() => setPending("cancel")}
                        disabled={busyPlan !== null}
                        className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center"
                      >
                        Cancel plan
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {summary.checkoutMode === "demo" && !summary.isAdmin && (
                <p className="border-t border-neutral-200/70 px-6 py-3 text-[11px] leading-5 text-neutral-500">
                  Payments are in test mode on this server, so plan changes activate instantly without a charge.
                </p>
              )}
            </section>

            <div className="mt-9 flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="eyebrow">Plans</p>
                <h2 className="mt-1 text-xl font-semibold tracking-[-0.03em] text-neutral-900">
                  Choose the allowance that fits your search
                </h2>
                <p className="mt-1 text-sm text-[#163a2a]">
                  Free is always ₹0. Starter and Pro unlock the same outreach features — only the search allowance changes.
                </p>
              </div>
            </div>

            <div className="mt-5">
              <PlanCards
                plans={summary.plans}
                currentPlan={summary.plan}
                isAdmin={summary.isAdmin}
                busyPlan={busyPlan}
                onChoose={(plan) => void choose(plan)}
              />
            </div>

            <section className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,.8fr)]">
              <div className="card-dark border-dark p-5">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 place-items-center rounded-xl bg-[#dbf4e7] text-[#218a5f]" aria-hidden="true">
                    <Sparkles size={16} />
                  </span>
                  <div>
                    <p className="eyebrow">Included with Starter &amp; Pro</p>
                    <h2 className="mt-0.5 text-sm font-semibold text-neutral-900">Everything you need to reach out</h2>
                  </div>
                </div>
                <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
                  {(paidFeatures.length ? paidFeatures : summary.benefits).map((benefit) => (
                    <li key={benefit} className="flex items-start gap-2.5 text-[13px] text-neutral-700">
                      <span className="mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full bg-[#dbf4e7] text-[#218a5f]">
                        <Check size={10} strokeWidth={3} aria-hidden="true" />
                      </span>
                      {benefit}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="card-dark border-dark p-5">
                <p className="eyebrow">Good to know</p>
                <ul className="mt-3 grid gap-3 text-[13px] leading-6 text-neutral-600">
                  <li className="flex gap-2.5">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-[#26a665]" aria-hidden="true" />
                    Free includes 3 company searches each month. Paid plans include 30 and 100.
                  </li>
                  <li className="flex gap-2.5">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-[#f55b43]" aria-hidden="true" />
                    Every account has a daily safety cap of 5 searches. Admin accounts are unlimited.
                  </li>
                  <li className="flex gap-2.5">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-[#eeb327]" aria-hidden="true" />
                    Your companies, contacts, and sent history stay saved if you switch plans.
                  </li>
                </ul>
              </div>
            </section>
          </>
        ) : null}
      </section>

      <ConfirmDialog
        open={pending !== null}
        tone="danger"
        title={pending === "cancel" ? "Cancel your plan?" : "Switch to the Free plan?"}
        description={
          pending === "cancel"
            ? "Verified emails, phone numbers, sending, campaigns, and follow-ups will lock immediately. Your saved companies, contacts, and history stay in your workspace, and Free includes 3 searches a month."
            : "Paid features will lock immediately. Your saved companies, contacts, and history stay in your workspace. Free includes 3 searches a month."
        }
        confirmLabel={pending === "cancel" ? "Cancel plan" : "Switch to Free"}
        cancelLabel="Keep my plan"
        busy={busyPlan !== null}
        onConfirm={() => void confirmChange()}
        onCancel={() => setPending(null)}
      />
    </main>
  );
}
