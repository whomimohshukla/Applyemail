import { useState } from "react";
import { BadgeCheck, LockKeyhole, Sparkles } from "lucide-react";
import { PlanCards } from "./PlanCards.js";
import { LogoMark, Wordmark } from "./Logo.js";
import { BILLING_CHANGED_EVENT, toast } from "../lib/feedback.js";
import {
  checkoutPlan,
  type BillingSummary,
  type PlanId
} from "../lib/billing-api.js";
import type { User } from "../types/user.js";

export function PlanSelectionPage({
  user,
  summary,
  onComplete,
  onSignOut
}: {
  user: User;
  summary: BillingSummary;
  onComplete: (summary: BillingSummary) => void;
  onSignOut: () => void;
}) {
  const [busyPlan, setBusyPlan] = useState<PlanId | null>(null);

  async function choose(plan: PlanId) {
    if (busyPlan) return;
    setBusyPlan(plan);
    try {
      const next = await checkoutPlan(plan);
      window.dispatchEvent(new Event(BILLING_CHANGED_EVENT));
      toast.success(
        plan === "FREE"
          ? "You're on the Free plan. 3 searches are included each month."
          : `${summary.plans.find((item) => item.id === plan)?.name ?? plan} is active. Every outreach feature is unlocked.`
      );
      onComplete(next);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not activate that plan.");
    } finally {
      setBusyPlan(null);
    }
  }

  return (
    <main className="plan-select-page app-aurora min-h-screen w-full px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto w-full max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <span className="inline-flex items-center gap-2.5 text-neutral-900">
            <LogoMark size={32} className="shrink-0" />
            <Wordmark className="text-[24px]" />
          </span>
          <button
            type="button"
            onClick={onSignOut}
            className="rounded-lg px-2 py-1 text-[12px] font-medium text-neutral-500 transition hover:text-neutral-900"
          >
            Signed in as {user.email} · Sign out
          </button>
        </header>

        <section className="mx-auto mt-10 max-w-2xl text-center sm:mt-14">
          <p className="eyebrow">One last step</p>
          <h1 className="mt-2 font-display text-4xl font-semibold tracking-[-.055em] text-neutral-900 sm:text-5xl">
            Choose how you want to <span className="gradient-text">search</span>.
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-[15px] leading-7 text-neutral-600">
            Start free with 3 company searches each month, or unlock verified emails,
            sending, and campaigns with Starter or Pro. Switch or cancel any time.
          </p>
        </section>

        <div className="mt-9 sm:mt-12">
          <PlanCards
            plans={summary.plans}
            currentPlan={summary.selected ? summary.plan : undefined}
            isAdmin={summary.isAdmin}
            busyPlan={busyPlan}
            onChoose={(plan) => void choose(plan)}
          />
        </div>

        <div className="plan-select-trust mx-auto mt-8 flex max-w-3xl flex-wrap items-center justify-center gap-x-7 gap-y-3 text-[12px] font-medium text-neutral-600">
          <span className="inline-flex items-center gap-1.5">
            <BadgeCheck size={15} className="text-[#26a16e]" aria-hidden="true" />
            No card required for Free
          </span>
          <span className="inline-flex items-center gap-1.5">
            <LockKeyhole size={14} className="text-[#26a16e]" aria-hidden="true" />
            {summary.checkoutMode === "razorpay" ? "Secure Razorpay checkout" : "Test checkout · no card needed"}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Sparkles size={14} className="text-[#ca321c]" aria-hidden="true" />
            Cancel or switch any time
          </span>
        </div>
      </div>
    </main>
  );
}
