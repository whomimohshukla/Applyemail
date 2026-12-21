import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { cacheRedis, withTimeout } from "../config/redis.js";
import { bumpCacheVersion, cacheDel, cached } from "./cache.service.js";

/**
 * Plan catalogue and quota enforcement.
 *
 * Free is for trying the workflow. Starter and Pro unlock every outreach
 * feature and differ only in how many company searches are included each
 * month. Non-admin accounts also share a small daily safety cap so a single
 * account cannot burn through provider credits in one sitting.
 */
export type PlanId = "FREE" | "STARTER" | "PRO";
export type BillingStatus = "ACTIVE" | "TRIALING" | "PAST_DUE" | "CANCELED";

export const RESEARCH_DAILY_CAP = 5;

export type PlanDefinition = {
  id: PlanId;
  name: string;
  tagline: string;
  priceInr: number;
  priceUsd: number;
  monthlySearches: number | null;
  dailySearches: number | null;
  premium: boolean;
  recommended: boolean;
  features: string[];
};

const PLAN_CATALOG: Record<PlanId, PlanDefinition> = {
  FREE: {
    id: "FREE",
    name: "Free",
    tagline: "Try the research workflow",
    priceInr: 0,
    priceUsd: 0,
    monthlySearches: 3,
    dailySearches: RESEARCH_DAILY_CAP,
    premium: false,
    recommended: false,
    features: [
      "3 company searches each month",
      "Evidence-backed company matches",
      "Fit scores and hiring signals",
      "Public team and LinkedIn discovery",
      "Saved companies and search history"
    ]
  },
  STARTER: {
    id: "STARTER",
    name: "Starter",
    tagline: "For a focused, steady job hunt",
    priceInr: 249,
    priceUsd: 3,
    monthlySearches: 30,
    dailySearches: RESEARCH_DAILY_CAP,
    premium: true,
    recommended: false,
    features: [
      "30 company searches each month",
      "Everything in Free",
      "Verified work emails and phone numbers",
      "AI-written, fully editable outreach",
      "Sending with automatic follow-ups",
      "Campaigns and the full contacts directory"
    ]
  },
  PRO: {
    id: "PRO",
    name: "Pro",
    tagline: "For an active, always-on search",
    priceInr: 499,
    priceUsd: 6,
    monthlySearches: 100,
    dailySearches: RESEARCH_DAILY_CAP,
    premium: true,
    recommended: true,
    features: [
      "100 company searches each month",
      "Everything in Starter",
      "Room for multiple searches every week",
      "Campaigns with per-person AI drafts",
      "Full sent history with follow-up tracking",
      "Email and phone lookups on every contact"
    ]
  }
};

export const PLAN_DEFINITIONS: PlanDefinition[] = Object.values(PLAN_CATALOG);

