const API_BASE = "/api/v1";

export type PlanId = "FREE" | "STARTER" | "PRO";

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

export type BillingSummary = {
  plan: PlanId;
  planName: string;
  premium: boolean;
  isAdmin: boolean;
  selected: boolean;
  status: "ACTIVE" | "TRIALING" | "PAST_DUE" | "CANCELED";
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
  usage: {
    monthlySearches: number;
    dailySearches: number;
    monthlyLimit: number | null;
    dailyLimit: number | null;
    remainingSearches: number | null;
    periodStart: string;
    periodEnd: string;
    resetsAt: string;
  };
  plans: PlanDefinition[];
};

export type CheckoutResponse = {
  demo: boolean;
  plan: PlanId;
  order: { id: string; amount: number; currency: string } | null;
  keyId: string | null;
  message: string;
  summary: BillingSummary;
};

type RazorpayResponse = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};

type RazorpayOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  handler: (response: RazorpayResponse) => void;
  modal?: { ondismiss?: () => void };
  theme?: { color?: string };
  prefill?: { name?: string; email?: string };
};

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void; close?: () => void };
  }
}

async function readError(response: Response, fallback: string) {
  const error = await response.json().catch(() => null) as { error?: string } | null;
  return error?.error || fallback;
}

export async function getBillingSummary(): Promise<BillingSummary> {
  const response = await fetch(`${API_BASE}/billing/summary`, {
    credentials: "include"
  });
  if (!response.ok) throw new Error(await readError(response, "Could not load your plan."));
  return response.json() as Promise<BillingSummary>;
}

export async function selectFreePlan(): Promise<BillingSummary> {
  const response = await fetch(`${API_BASE}/billing/select-plan`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan: "FREE" })
  });
  if (!response.ok) throw new Error(await readError(response, "Could not save your plan."));
  return response.json() as Promise<BillingSummary>;
}

export async function startCheckout(plan: PlanId): Promise<CheckoutResponse> {
  const response = await fetch(`${API_BASE}/billing/checkout`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan })
  });
  if (!response.ok) throw new Error(await readError(response, "Could not start checkout."));
  return response.json() as Promise<CheckoutResponse>;
}

export async function confirmCheckout(input: {
  plan: PlanId;
  paymentId: string;
  orderId: string;
  signature: string;
}): Promise<BillingSummary> {
  const response = await fetch(`${API_BASE}/billing/confirm`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      plan: input.plan,
      paymentId: input.paymentId,
      orderId: input.orderId,
      signature: input.signature
    })
  });
  if (!response.ok) throw new Error(await readError(response, "Could not confirm payment."));
  return response.json() as Promise<BillingSummary>;
}

export async function cancelSubscription(): Promise<BillingSummary> {
  const response = await fetch(`${API_BASE}/billing/cancel`, {
    method: "POST",
    credentials: "include"
  });
  if (!response.ok) throw new Error(await readError(response, "Could not cancel your plan."));
  return response.json() as Promise<BillingSummary>;
}

function loadRazorpayScript() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-razorpay="checkout"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Could not load the payment window.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.razorpay = "checkout";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load the payment window."));
    document.body.appendChild(script);
  });
}

/**
 * Activate a plan. Demo mode returns immediately; Razorpay opens its hosted
 * checkout and resolves only after the payment has been confirmed server-side.
 */
export async function checkoutPlan(plan: PlanId): Promise<BillingSummary> {
  if (plan === "FREE") return selectFreePlan();

  const result = await startCheckout(plan);
  if (result.demo) return result.summary;
  if (!result.order || !result.keyId) {
    throw new Error("Checkout is not configured correctly. Please try again.");
  }

  await loadRazorpayScript();
  if (!window.Razorpay) throw new Error("Could not open the payment window.");

  return new Promise<BillingSummary>((resolve, reject) => {
    const checkout = new window.Razorpay!({
      key: result.keyId!,
      order_id: result.order!.id,
      amount: result.order!.amount,
      currency: result.order!.currency || "INR",
      name: "ApplyEmail",
      description: `${result.summary.plans.find((item) => item.id === plan)?.name ?? plan} plan`,
      handler: (response) => {
        void confirmCheckout({
          plan,
          paymentId: response.razorpay_payment_id,
          orderId: response.razorpay_order_id,
          signature: response.razorpay_signature
        }).then(resolve).catch(reject);
      },
      modal: {
        ondismiss: () => reject(new Error("Checkout closed before payment was completed."))
      },
      theme: { color: "#f55b43" }
    });
    checkout.open();
  });
}
