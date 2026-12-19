import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { request } from "./lib/api.js";
import { BILLING_CHANGED_EVENT, toast } from "./lib/feedback.js";
import { getBillingSummary, type BillingSummary } from "./lib/billing-api.js";
import { ToastProvider } from "./components/ToastProvider.js";
import { WorkspaceShell } from "./components/WorkspaceShell.js";
import { PlanSelectionPage } from "./components/PlanSelectionPage.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { Chatbot } from "./components/Chatbot.js";
import { Wordmark } from "./components/Logo.js";
import type { User } from "./types/user.js";

const named = <T,>(loader: Promise<Record<string, T>>, key: string) =>
  loader.then((module) => ({ default: module[key] }));

// Each route is its own chunk so the landing page and workspace pages don't
// ship the entire app in one bundle.
const HomePage = lazy(() => named(import("./pages/HomePage.js"), "HomePage"));
const SettingsPage = lazy(() => named(import("./pages/SettingsPage.js"), "SettingsPage"));
const AuthPage = lazy(() => named(import("./pages/AuthPage.js"), "AuthPage"));
const ResearchPage = lazy(() => named(import("./pages/ResearchPage.js"), "ResearchPage"));
const LeadFinderPage = lazy(() => named(import("./pages/LeadFinderPage.js"), "LeadFinderPage"));
const QuickSendPage = lazy(() => named(import("./pages/QuickSendPage.js"), "QuickSendPage"));
const CompaniesPage = lazy(() => named(import("./pages/CompaniesPage.js"), "CompaniesPage"));
const ContactsPage = lazy(() => import("./pages/ContactsPage.js"));
const CampaignsPage = lazy(() => import("./pages/CampaignsPage.js"));
const CampaignCreatePage = lazy(() => import("./pages/CampaignCreatePage.js"));
const CampaignDetailPage = lazy(() => import("./pages/CampaignDetailPage.js"));
const SentPage = lazy(() => import("./pages/SentPage.js"));
const FollowUpsPage = lazy(() => import("./pages/FollowUpsPage.js"));
const BillingPage = lazy(() => named(import("./pages/BillingPage.js"), "BillingPage"));

function PageLoader() {
  return (
    <main className="app-aurora grid min-h-screen place-items-center" aria-label="Loading page">
      <div className="flex flex-col items-center gap-5">
        <div className="flex items-center gap-2.5">
          <Wordmark className="text-[23px] text-neutral-900" />
        </div>
        <span className="size-4 animate-spin rounded-full border-2 border-[#cfe0bf] border-t-[#557648]" aria-hidden="true" />
      </div>
    </main>
  );
}

