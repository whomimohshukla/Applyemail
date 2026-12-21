const logged = new Set<string>();

/**
 * Log a recurring failure once per distinct message instead of on every
 * reconnect attempt. Redis outages otherwise produce thousands of identical
 * stack traces and bury the errors that actually need attention.
 */
export function logErrorOnce(label: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const key = `${label}:${message}`;
  if (logged.has(key)) return;
  logged.add(key);
  // Safety valve for workloads that generate many distinct messages.
  if (logged.size > 200) logged.clear();
  console.error(label, error);
}
