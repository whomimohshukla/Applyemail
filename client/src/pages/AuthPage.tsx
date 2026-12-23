import { useEffect, useState } from "react";
import { ArrowRight, GoogleIcon, LinkedInIcon, LockIcon } from "../components/Icons.js";
import { LogoMark, Wordmark } from "../components/Logo.js";
import { authUrl, request } from "../lib/api.js";
import type { User } from "../types/user.js";

type AuthMode = "login" | "signup";

const oauthErrorMessages: Record<string, string> = {
  linkedin_signin_failed: "LinkedIn rejected the app credentials. Update LINKEDIN_CLIENT_SECRET in server/.env with the secret from your LinkedIn developer app, then try again.",
  linkedin_cancelled: "LinkedIn sign-in was cancelled.",
  linkedin_email_unavailable: "LinkedIn did not share a verified email address. Add an email to your LinkedIn account and try again.",
  linkedin_not_configured: "LinkedIn sign-in is not configured on this server yet.",
  linkedin_missing_claims: "LinkedIn did not return the details we need. Please try again.",
  google_signin_failed: "Google could not finish signing you in. Please try again.",
  google_cancelled: "Google sign-in was cancelled.",
  google_email_unavailable: "Google did not share a verified email address. Try another account.",
  google_not_configured: "Google sign-in is not configured on this server yet.",
  google_missing_claims: "Google did not return the details we need. Please try again.",
  signin_expired: "That sign-in attempt expired. Please start again."
};

function oauthErrorMessage(code: string) {
  return oauthErrorMessages[code] ?? "Sign-in could not be completed. Please try again.";
}

