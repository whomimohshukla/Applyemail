/**
 * App-wide feedback bus.
 *
 * Anything in the app can announce a toast or drive the whole-site loader
 * without needing React context — important because the API layer
 * (`lib/api.ts`) sits below every page and is where fetches actually happen.
 * `ToastProvider` listens for these events and renders them.
 */
export const TOAST_EVENT = "applyemail:toast";
export const LOADER_START_EVENT = "applyemail:loader-start";
export const LOADER_STOP_EVENT = "applyemail:loader-stop";
export const RUNS_CHANGED_EVENT = "applyemail:runs-changed";
export const BILLING_CHANGED_EVENT = "applyemail:billing-changed";
export const ACTIVITY_CHANGED_EVENT = "applyemail:activity-changed";

export type ToastKind = "success" | "error" | "info" | "warning";

export type ToastDetail = {
  kind: ToastKind;
  message: string;
  description?: string;
  /** Milliseconds before auto-dismiss. Provider defaults apply when omitted. */
  duration?: number;
};

export type ToastOptions = { description?: string; duration?: number };

export function showToast(kind: ToastKind, message: string, options?: ToastOptions) {
  if (typeof window === "undefined" || !message.trim()) return;
  window.dispatchEvent(
    new CustomEvent<ToastDetail>(TOAST_EVENT, {
      detail: { kind, message: message.trim(), description: options?.description, duration: options?.duration }
    })
  );
}

export const toast = {
  success: (message: string, options?: ToastOptions) => showToast("success", message, options),
  error: (message: string, options?: ToastOptions) => showToast("error", message, options),
  info: (message: string, options?: ToastOptions) => showToast("info", message, options),
  warning: (message: string, options?: ToastOptions) => showToast("warning", message, options)
};

/**
 * Legacy names kept for existing callers (BillingPage imported
 * `{ success, error }` from the old ToastProvider). They now dispatch real
 * events instead of writing broken innerHTML into a container that never
 * existed, which is why those toasts silently never appeared before.
 */
export function success(message: string, duration?: number) {
  showToast("success", message, duration ? { duration } : undefined);
}

export function error(message: string, duration?: number) {
  showToast("error", message, duration ? { duration } : undefined);
}

export function info(message: string, duration?: number) {
  showToast("info", message, duration ? { duration } : undefined);
}

export function warning(message: string, duration?: number) {
  showToast("warning", message, duration ? { duration } : undefined);
}

export function startGlobalLoading() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LOADER_START_EVENT));
}

export function stopGlobalLoading() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LOADER_STOP_EVENT));
}


export function notifyActivityChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
}