// Shared across StrictMode's double effect run so a visitor's landing-page
// mount only asks the server once whether a session exists.
let bootAuthRequest: Promise<{ user: User }> | null = null;

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [pathname, setPathname] = useState(window.location.pathname);
  const [search, setSearch] = useState(window.location.search);
  const [locationState, setLocationState] = useState<any>(window.history.state || {});
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [billingUnavailable, setBillingUnavailable] = useState(false);
  // Kicked off once on mount, in parallel with the /auth/me lookup below.
  // Previously billing only started after the user resolved, so workspace
  // boot paid auth latency + billing latency back to back.
  const billingBootRef = useRef<Promise<BillingSummary | null> | null>(null);

  function navigate(path: string, state?: any) {
    const url = new URL(path, window.location.origin);
    window.history.pushState(state || {}, "", `${url.pathname}${url.search}`);
    setPathname(url.pathname);
    setSearch(url.search);
    setLocationState(state || {});
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  useEffect(() => {
    const updatePathname = () => {
      setPathname(window.location.pathname);
      setSearch(window.location.search);
      setLocationState(window.history.state || {});
      window.scrollTo({ top: 0, behavior: "auto" });
    };
    window.addEventListener("popstate", updatePathname);
    return () => window.removeEventListener("popstate", updatePathname);
  }, []);

  // Expose a tiny navigation helper so shared components (header, cards) can
  // navigate without a full page reload.
  useEffect(() => {
    (window as unknown as { appNavigate?: (path: string, state?: unknown) => void }).appNavigate = navigate;
  });

  // Smooth, accessible scroll reveals. Content stays visible when motion is
  // reduced or IntersectionObserver is unavailable; otherwise sections marked
  // with `data-reveal` fade/slide in as they enter the viewport.
  useEffect(() => {
    const root = document.documentElement;
    const reveals = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]:not(.is-visible)"));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduceMotion || typeof IntersectionObserver === "undefined") {
      reveals().forEach((element) => element.classList.add("is-visible"));
      return;
    }

    root.classList.add("reveal-enabled");
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -6% 0px", threshold: 0.06 }
    );

    let frame = 0;
    const scan = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => reveals().forEach((element) => observer.observe(element)));
    };
    scan();

    // Results and campaign cards appear after data loads, so watch for new
    // nodes instead of only scanning the initial render.
    const mutations = new MutationObserver(scan);
    mutations.observe(document.body, { childList: true, subtree: true });

    return () => {
      mutations.disconnect();
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [pathname, search]);

  const loadUser = useCallback(async () => {
    setSessionError("");
    // Never let a sleeping/unreachable API hold the public landing page on
    // the boot spinner forever — fail open to the landing/auth routes.
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    try {
      bootAuthRequest ??= request<{ user: User }>("/auth/me", { signal: controller.signal });
      const result = await bootAuthRequest;
      setUser(result.user);
      setName(result.user.name);
      // Start billing right after the session is confirmed instead of on
      // mount, so signed-out visitors on the landing page never trigger a
      // 401 billing request in the console.
      billingBootRef.current = getBillingSummary().catch(() => null);
    } catch (loadError) {
      bootAuthRequest = null;
      const message = loadError instanceof Error ? loadError.message : "Could not load your session.";
      if (message === "Authentication required") {
        setUser(null);
      } else {
        // A rate limit, network blip, or server error is not the same as being
        // signed out. Keep the message for protected routes only — public
        // landing/auth pages still render (see renderPage).
        const unreachable =
          loadError instanceof Error &&
          (loadError.name === "AbortError" ||
            /failed to fetch|networkerror|load failed|aborted|abort/i.test(loadError.message));
        setUser(null);
        setSessionError(
          unreachable
            ? "We couldn't reach the ApplyEmail server. Check your connection and try again."
            : message
        );
      }
    } finally {
      window.clearTimeout(timeout);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUser();
  }, [loadUser]);

  // Plan state is needed before the workspace renders: first-time accounts
  // choose a plan, and everyone else sees their live quota in the shell.
  useEffect(() => {
    if (!user) {
      setBilling(null);
      setBillingUnavailable(false);
      return;
    }
    let cancelled = false;
    setBillingUnavailable(false);
    void (async () => {
      const boot = billingBootRef.current ? await billingBootRef.current : null;
      if (cancelled) return;
      if (boot) {
        setBilling(boot);
        return;
      }
      // The boot-time fetch ran before this session existed (signed out at
      // page load), so fetch fresh now that login completed.
      try {
        const summary = await getBillingSummary();
        if (!cancelled) setBilling(summary);
      } catch {
        // A failed summary must not block the workspace. Server-side quota
        // checks still protect every research request.
        if (!cancelled) {
          setBilling(null);
          setBillingUnavailable(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      void getBillingSummary().then(setBilling).catch(() => undefined);
    };
    window.addEventListener(BILLING_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(BILLING_CHANGED_EVENT, refresh);
  }, [user?.id]);

  async function refreshBilling() {
    if (!user) return;
    try {
      setBilling(await getBillingSummary());
    } catch {
      // Keep the last known quota; the next run reports the real limit.
    }
  }

  // Signed-in users should never land on the sign-in screens.
  useEffect(() => {
    if (user && (pathname === "/login" || pathname === "/signup")) {
      navigate("/workspace");
    }
  }, [user, pathname]);

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await request<{ user: User }>("/users/me", {
        method: "PATCH",
        body: JSON.stringify({ name })
      });
      setUser((current) => current ? { ...current, ...result.user } : current);
      setMessage("Your name has been updated.");
      toast.success("Profile saved.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not update your profile.");
      toast.error(saveError instanceof Error ? saveError.message : "Could not update your profile.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await request("/auth/logout", { method: "POST" });
      setUser(null);
      setName("");
      setMessage("");
      setError("");
      toast.success("You've been signed out.");
      navigate("/");
    } catch (signOutError) {
      setError(signOutError instanceof Error ? signOutError.message : "Could not sign out.");
      toast.error(signOutError instanceof Error ? signOutError.message : "Could not sign out.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    setBusy(true);
    setError("");
    try {
      await request("/users/me", { method: "DELETE" });
      setUser(null);
      setName("");
      toast.success("Your account and data have been deleted.");
      navigate("/");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete your account.");
      toast.error(deleteError instanceof Error ? deleteError.message : "Could not delete your account.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <ToastProvider>
        <main className="grid min-h-screen place-items-center" aria-label="Loading ApplyEmail">
          <div className="flex flex-col items-center gap-5">
            <div className="flex items-center gap-2.5">
                  <Wordmark className="text-[23px] text-neutral-900" />
            </div>
            <span className="size-4 animate-spin rounded-full border-2 border-[#cfe0bf] border-t-[#557648]" aria-hidden="true" />
          </div>
        </main>
      </ToastProvider>
    );
  }

  if (user && !billing && !billingUnavailable) {
    return <ToastProvider><PageLoader /></ToastProvider>;
  }

  // New accounts, and any account that has never chosen a plan, pick one
  // before entering the workspace. Admin accounts skip this gate.
  if (user && billing && !billing.selected) {
    return (
      <ToastProvider>
        <PlanSelectionPage
          user={user}
          summary={billing}
          onComplete={(next) => {
            setBilling(next);
            navigate("/workspace");
          }}
          onSignOut={() => void signOut()}
        />
      </ToastProvider>
    );
  }

  function renderPage() {
    if (!user) {
      const isAuthRoute = pathname === "/login" || pathname === "/signup";
      const isWorkspaceRoute =
        pathname === "/workspace" ||
        pathname === "/settings" ||
        pathname === "/companies" ||
        pathname === "/lead-finder" ||
        pathname === "/quick-send" ||
        pathname === "/billing" ||
        pathname === "/contacts" ||
        pathname === "/follow-ups" ||
        pathname === "/sent" ||
        pathname === "/campaigns" ||
        pathname.startsWith("/campaigns/");

      if (isAuthRoute) {
        return (
          <AuthPage
            mode={pathname === "/signup" ? "signup" : "login"}
            error={error}
            onAuthenticated={(authenticatedUser) => {
              setUser(authenticatedUser);
              setName(authenticatedUser.name);
              setError("");
              toast.success(
                pathname === "/signup"
                  ? `Welcome to ApplyEmail, ${authenticatedUser.name.split(" ")[0]}.`
                  : "You're signed in."
              );
              navigate("/workspace");
            }}
            navigate={navigate}
          />
        );
      }

      // The landing page must always open, even when the API is down,
      // unreachable, or not deployed yet. Only deep links into the signed-in
      // workspace surface a connection error.
      if (!sessionError || !isWorkspaceRoute) {
        return <HomePage navigate={navigate} />;
      }

      return (
        <main className="app-aurora grid min-h-screen place-items-center px-4 py-12 text-neutral-800">
          <div className="card-dark border-dark w-full max-w-md p-7 text-center">
            <div className="flex items-center justify-center gap-2.5">
              <Wordmark className="text-[21px] text-neutral-900" />
            </div>
            <h1 className="mt-6 text-xl font-semibold tracking-[-0.02em] text-neutral-900">
              We could not load your workspace
            </h1>
            <p className="mt-2 text-sm leading-6 text-neutral-500">
              This is usually temporary. Your data is safe — retry in a moment.
            </p>
            <div className="alert alert-error mt-5 text-left" role="alert">
              <p>{sessionError}</p>
            </div>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void loadUser();
                }}
                className="btn-primary btn-sm"
              >
                Try again
              </button>
              <button type="button" onClick={() => navigate("/")} className="btn-ghost btn-sm">
                Back to home
              </button>
            </div>
          </div>
        </main>
      );
    }

    if (pathname === "/settings") {
      return (
        <SettingsPage
          user={user}
          name={name}
          busy={busy}
          message={message}
          error={error}
          onNameChange={setName}
          onSave={saveProfile}
          onSignOut={signOut}
          onDelete={() => void deleteAccount()}
          navigate={navigate}
          isAdmin={billing?.isAdmin ?? false}
        />
      );
    }

    if (pathname === "/companies") {
      return <CompaniesPage key={`${pathname}${search}`} navigate={navigate} />;
    }

    if (pathname === "/lead-finder") {
      return <LeadFinderPage navigate={navigate} />;
    }

    if (pathname === "/quick-send") {
      return <QuickSendPage navigate={navigate} />;
    }

    if (pathname === "/billing") {
      return <BillingPage navigate={navigate} />;
    }

    if (pathname === "/contacts") {
      return <ContactsPage navigate={navigate} />;
    }

    if (pathname === "/follow-ups") {
      return <FollowUpsPage navigate={navigate} />;
    }

    if (pathname === "/sent") {
      return <SentPage navigate={navigate} />;
    }

    if (pathname === "/campaigns/create") {
      return (
        <CampaignCreatePage
          navigate={navigate}
          locationState={locationState as { contactIds?: string[] } | undefined}
        />
      );
    }

    if (pathname.startsWith("/campaigns/")) {
      const campaignId = decodeURIComponent(pathname.replace("/campaigns/", "").replace(/\/$/, ""));
      return <CampaignDetailPage campaignId={campaignId} navigate={navigate} />;
    }

    if (pathname === "/campaigns") {
      return <CampaignsPage navigate={navigate} />;
    }

    return (
      <ResearchPage
        user={user}
        billing={billing}
        onRefreshBilling={() => void refreshBilling()}
        onUpgrade={() => navigate("/billing")}
        onOpenCompanies={() => navigate("/companies")}
        onOpenCompany={(leadId) => navigate(leadId ? `/companies?lead=${encodeURIComponent(leadId)}` : "/companies")}
      />
    );
  }

  const content = (
    <div key={`${pathname}${search}`} id="main-content" tabIndex={-1} className="page-enter focus:outline-none">
      <ErrorBoundary resetKey={`${pathname}${search}`}>
        <Suspense fallback={<PageLoader />}>{renderPage()}</Suspense>
      </ErrorBoundary>
    </div>
  );

  return (
    <ToastProvider>
      {user ? (
        <WorkspaceShell user={user} billing={billing} pathname={pathname} search={search} navigate={navigate}>
          {content}
        </WorkspaceShell>
      ) : content}
      <Chatbot signedIn={Boolean(user)} />
    </ToastProvider>
  );
}