const ADMIN_EMAILS = new Set(
  (env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
);

export type BillingUsage = {
  monthlySearches: number;
  dailySearches: number;
  monthlyLimit: number | null;
  dailyLimit: number | null;
  remainingSearches: number | null;
  periodStart: string;
  periodEnd: string;
  resetsAt: string;
};

export type BillingSummary = {
  plan: PlanId;
  planName: string;
  premium: boolean;
  isAdmin: boolean;
  selected: boolean;
  status: BillingStatus;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  priceInr: number;
  priceUsd: number;
  interval: "month";
  checkoutMode: "razorpay" | "demo";
  benefits: string[];
  limits: {
    monthlySearches: number | null;
    dailySearches: number | null;
  };
  usage: BillingUsage;
  plans: PlanDefinition[];
};

export type ResearchLimitReason = "MONTHLY_LIMIT" | "DAILY_LIMIT";

export class ResearchLimitError extends Error {
  readonly status: number;
  readonly code = "RESEARCH_LIMIT";
  readonly details: {
    reason: ResearchLimitReason;
    plan: PlanId;
    planName: string;
    monthlySearches: number;
    monthlyLimit: number | null;
    dailySearches: number;
    dailyLimit: number | null;
    resetsAt: string;
    upgradeUrl: string;
  };

  constructor(summary: BillingSummary, reason: ResearchLimitReason) {
    const limit = reason === "DAILY_LIMIT"
      ? summary.limits.dailySearches
      : summary.limits.monthlySearches;
    const used = reason === "DAILY_LIMIT"
      ? summary.usage.dailySearches
      : summary.usage.monthlySearches;
    const message = reason === "DAILY_LIMIT"
      ? `You've reached the daily limit of ${limit} searches. Your allowance resets tomorrow.`
      : summary.plan === "FREE"
        ? `You've used all ${used} free searches this month. Upgrade to keep searching now, or your free searches reset on ${formatResetDate(summary.usage.resetsAt)}.`
        : `You've used all ${used} searches included in ${summary.planName} this month. Upgrade for a larger allowance, or it resets on ${formatResetDate(summary.usage.resetsAt)}.`;

    super(message);
    this.name = "ResearchLimitError";
    this.status = reason === "DAILY_LIMIT" ? 429 : 402;
    this.details = {
      reason,
      plan: summary.plan,
      planName: summary.planName,
      monthlySearches: summary.usage.monthlySearches,
      monthlyLimit: summary.limits.monthlySearches,
      dailySearches: summary.usage.dailySearches,
      dailyLimit: summary.limits.dailySearches,
      resetsAt: summary.usage.resetsAt,
      upgradeUrl: "/billing"
    };
  }
}

function formatResetDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "the start of your next billing period"
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function isRazorpayConfigured() {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

function startOfUtcMonth(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function nextUtcMonth(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

function startOfUtcDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function isPaidAndActive(sub: { plan: PlanId; status: BillingStatus; currentPeriodEnd: Date | null } | null) {
  if (!sub) return false;
  if (sub.plan === "FREE") return false;
  if (sub.status !== "ACTIVE" && sub.status !== "TRIALING") return false;
  if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() < Date.now()) return false;
  return true;
}

function effectivePlan(sub: { plan: PlanId; status: BillingStatus; currentPeriodEnd: Date | null } | null): PlanId {
  return isPaidAndActive(sub) ? sub!.plan : "FREE";
}

export async function isAdminUser(userId: string): Promise<boolean> {
  if (ADMIN_EMAILS.size === 0) return false;
  // Admin membership changes only via server config, so it is safe to cache.
  // This check runs on nearly every premium-gated request; without the cache
  // each one paid a remote-database round-trip before doing any real work.
  return cached(`admin:${userId}`, 300, async () => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true }
    });
    return Boolean(user && ADMIN_EMAILS.has(user.email.toLowerCase()));
  });
}

/**
 * True when the user has any paid plan (or is an admin). Expired paid plans
 * are treated as Free so no endpoint keeps serving premium data after lapse.
 *
 * Cached briefly and invalidated by every plan mutation below, because this
 * runs inside the premium middleware and contact-masking paths.
 */
export async function hasPremiumAccess(userId: string): Promise<boolean> {
  return cached(`premium:${userId}`, 30, async () => {
    if (await isAdminUser(userId)) return true;
    const sub = await prisma.subscription.findUnique({ where: { userId } });
    return isPaidAndActive(sub as { plan: PlanId; status: BillingStatus; currentPeriodEnd: Date | null } | null);
  });
}

async function invalidatePlanCaches(userId: string): Promise<void> {
  await cacheDel(`premium:${userId}`, `billing:${userId}`);
  // Contact masking depends on the plan, so cached contact pages must be
  // re-rendered under the new plan's visibility rules.
  await bumpCacheVersion("contacts", userId);
}

/**
 * Drop the cached billing summary. Called when usage changes outside this
 * service (a new research run is created), so quotas shown in the UI stay
 * current. Quota enforcement itself always reads fresh counts — see
 * `assertResearchAllowed`.
 */
export async function invalidateBillingCache(userId: string): Promise<void> {
  await cacheDel(`billing:${userId}`);
}

export async function getBillingSummary(
  userId: string,
  options?: { fresh?: boolean }
): Promise<BillingSummary> {
  // The summary is fetched on every workspace boot and sidebar render, and
  // computing it costs several remote-database queries. Serve it from Redis
  // for a few seconds; plan changes and new research runs invalidate it,
  // and quota checks pass `fresh` to always recount.
  if (!options?.fresh) {
    return cached(`billing:${userId}`, 60, () => computeBillingSummary(userId));
  }
  const summary = await computeBillingSummary(userId);
  return summary;
}

