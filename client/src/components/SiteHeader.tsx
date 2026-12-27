import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  CreditCard,
  LogOut,
  Play,
  Settings,
  User
} from "lucide-react";
import { LogoMark, Wordmark } from "./Logo.js";
import { UserAvatar } from "./UserAvatar.js";
import { FlowShowcase } from "./FlowShowcase.js";
import { request } from "../lib/api.js";

type NavItem = { label: string; path: string; match: (path: string) => boolean };
type HeaderUser = { id: string; name: string; email: string };

/**
 * Signed-in bar stays minimal on purpose: the four workspace destinations.
 * Billing lives in the profile menu (it's an account setting, not a workspace),
 * and there is no second "New search" button duplicating Research / the logo.
 */
const workspaceNav: NavItem[] = [
  { label: "Research", path: "/workspace", match: (path) => path === "/workspace" || path === "/" },
  { label: "Quick send", path: "/quick-send", match: (path) => path === "/quick-send" },
  { label: "Companies", path: "/companies", match: (path) => path === "/companies" },
  { label: "Campaigns", path: "/campaigns", match: (path) => path.startsWith("/campaigns") },
  { label: "Sent", path: "/sent", match: (path) => path === "/sent" },
  { label: "Contacts", path: "/contacts", match: (path) => path === "/contacts" }
];

const publicSectionIds = ["features", "for-you", "how-it-works", "pricing"] as const;

function appNavigate(path: string) {
  const navigate = (window as unknown as { appNavigate?: (path: string) => void }).appNavigate;
  if (navigate) {
    navigate(path);
  } else {
    window.location.href = path;
  }
}

/**
 * The header mounts once per page, so cache the profile lookup at module
 * level: navigating between workspace pages doesn't refetch /auth/me.
 */
let cachedUser: HeaderUser | null | undefined;
let pendingUser: Promise<HeaderUser | null> | null = null;

function loadHeaderUser(): Promise<HeaderUser | null> {
  if (cachedUser !== undefined) return Promise.resolve(cachedUser);
  pendingUser ??= (async () => {
    try {
      const result = await request<{ user: HeaderUser }>("/auth/me");
      cachedUser = { id: result.user.id, name: result.user.name, email: result.user.email };
      return cachedUser;
    } catch {
      // Do not cache a transient failure (rate limit, network blip) — the
      // next page mount should try again instead of showing a blank avatar.
      return null;
    } finally {
      pendingUser = null;
    }
  })();
  return pendingUser;
}