export function AuthPage({
  mode,
  error,
  onAuthenticated,
  navigate
}: {
  mode: AuthMode;
  error: string;
  onAuthenticated: (user: User) => void;
  navigate: (path: string) => void;
}) {
  const isSignup = mode === "signup";
  const [step, setStep] = useState<"details" | "code">("details");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busyAction, setBusyAction] = useState<"send" | "verify" | null>(null);
  const busy = busyAction !== null;
  const [formError, setFormError] = useState("");
  const [status, setStatus] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [oauthError, setOauthError] = useState("");
  const [providers, setProviders] = useState<{ google: boolean; linkedin: boolean } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("error");
    if (code) {
      setOauthError(oauthErrorMessage(code));
      params.delete("error");
      params.delete("provider");
      const query = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    }
    void request<{ providers: { google: boolean; linkedin: boolean } }>("/auth/providers")
      .then((result) => setProviders(result.providers))
      .catch(() => setProviders(null));
  }, []);

  useEffect(() => {
    if (resendIn === 0) return;
    const timer = window.setTimeout(() => setResendIn((remaining) => remaining - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  async function sendCode(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setBusyAction("send");
    setFormError("");
    setStatus("");
    try {
      await request<{ message: string }>("/auth/email/code", {
        method: "POST",
        body: JSON.stringify({ intent: mode, ...(isSignup ? { name } : {}), email })
      });
      setStep("code");
      setCode("");
      setResendIn(60);
      setStatus(`Your verification email is queued. It can take a few moments to arrive at ${email}.`);
    } catch (sendError) {
      setFormError(sendError instanceof Error ? sendError.message : "Could not send a verification code.");
    } finally {
      setBusyAction(null);
    }
  }

  async function verifyCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusyAction("verify");
    setFormError("");
    try {
      const result = await request<{ user: User }>("/auth/email/verify", {
        method: "POST",
        body: JSON.stringify({ email, code })
      });
      onAuthenticated(result.user);
    } catch (verifyError) {
      setFormError(verifyError instanceof Error ? verifyError.message : "Could not verify the code.");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <main className="relative grid min-h-screen place-items-center overflow-hidden app-aurora px-4 py-10 text-neutral-800">
      <div className="landing-grid pointer-events-none absolute inset-0 opacity-70" aria-hidden="true" />
      <div className="relative z-10 w-full max-w-[440px]">
        <a className="mx-auto mb-8 inline-flex min-h-11 items-center gap-2.5 rounded-lg px-2 font-sans text-[17px] font-semibold tracking-[-.045em] text-neutral-800" href="/" onClick={(event) => { event.preventDefault(); navigate("/"); }} aria-label="ApplyEmail home">
          <LogoMark size={32} />
          <Wordmark />
        </a>

        <section className="rounded-2xl border border-neutral-200/90 bg-white p-8 shadow-[0_24px_70px_-45px_rgba(21,19,15,.22)] max-sm:p-6">
          <div className="mb-7 text-center">
            <p className="eyebrow">
              {step === "code" ? "STEP 2 OF 2 · EMAIL VERIFICATION" : isSignup ? "STEP 1 OF 2 · CREATE YOUR ACCOUNT" : "STEP 1 OF 2 · WELCOME BACK"}
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-[-.045em] sm:text-4xl">
              {step === "code" ? "Check your inbox" : isSignup ? "Start with a clear next step." : "Sign in to ApplyEmail."}
            </h1>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-neutral-500">
              {step === "code"
                ? `We sent a secure sign-in code to ${email}.`
                : isSignup
                  ? "Create your account to start researching companies that fit your goals."
                  : "Continue your company research and pick up where you left off."}
            </p>
          </div>

          {step === "details" ? (
            <>
              <div className="grid gap-3">
                <a
                  href={providers?.google === false ? undefined : authUrl("google")}
                  aria-disabled={providers?.google === false}
                  title={providers?.google === false ? "Google sign-in is not configured on this server yet." : undefined}
                  className={`btn-ghost w-full !justify-center !rounded-xl ${providers?.google === false ? "pointer-events-none opacity-50" : ""}`}
                >
                  <GoogleIcon /> Continue with Google
                </a>
                <a
                  href={providers?.linkedin === false ? undefined : authUrl("linkedin")}
                  aria-disabled={providers?.linkedin === false}
                  title={providers?.linkedin === false ? "LinkedIn sign-in is not configured on this server yet." : undefined}
                  className={`btn-ghost w-full !justify-center !rounded-xl ${providers?.linkedin === false ? "pointer-events-none opacity-50" : ""}`}
                >
                  <LinkedInIcon /> Continue with LinkedIn
                </a>
                {providers?.linkedin === false && (
                  <p className="text-center text-[11px] leading-5 text-neutral-500">LinkedIn sign-in is not configured on this server yet.</p>
                )}
              </div>

              <div className="my-6 flex items-center gap-3 text-[10px] font-medium tracking-[.12em] text-neutral-400">
                <span className="h-px flex-1 bg-neutral-200" />
                OR CONTINUE WITH EMAIL
                <span className="h-px flex-1 bg-neutral-200" />
              </div>

              <form className="grid gap-4" onSubmit={(event) => void sendCode(event)}>
                {isSignup && (
                  <label className="grid gap-1.5 text-xs font-medium text-neutral-600" htmlFor="auth-name">
                    Full name
                    <input
                      id="auth-name"
                      autoComplete="name"
                      autoFocus
                      className="field-input"
                      value={name}
                      disabled={busy}
                      onChange={(event) => setName(event.target.value)}
                      maxLength={80}
                      required
                      placeholder="Alex Morgan"
                    />
                  </label>
                )}
                <label className="grid gap-1.5 text-xs font-medium text-neutral-600" htmlFor="auth-email">
                  Email address
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    autoFocus={!isSignup}
                    className="field-input"
                    value={email}
                    disabled={busy}
                    onChange={(event) => setEmail(event.target.value)}
                    maxLength={254}
                    required
                    placeholder="you@example.com"
                  />
                </label>
                <button
                  type="submit"
                  disabled={busy}
                  aria-busy={busy}
                  className="btn-primary mt-1 w-full"
                >
                  {isSignup ? "Create account" : "Continue with email"}
                  <ArrowRight />
                </button>
              </form>
            </>
          ) : (
            <form className="grid gap-4" onSubmit={(event) => void verifyCode(event)}>
              <label className="grid gap-1.5 text-xs font-medium text-neutral-600" htmlFor="auth-code">
                Six-digit verification code
                <input
                  id="auth-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  autoFocus
                  className="field-input !h-14 text-center font-mono !text-2xl tracking-[.4em]"
                  value={code}
                  disabled={busy}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  required
                  minLength={6}
                  maxLength={6}
                  placeholder="000000"
                  aria-describedby="code-expiry"
                />
              </label>
              <p id="code-expiry" className="-mt-2 text-xs text-neutral-500">The code expires in 10 minutes.</p>
              <p className="rounded-lg bg-[#f7f3eb] px-3 py-2.5 text-xs leading-5 text-neutral-600" role="status">
                Your code is being delivered. Check your inbox and spam folder.
              </p>
              <button
                type="submit"
                disabled={busy || code.length !== 6}
                aria-busy={busy}
                className="btn-primary w-full"
              >
                Verify and continue
                <ArrowRight />
              </button>
              <div className="flex items-center justify-between gap-3 text-xs text-neutral-500">
                <button type="button" className="rounded py-1 underline-offset-4 hover:text-neutral-800 hover:underline" onClick={() => { setStep("details"); setCode(""); setFormError(""); setStatus(""); }}>
                  Use a different email
                </button>
                <button type="button" className="rounded py-1 underline-offset-4 hover:text-neutral-800 hover:underline disabled:cursor-not-allowed disabled:text-neutral-400" disabled={busy || resendIn > 0} onClick={() => void sendCode()}>
                  {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                </button>
              </div>
            </form>
          )}

          {(formError || oauthError || error) && <p className="alert alert-error mt-4" role="alert">{formError || oauthError || error}</p>}
          {status && step === "code" && <p className="sr-only" role="status">{status}</p>}

          {step === "details" && (
            <p className="mt-5 flex items-center justify-center gap-2 text-xs text-neutral-500">
              <LockIcon /> Secure, passwordless sign-in
            </p>
          )}
        </section>

        <p className="mt-6 text-center text-sm text-neutral-500">
          {isSignup ? "Already have an account?" : "New to ApplyEmail?"}{" "}
          <a className="font-medium text-neutral-800 underline decoration-neutral-300 underline-offset-4 hover:decoration-neutral-700" href={isSignup ? "/login" : "/signup"} onClick={(event) => { event.preventDefault(); navigate(isSignup ? "/login" : "/signup"); }}>
            {isSignup ? "Sign in" : "Create an account"}
          </a>
        </p>
        <a className="mt-2 flex min-h-10 items-center justify-center text-center text-xs text-neutral-500 transition hover:text-neutral-800" href="/" onClick={(event) => { event.preventDefault(); navigate("/"); }}>
          Back to ApplyEmail
        </a>
      </div>
    </main>
  );
}