async function computeBillingSummary(userId: string): Promise<BillingSummary> {
  const [existingSub, isAdmin] = await Promise.all([
    prisma.subscription.findUnique({ where: { userId } }),
    isAdminUser(userId)
  ]);
  // Only first-time accounts need a row created; an upsert on every read
  // turned a pure lookup into a write round-trip.
  const sub = existingSub ?? await prisma.subscription.create({ data: { userId } });

  const plan = effectivePlan(sub as { plan: PlanId; status: BillingStatus; currentPeriodEnd: Date | null });
  const definition = PLAN_CATALOG[plan];
  const premium = isAdmin || plan !== "FREE";
  const now = new Date();
  const paidPeriod = plan !== "FREE" && sub.currentPeriodStart;
  const periodStart = paidPeriod ? sub.currentPeriodStart! : startOfUtcMonth(now);
  const periodEnd = plan !== "FREE" && sub.currentPeriodEnd ? sub.currentPeriodEnd : nextUtcMonth(now);

  const [monthlySearches, dailySearches] = await Promise.all([
    prisma.researchRun.count({
      where: { userId, createdAt: { gte: periodStart } }
    }),
    prisma.researchRun.count({
      where: { userId, createdAt: { gte: startOfUtcDay(now) } }
    })
  ]);

  const monthlyLimit = isAdmin ? null : definition.monthlySearches;
  const dailyLimit = isAdmin ? null : definition.dailySearches;
  const remainingSearches = monthlyLimit === null
    ? null
    : Math.max(0, monthlyLimit - monthlySearches);

  return {
    plan,
    planName: isAdmin ? "Admin" : definition.name,
    premium,
    isAdmin,
    selected: isAdmin || Boolean(sub.planSelectedAt) || plan !== "FREE",
    status: sub.status as BillingStatus,
    currentPeriodStart: paidPeriod ? sub.currentPeriodStart!.toISOString() : null,
    currentPeriodEnd: plan !== "FREE" && sub.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
    priceInr: definition.priceInr,
    priceUsd: definition.priceUsd,
    interval: "month",
    checkoutMode: isRazorpayConfigured() ? "razorpay" : "demo",
    benefits: isAdmin
      ? ["Unlimited company searches", "Full outreach access", "No daily search cap"]
      : definition.features,
    limits: { monthlySearches: monthlyLimit, dailySearches: dailyLimit },
    usage: {
      monthlySearches,
      dailySearches,
      monthlyLimit,
      dailyLimit,
      remainingSearches,
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      resetsAt: periodEnd.toISOString()
    },
    plans: PLAN_DEFINITIONS
  };
}

/**
 * Throws a typed error when a non-admin account has used its monthly or daily
 * allowance. Called before a research run is created so no provider credits
 * are spent once a limit has been hit.
 */
export async function assertResearchAllowed(userId: string): Promise<void> {
  // Quota enforcement must never trust a cached count.
  const summary = await getBillingSummary(userId, { fresh: true });
  if (summary.isAdmin) return;

  if (
    summary.limits.dailySearches !== null &&
    summary.usage.dailySearches >= summary.limits.dailySearches
  ) {
    throw new ResearchLimitError(summary, "DAILY_LIMIT");
  }

  if (
    summary.limits.monthlySearches !== null &&
    summary.usage.monthlySearches >= summary.limits.monthlySearches
  ) {
    throw new ResearchLimitError(summary, "MONTHLY_LIMIT");
  }
}

export async function selectFreePlan(userId: string): Promise<BillingSummary> {
  await prisma.subscription.upsert({
    where: { userId },
    update: {
      plan: "FREE",
      status: "ACTIVE",
      currentPeriodStart: null,
      currentPeriodEnd: null,
      planSelectedAt: new Date()
    },
    create: {
      userId,
      plan: "FREE",
      status: "ACTIVE",
      planSelectedAt: new Date()
    }
  });
  await invalidatePlanCaches(userId);
  return getBillingSummary(userId);
}

async function activatePlan(userId: string, plan: Exclude<PlanId, "FREE">) {
  const now = new Date();
  const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  await prisma.subscription.upsert({
    where: { userId },
    update: {
      plan,
      status: "ACTIVE",
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      planSelectedAt: now
    },
    create: {
      userId,
      plan,
      status: "ACTIVE",
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      planSelectedAt: now
    }
  });
  await invalidatePlanCaches(userId);
}