function initialsOf(user: HeaderUser | null) {
  const source = user?.name?.trim() || user?.email?.trim() || "";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * One slim bar for both states.
 * - Public: How it works · Why ApplyEmail · Product tour | Sign in · Get started
 * - Signed in: Research · Companies · Campaigns · Contacts | avatar menu
 * No link is repeated anywhere else in the bar. Ask Ava lives only in the
 * floating chat launcher, so it isn't duplicated here three times anymore.
 */
export function SiteHeader({ signedIn = false, onWatchTour }: { signedIn?: boolean; onWatchTour?: () => void }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileRendered, setMobileRendered] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [elevated, setElevated] = useState(false);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const [user, setUser] = useState<HeaderUser | null>(cachedUser ?? null);
  const [signingOut, setSigningOut] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const profileButtonRef = useRef<HTMLButtonElement | null>(null);
  const mobilePanelRef = useRef<HTMLDivElement | null>(null);
  const scrollProgressRef = useRef<HTMLSpanElement | null>(null);
  const currentPath = window.location.pathname;

  // Keep the mobile panel mounted long enough to play its close animation.
  useEffect(() => {
    if (mobileOpen) {
      setMobileRendered(true);
      return;
    }
    const timer = window.setTimeout(() => setMobileRendered(false), 220);
    return () => window.clearTimeout(timer);
  }, [mobileOpen]);

  // Scroll: one passive, rAF-throttled listener drives the elevated glass bar,
  // the reading-progress line, and the active in-page section highlight. The
  // progress line is updated imperatively so scrolling never re-renders React.
  useEffect(() => {
    let ticking = false;
    let lastElevated: boolean | null = null;
    let lastSection: string | null = null;

    const update = () => {
      ticking = false;
      const scrollY = window.scrollY;

      const nextElevated = scrollY > 10;
      if (nextElevated !== lastElevated) {
        lastElevated = nextElevated;
        setElevated(nextElevated);
      }

      const scrollable = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight
      );
      const progress = Math.min(1, Math.max(0, scrollY / scrollable));
      const progressBar = scrollProgressRef.current;
      if (progressBar) {
        progressBar.style.transform = `scaleX(${progress.toFixed(4)})`;
      }

      if (!signedIn) {
        // The marker sits a little below the sticky bar so a section becomes
        // active as its heading settles into view.
        const marker = scrollY + Math.min(190, window.innerHeight * 0.32);
        let current: string | null = null;
        for (const id of publicSectionIds) {
          const section = document.getElementById(id);
          if (!section) continue;
          const top = section.getBoundingClientRect().top + scrollY;
          const bottom = top + section.offsetHeight;
          if (marker >= top && marker < bottom) current = id;
        }
        if (current !== lastSection) {
          lastSection = current;
          setActiveSection(current);
        }
      }
    };

    const requestUpdate = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", requestUpdate, { passive: true });
    window.addEventListener("resize", requestUpdate, { passive: true });
    return () => {
      window.removeEventListener("scroll", requestUpdate);
      window.removeEventListener("resize", requestUpdate);
    };
  }, [signedIn]);

  // Real identity for the avatar/menu, fetched once (module-cached).
  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    void loadHeaderUser().then((fetched) => {
      if (!cancelled) setUser(fetched);
    });
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  // Close on Escape (returning focus to the avatar) or outside click.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (profileOpen) {
        setProfileOpen(false);
        profileButtonRef.current?.focus();
      }
      setMobileOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!headerRef.current?.contains(event.target as Node)) {
        setProfileOpen(false);
        setMobileOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [profileOpen]);

  // When mobile menu opens, move focus to the first actionable item.
  useEffect(() => {
    if (!mobileOpen) return;
    const timer = window.setTimeout(() => {
      const first = mobilePanelRef.current?.querySelector<HTMLElement>(
        'a[href], button:not([disabled])'
      );
      first?.focus();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [mobileOpen]);

  const closeAll = () => {
    setMobileOpen(false);
    setProfileOpen(false);
  };

  const go = (path: string) => {
    closeAll();
    appNavigate(path);
  };

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    cachedUser = undefined;
    pendingUser = null;
    try {
      await request("/auth/logout", { method: "POST" });
    } catch {
      // Session may already be gone — leaving is still the right outcome.
    }
    // Full reload: resets the app-level user state cleanly to signed-out.
    window.location.href = "/";
  }

  // Arrow-key navigation inside the profile menu.
  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')
    );
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? items[(index + 1) % items.length] ?? items[0]
        : items[(index - 1 + items.length) % items.length] ?? items[items.length - 1];
    next.focus();
  }

  const initials = initialsOf(user);
  const firstName = user?.name?.trim().split(/\s+/)[0] ?? null;
  const barElevated = elevated || mobileOpen || profileOpen;

  const profileItems = [
    { icon: Settings, label: "Settings", onSelect: () => go("/settings") },
    { icon: CreditCard, label: "Billing", onSelect: () => go("/billing") },
    {
      icon: Play,
      label: "Product tour",
      onSelect: () => {
        closeAll();
        setTourOpen(true);
      }
    }
  ];

  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <header
        ref={headerRef}
        className={`site-header ${barElevated ? "site-header-elevated" : ""} ${elevated ? "site-header-scrolled" : ""}`}
      >
        <div className="site-header-inner mx-auto flex w-full max-w-6xl items-center gap-3 px-4 sm:gap-5 sm:px-6">
          <button
            type="button"
            onClick={() => go(signedIn ? "/workspace" : "/")}
            className="site-logo inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-full text-[17px] font-semibold tracking-[-.045em] text-neutral-900 transition-opacity hover:opacity-80"
            aria-label="ApplyEmail home"
          >
            <span className="site-logo-mark inline-flex shrink-0">
              <LogoMark size={30} />
            </span>
            <Wordmark />
          </button>

          {!signedIn ? (
            <>
              <nav className="hidden flex-1 items-center justify-center md:flex" aria-label="Main navigation">
                <div className="site-public-nav">
                  <a
                    className={`site-nav-link ${activeSection === "features" ? "site-nav-link-active" : ""}`}
                    aria-current={activeSection === "features" ? "location" : undefined}
                    href="#features"
                  >
                    Features
                  </a>
                  <a
                    className={`site-nav-link ${activeSection === "how-it-works" ? "site-nav-link-active" : ""}`}
                    aria-current={activeSection === "how-it-works" ? "location" : undefined}
                    href="#how-it-works"
                  >
                    How it works
                  </a>
                  <a
                    className={`site-nav-link ${activeSection === "for-you" ? "site-nav-link-active" : ""}`}
                    aria-current={activeSection === "for-you" ? "location" : undefined}
                    href="#for-you"
                  >
                    Who it's for
                  </a>
                  <a
                    className={`site-nav-link ${activeSection === "pricing" ? "site-nav-link-active" : ""}`}
                    aria-current={activeSection === "pricing" ? "location" : undefined}
                    href="#pricing"
                  >
                    Pricing
                  </a>
                  <button
                    type="button"
                    className="site-nav-link"
                    onClick={() => (onWatchTour ? onWatchTour() : setTourOpen(true))}
                  >
                    Product tour
                  </button>
                </div>
              </nav>
              <div className="ml-auto flex items-center gap-1.5 md:ml-0">
                <button type="button" onClick={() => go("/login")} className="site-nav-link px-2.5 max-md:hidden">
                  Sign in
                </button>
                <button type="button" onClick={() => go("/signup")} className="site-header-cta group inline-flex h-[38px] items-center gap-1.5 rounded-full bg-[#1e855b] px-4 text-[13px] font-semibold text-white shadow-[0_12px_24px_-14px_rgba(30,133,91,.9)] transition hover:-translate-y-0.5 hover:bg-[#186b49] hover:shadow-[0_16px_30px_-14px_rgba(30,133,91,.9)] max-md:hidden">
                  Get started
                  <ArrowRight size={14} className="transition-transform duration-200 group-hover:translate-x-0.5" />
                </button>
              </div>
            </>
          ) : (
            <>
              <nav className="site-workspace-nav hidden flex-1 items-center justify-center md:flex" aria-label="Workspace navigation">
                <div className="site-nav-pill">
                  {workspaceNav.map((item) => {
                    const active = item.match(currentPath);
                    return (
                      <button
                        key={item.path}
                        type="button"
                        onClick={() => go(item.path)}
                        aria-current={active ? "page" : undefined}
                        className={`site-nav-pill-item ${active ? "is-active" : ""}`}
                      >
                        <span className="relative z-[1]">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </nav>

              <div className="relative ml-auto hidden shrink-0 md:ml-0 md:block">
                <button
                  ref={profileButtonRef}
                  type="button"
                  onClick={() => setProfileOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={profileOpen}
                  aria-label={user ? `Account menu for ${user.name}` : "Account menu"}
                  className={`site-profile-trigger group ${profileOpen ? "is-open" : ""}`}
                >
                  {user ? (
                    <UserAvatar
                      user={user}
                      size={34}
                      className="shrink-0 ring-2 ring-white/80 transition group-hover:ring-[#c9eeda]"
                    />
                  ) : (
                    <span className="grid size-[34px] shrink-0 place-items-center rounded-full bg-[#1a1813] text-[12px] font-semibold text-white ring-2 ring-white/80 transition group-hover:ring-[#c9eeda]">
                      {initials ?? <User size={15} aria-hidden="true" />}
                    </span>
                  )}
                  <span className="hidden min-w-0 max-w-[132px] text-left lg:block">
                    <span className="block truncate text-[12.5px] font-semibold leading-4 text-neutral-800">
                      {firstName || "Account"}
                    </span>
                    <span className="block truncate text-[10px] leading-3 text-neutral-500">Workspace</span>
                  </span>
                  <ChevronDown
                    size={14}
                    aria-hidden="true"
                    className={`shrink-0 text-neutral-400 transition-transform duration-200 ${profileOpen ? "rotate-180" : ""}`}
                  />
                </button>

                {profileOpen && (
                  <div
                    role="menu"
                    aria-label="Account menu"
                    onKeyDown={onMenuKeyDown}
                    className="site-menu absolute right-0 top-[calc(100%+10px)] w-64 origin-top-right rounded-2xl border border-[#e6dfd2] bg-white p-1.5 shadow-[0_28px_60px_-24px_rgba(26,24,19,0.4)]"
                  >
                    <div className="flex items-center gap-3 px-3 pb-2.5 pt-2">
                      {user ? (
                        <UserAvatar user={user} size={40} className="shrink-0" />
                      ) : (
                        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#dff5e9] text-[13px] font-bold text-[#1d7552]">
                          {initials ?? <User size={17} aria-hidden="true" />}
                        </span>
                      )}
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-neutral-900">
                          {user?.name?.trim() || "Your account"}
                        </span>
                        <span className="block truncate text-xs text-neutral-500">
                          {user?.email || "Signed in to ApplyEmail"}
                        </span>
                      </span>
                    </div>
                    <div className="mx-2 my-1 h-px bg-neutral-100" aria-hidden="true" />
                    {profileItems.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        role="menuitem"
                        onClick={item.onSelect}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-neutral-700 transition hover:bg-[#e1f6eb] hover:text-neutral-900"
                      >
                        <item.icon size={16} aria-hidden="true" className="shrink-0 text-neutral-400" />
                        {item.label}
                      </button>
                    ))}
                    <div className="mx-2 my-1 h-px bg-neutral-100" aria-hidden="true" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void signOut()}
                      disabled={signingOut}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-[#9e200f] transition hover:bg-[#fdf1ea] disabled:opacity-60"
                    >
                      <LogOut size={16} aria-hidden="true" className="shrink-0" />
                      {signingOut ? "Signing out…" : "Sign out"}
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          <button
            type="button"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            aria-controls="site-mobile-nav"
            onClick={() => setMobileOpen((open) => !open)}
            className={`site-burger md:hidden ${mobileOpen ? "is-open" : ""}`}
          >
            <span className="site-burger-box" aria-hidden="true">
              <span className="site-burger-line" />
              <span className="site-burger-line" />
              <span className="site-burger-line" />
            </span>
          </button>
        </div>

        <div className="site-scroll-progress" aria-hidden="true">
          <span ref={scrollProgressRef} className="site-scroll-progress-bar" />
        </div>

        {mobileRendered && (
          <nav
            id="site-mobile-nav"
            ref={mobilePanelRef}
            className={`site-mobile-panel md:hidden ${mobileOpen ? "is-open" : "is-closed"}`}
            aria-label={signedIn ? "Workspace navigation" : "Main navigation"}
            aria-hidden={!mobileOpen}
          >
            <div className="site-mobile-panel-inner mx-auto w-full max-w-6xl px-4 pb-4 pt-2">
              {signedIn ? (
                <>
                  <div className="site-mobile-account">
                    {user ? (
                      <UserAvatar user={user} size={42} className="shrink-0 ring-2 ring-[#e6dfd2]" />
                    ) : (
                      <span className="grid size-[42px] shrink-0 place-items-center rounded-full bg-[#1a1813] text-[13px] font-semibold text-white">
                        {initials ?? <User size={16} aria-hidden="true" />}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-semibold text-neutral-900">{user?.name?.trim() || "Your account"}</span>
                      <span className="block truncate text-[11px] text-neutral-500">{user?.email || "Signed in to ApplyEmail"}</span>
                    </span>
                  </div>

                  <p className="site-mobile-section-label">Workspace</p>
                  <div className="grid gap-1.5">
                    {workspaceNav.map((item, index) => {
                      const active = item.match(currentPath);
                      return (
                        <button
                          key={item.path}
                          type="button"
                          onClick={() => go(item.path)}
                          aria-current={active ? "page" : undefined}
                          style={{ animationDelay: `${index * 28}ms` }}
                          className={`site-mobile-link ${active ? "is-active" : ""}`}
                        >
                          <span>{item.label}</span>
                          {active && <span className="site-mobile-link-dot" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>

                  <div className="site-mobile-divider" aria-hidden="true" />
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => go("/settings")} className="site-mobile-action">
                      <Settings size={15} aria-hidden="true" />
                      Settings
                    </button>
                    <button type="button" onClick={() => go("/billing")} className="site-mobile-action">
                      <CreditCard size={15} aria-hidden="true" />
                      Billing
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => { closeAll(); void signOut(); }}
                    disabled={signingOut}
                    className="site-mobile-signout"
                  >
                    <LogOut size={15} aria-hidden="true" />
                    {signingOut ? "Signing out…" : "Sign out"}
                  </button>
                </>
              ) : (
                <>
                  <p className="site-mobile-section-label">Menu</p>
                  <div className="grid gap-1.5">
                    {[
                      { label: "Features", href: "#features" },
                      { label: "How it works", href: "#how-it-works" },
                      { label: "Who it's for", href: "#for-you" },
                      { label: "Pricing", href: "#pricing" }
                    ].map((item, index) => (
                      <a
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileOpen(false)}
                        style={{ animationDelay: `${index * 28}ms` }}
                        className="site-mobile-link"
                      >
                        {item.label}
                      </a>
                    ))}
                    <button
                      type="button"
                      style={{ animationDelay: "112ms" }}
                      onClick={() => {
                        setMobileOpen(false);
                        if (onWatchTour) onWatchTour();
                        else setTourOpen(true);
                      }}
                      className="site-mobile-link"
                    >
                      <span className="inline-flex items-center gap-2"><Play size={14} aria-hidden="true" className="text-[#2ba16f]" />Product tour</span>
                    </button>
                  </div>
                  <div className="site-mobile-divider" aria-hidden="true" />
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => go("/login")} className="site-mobile-action justify-center">Sign in</button>
                    <button type="button" onClick={() => go("/signup")} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#1e855b] px-3 py-2.5 text-sm font-semibold text-white transition hover:bg-[#186b49]">
                      Get started <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  </div>
                </>
              )}
            </div>
          </nav>
        )}
      </header>

      <FlowShowcase
        open={tourOpen}
        onClose={() => setTourOpen(false)}
        eyebrow="PRODUCT TOUR"
        title="A guided look at ApplyEmail"
        subtitle="Five connected steps — start free with company research, then unlock verified work emails, sending, and automatic follow-ups on Starter or Pro."
        onContinue={() => {
          setTourOpen(false);
          appNavigate(signedIn ? "/workspace" : "/signup");
        }}
        continueLabel={signedIn ? "Start a search" : "Get started"}
      />
    </>
  );
}