function parsePaidPlan(value: unknown): Exclude<PlanId, "FREE"> {
  if (value === "STARTER" || value === "PRO") return value;
  throw new Error("Choose Starter or Pro to continue to checkout.");
}

/**
 * Start checkout for a paid plan. In demo mode (no Razorpay keys) the plan is
 * activated immediately so the product can be tested end to end.
 */
export async function createCheckout(userId: string, requestedPlan: unknown) {
  const planId = parsePaidPlan(requestedPlan);
  const definition = PLAN_CATALOG[planId];

  if (!isRazorpayConfigured()) {
    await activatePlan(userId, planId);
    return {
      demo: true,
      plan: planId,
      order: null,
      keyId: null,
      message: `${definition.name} activated in test mode.`,
      summary: await getBillingSummary(userId)
    };
  }

  const amount = definition.priceInr * 100;
  const orderResponse = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64")}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      amount,
      currency: "INR",
      receipt: `applyemail_${userId}_${planId}_${Date.now()}`,
      payment_capture: 1,
      notes: { userId, plan: planId }
    })
  });

  if (!orderResponse.ok) {
    const err = await orderResponse.text().catch(() => "Unknown error");
    throw new Error(`Razorpay order creation failed: ${err}`);
  }

  const order = (await orderResponse.json()) as { id: string; amount: number; currency: string };
  // Bind the order to the account and plan so a paid Starter order cannot be
  // confirmed as Pro (the signature alone only proves the order and payment).
  await withTimeout(cacheRedis.set(
    `applyemail:billing-order:${order.id}`,
    JSON.stringify({ userId, plan: planId }),
    "EX",
    60 * 60
  ), 1000, "billing order write");
  return {
    demo: false,
    plan: planId,
    order: { id: order.id, amount: order.amount, currency: order.currency ?? "INR" },
    keyId: env.RAZORPAY_KEY_ID,
    message: "Complete the payment to activate your plan.",
    summary: await getBillingSummary(userId)
  };
}

function verifyRazorpaySignature(paymentId: string, orderId: string, signature: string) {
  const secret = env.RAZORPAY_KEY_SECRET;
  if (!secret) return false;
  const expected = createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  const expectedBuffer = Buffer.from(expected, "utf8");
  const suppliedBuffer = Buffer.from(signature, "utf8");
  return expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer);
}

/**
 * Confirm a Razorpay payment for a specific plan. The signature is verified
 * whenever Razorpay keys are configured; demo mode just activates the plan.
 */
export async function confirmRazorpayPayment(
  userId: string,
  requestedPlan: unknown,
  paymentId: string,
  orderId: string,
  signature: string
) {
  const planId = parsePaidPlan(requestedPlan);
  if (isRazorpayConfigured()) {
    const orderKey = `applyemail:billing-order:${orderId}`;
    const raw = await withTimeout(cacheRedis.get(orderKey), 1000, "billing order read");
    let pending: { userId?: string; plan?: string } | null = null;
    try {
      pending = raw ? (JSON.parse(raw) as { userId?: string; plan?: string }) : null;
    } catch {
      pending = null;
    }
    if (!pending || pending.userId !== userId || pending.plan !== planId) {
      throw new Error("This payment could not be matched to the selected plan. Please start checkout again.");
    }
    if (!verifyRazorpaySignature(paymentId, orderId, signature)) {
      throw new Error("Payment signature could not be verified.");
    }
    await activatePlan(userId, planId);
    await withTimeout(cacheRedis.del(orderKey), 1000, "billing order delete");
    return getBillingSummary(userId);
  }

  await activatePlan(userId, planId);
  return getBillingSummary(userId);
}

export async function cancelSubscription(userId: string) {
  await prisma.subscription.upsert({
    where: { userId },
    update: {
      plan: "FREE",
      status: "CANCELED",
      currentPeriodStart: null,
      currentPeriodEnd: null,
      planSelectedAt: new Date()
    },
    create: {
      userId,
      plan: "FREE",
      status: "CANCELED",
      planSelectedAt: new Date()
    }
  });
  await invalidatePlanCaches(userId);
  return getBillingSummary(userId);
}
