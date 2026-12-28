import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  Building2,
  ChevronDown,
  ClipboardPaste,
  CreditCard,
  History,
  Inbox,
  LogOut,
  Menu,
  Newspaper,
  PlayCircle,
  Send,
  Settings,
  Sparkles,
  Table2,
  Telescope,
  UsersRound,
  X,
  type LucideIcon
} from "lucide-react";
import { LogoMark, Wordmark } from "./Logo.js";
import { MobileBottomNav } from "./MobileBottomNav.js";
import { UserAvatar } from "./UserAvatar.js";
import { FlowShowcase } from "./FlowShowcase.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { request } from "../lib/api.js";
import { ACTIVITY_CHANGED_EVENT, RUNS_CHANGED_EVENT, toast } from "../lib/feedback.js";
import type { BillingSummary } from "../lib/billing-api.js";
import { getInboxActivity, type InboxActivityItem, type InboxActivityResponse } from "../lib/inbox-api.js";
import type { ResearchRunSummary } from "../types/research.js";
import type { User } from "../types/user.js";

type Navigate = (path: string, state?: any) => void;

type WorkspaceShellContextValue = {
  openNavigation: () => void;
  user: User;
};

const WorkspaceShellContext = createContext<WorkspaceShellContextValue | null>(null);

/**
 * Lets the fullscreen Company Feed open the workspace navigation drawer
 * without permanently pinning the sidebar beside the feed.
 */
export function useWorkspaceShell() {
  return useContext(WorkspaceShellContext);
}

const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 360;
const DEFAULT_SIDEBAR_WIDTH = 280;
const SIDEBAR_WIDTH_KEY = "applyemail:sidebar-width";
const SIDEBAR_PLAN_MODE_KEY = "applyemail:sidebar-plan-mode";
const ACTIVITY_SEEN_KEY_PREFIX = "applyemail:activity-seen:";

type SidebarPlanMode = "expanded" | "strip" | "hidden";

function clampSidebarWidth(value: number) {
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(value)));
}

const navItems: Array<{ label: string; path: string; icon: LucideIcon; match: (path: string) => boolean; badge?: "followUps" }> = [
  { label: "Company Feed", path: "/feed", icon: Newspaper, match: (path) => path === "/feed" },
  { label: "Research", path: "/workspace", icon: Sparkles, match: (path) => path === "/workspace" || path === "/" },
  { label: "Lead Finder", path: "/lead-finder", icon: Telescope, match: (path) => path === "/lead-finder" },
  { label: "Quick send", path: "/quick-send", icon: ClipboardPaste, match: (path) => path === "/quick-send" },
  { label: "Companies", path: "/companies", icon: Building2, match: (path) => path === "/companies" },
  { label: "Campaigns", path: "/campaigns", icon: Send, match: (path) => path.startsWith("/campaigns") },
  { label: "Follow-ups", path: "/follow-ups", icon: Inbox, match: (path) => path === "/follow-ups", badge: "followUps" },
  { label: "Sent", path: "/sent", icon: History, match: (path) => path === "/sent" },
  { label: "All details", path: "/records", icon: Table2, match: (path) => path === "/records" },
  { label: "Contacts", path: "/contacts", icon: UsersRound, match: (path) => path === "/contacts" }
];

function relativeTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  const future = diff < 0;
  const seconds = Math.abs(diff) / 1000;
  if (seconds < 60) return future ? "soon" : "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return future ? `in ${minutes}m` : `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return future ? `in ${hours}h` : `${hours}h`;
  const days = Math.round(hours / 24);
  return future ? `in ${days}d` : `${days}d`;
}

function formatRunDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  if (sameDay) return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameYear = date.getFullYear() === today.getFullYear();
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

function runLabel(run: ResearchRunSummary) {
  const prompt = run.prompt.trim().replace(/\s+/g, " ");
  return prompt || "Untitled search";
}

function runStatus(run: ResearchRunSummary) {
  if (run.status === "FAILED") return { label: "Failed", tone: "failed" as const };
  if (run.status === "PENDING") return { label: "In progress", tone: "pending" as const };
  const count = Number(run.companyCount || 0);
  return { label: count === 1 ? "1 match" : `${count} matches`, tone: "done" as const };
}

function BrandLockup({ onClick, small = false }: { onClick: () => void; small?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="brand-lockup inline-flex min-w-0 items-center gap-2.5 overflow-visible text-left outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-[#f55b43]"
    >
      <LogoMark size={small ? 32 : 34} tone="light" className="shrink-0" />
      <span className="min-w-0 whitespace-nowrap">
        <Wordmark className={`block text-white ${small ? "text-[20px]" : "text-[22px]"}`} />
        <span className="sr-only">Home</span>
      </span>
    </button>
  );
}

function SidebarPlanCard({
  billing,
  mode,
  onOpen,
  onCollapse,
  onHide
}: {
  billing: BillingSummary;
  mode: Exclude<SidebarPlanMode, "hidden">;
  onOpen: () => void;
  onCollapse: () => void;
  onHide: () => void;
}) {
  const limit = billing.limits.monthlySearches;
  const used = billing.usage.monthlySearches;
  const percent = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = percent >= 100 ? "is-danger" : percent >= 75 ? "is-warning" : "";
  const resets = new Date(billing.usage.resetsAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric"
  });
  const remaining =
    billing.usage.remainingSearches === null ? "Unlimited" : `${billing.usage.remainingSearches} left`;

  // Slim one-line strip: premium/admin always, free plan once collapsed.
  // Keeps the reminder visible without stealing height from Recent chats.
  if (mode === "strip") {
    return (
      <div className="sidebar-plan-strip">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-medium text-white/70 transition hover:text-white"
        >
          <span className="truncate">
            {billing.isAdmin ? "Admin · unlimited searches" : `${billing.planName} · ${remaining}`}
          </span>
          {!billing.premium && !billing.isAdmin && (
            <span className="shrink-0 font-semibold text-[#26a665]">Upgrade</span>
          )}
        </button>
        <button
          type="button"
          onClick={onHide}
          aria-label="Hide plan reminder"
          className="grid size-6 shrink-0 place-items-center rounded-md text-white/45 transition hover:bg-white/10 hover:text-white/80"
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className="sidebar-plan-card">
      <div className="flex items-center justify-between gap-2">
        <p className="font-mono text-[9px] font-semibold tracking-[.16em] text-white/55">YOUR PLAN</p>
        <div className="flex items-center gap-1">
          <span className="rounded-full bg-white/10 px-2 py-0.5 text-[9.5px] font-semibold text-white/75">
            {billing.planName}
          </span>
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Collapse plan reminder"
            className="grid size-6 place-items-center rounded-md text-white/45 transition hover:bg-white/10 hover:text-white/80"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="mt-1.5 truncate text-[11px] font-semibold text-white/85">
        {used} <span className="font-normal text-white/55">of {limit ?? "∞"} searches · {remaining} · resets {resets}</span>
      </p>
      <div className={`sidebar-plan-meter mt-1.5 ${tone}`} aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </div>

      <button
        type="button"
        onClick={onOpen}
        className={
          billing.premium && !billing.isAdmin
            ? "mt-2 inline-flex min-h-7 w-full items-center justify-center rounded-lg border border-white/15 bg-white/[0.04] px-3 text-[11px] font-semibold text-white/80 transition hover:bg-white/10"
            : "mt-2 inline-flex min-h-7 w-full items-center justify-center rounded-lg bg-[#26a665] px-3 text-[11px] font-semibold text-[#16140f] shadow-[0_8px_20px_-14px_rgba(36,168,88,.9)] transition hover:bg-[#7bdead]"
        }
      >
        {billing.premium ? "Manage plan" : "Upgrade plan"}
      </button>
    </div>
  );
}

function SidebarContent({
  user,
  pathname,
  runs,
  billing,
  activity,
  unreadCount,
  onMarkSeen,
  go,
  onOpenTour,
  onRequestSignOut,
  showBrand = true,
  onNavigate
}: {
  user: User;
  pathname: string;
  runs: ResearchRunSummary[];
  billing: BillingSummary | null;
  activity: InboxActivityResponse | null;
  unreadCount: number;
  onMarkSeen: () => void;
  go: (path: string) => void;
  onOpenTour: () => void;
  onRequestSignOut: () => void;
  showBrand?: boolean;
  onNavigate?: () => void;
}) {
  const [profileOpen, setProfileOpen] = useState(false);
  const [planMode, setPlanMode] = useState<SidebarPlanMode>(() => {
    const saved = window.localStorage.getItem(SIDEBAR_PLAN_MODE_KEY);
    if (saved === "expanded" || saved === "strip" || saved === "hidden") return saved;
    return billing?.premium || billing?.isAdmin ? "strip" : "expanded";
  });
  const profileRef = useRef<HTMLDivElement | null>(null);
  const profileButtonRef = useRef<HTMLButtonElement | null>(null);

  function changePlanMode(next: SidebarPlanMode) {
    setPlanMode(next);
    window.localStorage.setItem(SIDEBAR_PLAN_MODE_KEY, next);
  }

  // Premium/admin never need the tall meter card — a slim strip is enough.
  const effectivePlanMode: SidebarPlanMode =
    billing && (billing.premium || billing.isAdmin) && planMode !== "hidden" ? "strip" : planMode;

  useEffect(() => {
    if (!profileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProfileOpen(false);
        profileButtonRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!profileRef.current?.contains(event.target as Node)) setProfileOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [profileOpen]);

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown"
      ? items[(index + 1) % items.length] ?? items[0]
      : items[(index - 1 + items.length) % items.length] ?? items[items.length - 1];
    next.focus();
  }

  function navigateTo(path: string) {
    setProfileOpen(false);
    onNavigate?.();
    go(path);
  }

  return (
    <>
      <div className="sidebar-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
        {showBrand && (
          <div className="mx-4 mt-4">
            <BrandLockup onClick={() => navigateTo("/feed")} />
          </div>
        )}

        <nav className="mt-4 px-3" aria-label="Workspace navigation">
          <p className="px-3.5 pb-2 font-mono text-[10.5px] font-semibold tracking-[.16em] text-white/60">WORKSPACE</p>
          <ul className="grid gap-1">
            {navItems.map((item) => {
              const active = item.match(pathname);
              const Icon = item.icon;
              return (
                <li key={item.path}>
                  <button
                    type="button"
                    onClick={() => navigateTo(item.path)}
                    aria-current={active ? "page" : undefined}
                    className={`sidebar-nav-item ${active ? "is-active" : ""}`}
                  >
                    <span className="sidebar-nav-icon" aria-hidden="true">
                      <Icon size={17} strokeWidth={1.9} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.badge === "followUps" && unreadCount > 0 && (
                      <span className="sidebar-nav-badge" aria-label={`${unreadCount} new ${unreadCount === 1 ? "activity" : "activities"}`}>
                        {unreadCount > 9 ? "9+" : unreadCount}
                      </span>
                    )}
                    {active && <span className="size-1.5 shrink-0 rounded-full bg-[#f55b43]" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => {
              setProfileOpen(false);
              onNavigate?.();
              window.dispatchEvent(new Event("applyemail:open-chat"));
            }}
            className="sidebar-nav-item mt-1.5"
          >
            <span className="sidebar-nav-icon" aria-hidden="true">
              <Sparkles size={17} strokeWidth={1.9} />
            </span>
            <span className="min-w-0 flex-1 truncate">Ask Ava</span>
            <span className="rounded-full bg-[#f55b43]/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[.1em] text-[#f99685]">
              AI
            </span>
          </button>
        </nav>

        {(unreadCount > 0 || (activity && activity.recent.length > 0)) && (
          <div className="sidebar-activity-mt mx-4 mt-3">
            <div className="flex items-center justify-between gap-2 px-1 pb-2">
              <p className="font-mono text-[10px] font-semibold tracking-[.16em] text-white/60">ACTIVITY</p>
              <button
                type="button"
                onClick={onMarkSeen}
                className="text-[10.5px] font-semibold text-[#b1eecd] transition hover:text-white"
              >
                Mark seen
              </button>
            </div>
            <button
              type="button"
              onClick={() => { setProfileOpen(false); onNavigate?.(); go("/follow-ups"); onMarkSeen(); }}
              className="sidebar-activity-summary w-full"
            >
              <span className="sidebar-activity-summary-icon" aria-hidden="true"><Bell size={15} /></span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[12.5px] font-semibold text-white/90">
                  {unreadCount > 0 ? `${unreadCount} new ${unreadCount === 1 ? "activity" : "activities"}` : "Latest activity"}
                </span>
                <span className="block truncate text-[11px] text-white/50">
                  {activity?.recent[0]?.title || "Replies, follow-ups and reminders"}
                </span>
              </span>
              {unreadCount > 0 && <span className="sidebar-activity-dot" aria-hidden="true" />}
            </button>
            {activity && activity.recent.length > 0 && (
              <ul className="sidebar-activity-list mt-1.5 grid gap-0.5">
                {activity.recent.slice(0, 3).map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => { onNavigate?.(); go(item.href); onMarkSeen(); }}
                      className="sidebar-activity-row"
                    >
                      <span className={`sidebar-activity-kind is-${item.type}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      <span className="sidebar-activity-time">{relativeTime(item.at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="mt-3 flex flex-col border-t border-white/[0.08] px-3 pb-3 pr-2">
          <div className="sticky top-0 z-10 -mx-1 flex items-center justify-between bg-[#0e412f] px-3 pb-2.5 pt-4">
            <div className="flex items-center gap-2">
              <p className="font-mono text-[10px] font-semibold tracking-[.16em] text-white/45">RECENT SEARCHES</p>
              {runs.length > 0 && (
                <span className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white/60">
                  {runs.length}
                </span>
              )}
            </div>
          </div>
          {runs.length === 0 ? (
            <div className="mx-1 mt-1 rounded-xl border border-dashed border-white/[0.1] bg-white/[0.03] px-3 py-4 text-center">
              <p className="text-[12px] font-medium text-white/72">No searches yet</p>
              <p className="mt-1 text-[11px] leading-5 text-white/45">Your company searches will show up here so you can reopen them later.</p>
            </div>
          ) : (
            <ul className="sidebar-runs grid grid-cols-1 gap-1 pb-1">
              {runs.map((run) => {
                const status = runStatus(run);
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      onClick={() => navigateTo(`/workspace?run=${encodeURIComponent(run.id)}`)}
                      className="sidebar-run group w-full rounded-xl px-3 py-2.5 text-left"
                      title={run.prompt.trim()}
                    >
                      <span className="sidebar-run-title">{runLabel(run)}</span>
                      <span className="sidebar-run-meta">
                        <span className={`sidebar-run-status is-${status.tone}`}>
                          <span className="sidebar-run-dot" aria-hidden="true" />
                          {status.label}
                        </span>
                        <span className="sidebar-run-time">{formatRunDate(run.createdAt)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {billing && effectivePlanMode !== "hidden" && (
        <SidebarPlanCard
          billing={billing}
          mode={effectivePlanMode}
          onOpen={() => navigateTo("/billing")}
          onCollapse={() => changePlanMode("strip")}
          onHide={() => changePlanMode("hidden")}
        />
      )}

      <div className="sidebar-profile-footer p-3" ref={profileRef}>
        <button
          ref={profileButtonRef}
          type="button"
          onClick={() => setProfileOpen((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={profileOpen}
          aria-label={`Account menu for ${user.name}`}
          title={`${user.name} · ${user.email}`}
          className="sidebar-profile-trigger group"
        >
          <UserAvatar user={user} size={40} className="shrink-0 ring-1 ring-white/15" />
          <span className="min-w-0 flex-1">
            <span className="sidebar-profile-name">{user.name}</span>
            <span className="sidebar-profile-email">{user.email}</span>
          </span>
          <span className={`sidebar-profile-caret ${profileOpen ? "is-open" : ""}`} aria-hidden="true">
            <ChevronDown size={16} />
          </span>
        </button>

        {profileOpen && (
          <div
            role="menu"
            aria-label="Account menu"
            onKeyDown={onMenuKeyDown}
            className="sidebar-account-menu"
          >
            <div className="sidebar-account-identity">
              <UserAvatar user={user} size={38} className="shrink-0 ring-1 ring-white/15" />
              <span className="min-w-0 flex-1">
                <span className="sidebar-profile-name">{user.name}</span>
                <span className="sidebar-profile-email">{user.email}</span>
              </span>
            </div>
            <div className="mx-2 my-1 h-px bg-white/10" aria-hidden="true" />
            <button type="button" role="menuitem" onClick={() => navigateTo("/settings")} className="sidebar-menu-item">
              <Settings size={15} aria-hidden="true" /> Settings
            </button>
            <button type="button" role="menuitem" onClick={() => navigateTo("/billing")} className="sidebar-menu-item">
              <CreditCard size={15} aria-hidden="true" /> Billing
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => { setProfileOpen(false); onNavigate?.(); onOpenTour(); }}
              className="sidebar-menu-item"
            >
              <PlayCircle size={15} aria-hidden="true" /> Product tour
            </button>
            <div className="mx-2 my-1 h-px bg-white/10" aria-hidden="true" />
            <button type="button" role="menuitem" onClick={onRequestSignOut} className="sidebar-menu-item !text-[#f55b43]">
              <LogOut size={15} aria-hidden="true" /> Sign out
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function WorkspaceShell({
  user,
  billing,
  pathname,
  navigate,
  children
}: {
  user: User;
  billing: BillingSummary | null;
  pathname: string;
  search: string;
  navigate: Navigate;
  children: ReactNode;
}) {
  const [runs, setRuns] = useState<ResearchRunSummary[]>([]);
  const [activity, setActivity] = useState<InboxActivityResponse | null>(null);
  const [activitySeenAt, setActivitySeenAt] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem(`${ACTIVITY_SEEN_KEY_PREFIX}${user.id}`));
    return Number.isFinite(saved) && saved > 0 ? saved : 0;
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampSidebarWidth(saved) : DEFAULT_SIDEBAR_WIDTH;
  });
  const hamburgerRef = useRef<HTMLButtonElement | null>(null);
  const mobileAccountRef = useRef<HTMLDivElement | null>(null);
  const mobileAccountButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const drawerTouchX = useRef<number | null>(null);

  useEffect(() => {
    document.body.classList.add("has-workspace-shell");
    document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    return () => document.body.classList.remove("has-workspace-shell");
  }, [sidebarWidth]);

  useEffect(() => {
    let cancelled = false;
    async function loadRuns() {
      try {
        const result = await request<{ runs: ResearchRunSummary[] }>("/research/runs");
        if (!cancelled) setRuns(result.runs.slice(0, 8));
      } catch {
        // Recent chats are a convenience; a failed lookup must not block work.
      }
    }
    void loadRuns();
    window.addEventListener(RUNS_CHANGED_EVENT, loadRuns);
    return () => {
      cancelled = true;
      window.removeEventListener(RUNS_CHANGED_EVENT, loadRuns);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadActivity() {
      try {
        const result = await getInboxActivity();
        if (!cancelled) setActivity(result);
      } catch {
        // Activity is a convenience; a failed lookup must not block work.
      }
    }
    void loadActivity();
    const interval = window.setInterval(() => void loadActivity(), 60_000);
    const refresh = () => void loadActivity();
    window.addEventListener(ACTIVITY_CHANGED_EVENT, refresh);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener(ACTIVITY_CHANGED_EVENT, refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (!mobileAccountOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileAccountOpen(false);
        mobileAccountButtonRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!mobileAccountRef.current?.contains(event.target as Node)) setMobileAccountOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [mobileAccountOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => closeRef.current?.focus(), 30);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const focusable = Array.from(drawerRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'
      ));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
    };
  }, [mobileOpen]);

  function startResize(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      setSidebarWidth(clampSidebarWidth(startWidth + moveEvent.clientX - startX));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function onResizeKey(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const step = 16;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSidebarWidth((current) => clampSidebarWidth(current - step));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setSidebarWidth((current) => clampSidebarWidth(current + step));
    } else if (event.key === "Home") {
      event.preventDefault();
      setSidebarWidth(MIN_SIDEBAR_WIDTH);
    } else if (event.key === "End") {
      event.preventDefault();
      setSidebarWidth(MAX_SIDEBAR_WIDTH);
    }
  }

  function go(path: string) {
    navigate(path);
  }

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await request("/auth/logout", { method: "POST" });
    } catch {
      // Session may already be gone — leaving is still the right outcome.
    }
    window.location.href = "/";
  }

  const unreadActivities = (activity?.recent ?? []).filter((item) => {
    if (!["reply_received", "needs_follow_up", "follow_up_scheduled"].includes(item.type)) return false;
    const at = new Date(item.at).getTime();
    if (!Number.isFinite(at)) return false;
    if (!activitySeenAt) return Date.now() - at <= 7 * 24 * 60 * 60 * 1000;
    return at > activitySeenAt;
  });
  const unreadCount = Math.min(9, unreadActivities.length);
  const previousUnreadRef = useRef<number | null>(null);
  useEffect(() => {
    const previous = previousUnreadRef.current;
    previousUnreadRef.current = unreadCount;
    if (previous === null || unreadCount <= previous) return;
    toast.info(`${unreadCount} new ${unreadCount === 1 ? "activity" : "activities"}`, {
      description: activity?.recent[0]?.title || "See your latest follow-up activity.",
      duration: 5000
    });
  }, [unreadCount, activity?.recent]);

  function markActivitySeen() {
    const seenAt = Date.now();
    setActivitySeenAt(seenAt);
    window.localStorage.setItem(`${ACTIVITY_SEEN_KEY_PREFIX}${user.id}`, String(seenAt));
  }

  useEffect(() => {
    if (pathname !== "/follow-ups" || !activity) return;
    markActivitySeen();
  }, [pathname, activity?.generatedAt]);

  const feedFullscreen = pathname === "/feed";
  const shared = {
    user,
    pathname,
    runs,
    billing,
    activity,
    unreadCount,
    onMarkSeen: markActivitySeen,
    go,
    onOpenTour: () => setTourOpen(true),
    onRequestSignOut: () => setSignOutOpen(true)
  };

  return (
    <WorkspaceShellContext.Provider value={{ openNavigation: () => setMobileOpen(true), user }}>
    <div
      className={`workspace-shell-root${feedFullscreen ? " is-feed-fullscreen" : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <a href="#main-content" className="skip-link workspace-skip">Skip to content</a>

      {!feedFullscreen && (
      <aside className="app-sidebar sidebar-glass-surface hidden lg:flex" aria-label="Workspace sidebar">
        <SidebarContent {...shared} />
        <button
          type="button"
          className="sidebar-resizer hidden lg:grid"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          aria-valuenow={sidebarWidth}
          onPointerDown={startResize}
          onKeyDown={onResizeKey}
        >
          <span className="sidebar-resizer-grip" aria-hidden="true" />
        </button>
      </aside>
      )}

      {!feedFullscreen && (
      <header className="workspace-mobile-header fixed inset-x-0 top-0 z-40 flex h-16 items-center gap-2 border-b border-[#e6dfd2]/80 bg-[#f7f5f0]/94 px-3 backdrop-blur-xl lg:hidden">
        <button
          ref={hamburgerRef}
          type="button"
          aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={mobileOpen}
          onClick={() => setMobileOpen((open) => !open)}
          className={`site-burger !ml-0 !h-11 !w-11 !rounded-xl ${mobileOpen ? "is-open" : ""}`}
        >
          <span className="site-burger-box" aria-hidden="true">
            <span className="site-burger-line" />
            <span className="site-burger-line" />
            <span className="site-burger-line" />
          </span>
        </button>
        <button type="button" onClick={() => go("/feed")} className="mobile-brand-link inline-flex min-h-11 min-w-0 items-center gap-2 text-neutral-900">
          <LogoMark size={30} className="shrink-0" />
          <Wordmark className="mobile-brand-wordmark whitespace-nowrap text-[19px]" />
          <span className="sr-only">Home</span>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => { go("/follow-ups"); markActivitySeen(); }}
            aria-label={unreadCount > 0 ? `${unreadCount} new activities` : "Activity"}
            className="workspace-activity-bell"
          >
            <Bell size={17} aria-hidden="true" />
            {unreadCount > 0 && <span className="workspace-activity-bell-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("applyemail:open-chat"))}
            aria-label="Open ApplyEmail assistant"
            className="grid size-11 shrink-0 place-items-center rounded-full border border-[#e6dfd2] bg-white text-[#1e855b] transition hover:border-[#26a665] hover:bg-[#dff5e9]"
          >
            <Sparkles size={16} aria-hidden="true" />
          </button>
          <div className="relative" ref={mobileAccountRef}>
            <button
              ref={mobileAccountButtonRef}
              type="button"
              onClick={() => setMobileAccountOpen((open) => !open)}
              aria-label="Open account menu"
              aria-haspopup="menu"
              aria-expanded={mobileAccountOpen}
              className="grid size-11 shrink-0 place-items-center rounded-full transition hover:ring-2 hover:ring-[#26a665]/50"
            >
              <UserAvatar user={user} size={38} />
            </button>
            {mobileAccountOpen && (
              <div role="menu" aria-label="Account menu" className="mobile-account-menu">
                <div className="sidebar-account-identity">
                  <UserAvatar user={user} size={38} className="shrink-0 ring-1 ring-white/15" />
                  <span className="min-w-0 flex-1">
                    <span className="sidebar-profile-name">{user.name}</span>
                    <span className="sidebar-profile-email">{user.email}</span>
                  </span>
                </div>
                <div className="mx-2 my-1 h-px bg-white/10" aria-hidden="true" />
                {billing && !billing.premium && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMobileAccountOpen(false); go("/billing"); }}
                    className="sidebar-menu-item !text-[#fcd571]"
                  >
                    <Sparkles size={15} aria-hidden="true" /> Upgrade plan
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMobileAccountOpen(false); go("/settings"); }}
                  className="sidebar-menu-item"
                >
                  <Settings size={15} aria-hidden="true" /> Settings
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMobileAccountOpen(false); go("/billing"); }}
                  className="sidebar-menu-item"
                >
                  <CreditCard size={15} aria-hidden="true" /> Billing
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMobileAccountOpen(false); setTourOpen(true); }}
                  className="sidebar-menu-item"
                >
                  <PlayCircle size={15} aria-hidden="true" /> Product tour
                </button>
                <div className="mx-2 my-1 h-px bg-white/10" aria-hidden="true" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMobileAccountOpen(false); setSignOutOpen(true); }}
                  className="sidebar-menu-item !text-[#f55b43]"
                >
                  <LogOut size={15} aria-hidden="true" /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      )}

      <div className={feedFullscreen
        ? "workspace-content min-h-screen is-feed-fullscreen"
        : "workspace-content min-h-screen pt-16 lg:pt-0"}>{children}</div>

      <MobileBottomNav
        pathname={pathname}
        navigate={go}
        onOpenMenu={() => setMobileOpen(true)}
      />

      {mobileOpen && createPortal(
        <div className={`sidebar-backdrop fixed inset-0 z-[90]${feedFullscreen ? "" : " lg:hidden"}`}>
          <div
            className={feedFullscreen
              ? "sidebar-backdrop-bg absolute inset-0 bg-[#0e412f]/65"
              : "sidebar-backdrop-bg absolute inset-0 bg-[#0e412f]/72 backdrop-blur-sm"}
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <div
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            onTouchStart={(event) => {
              drawerTouchX.current = event.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(event) => {
              const startX = drawerTouchX.current;
              drawerTouchX.current = null;
              const endX = event.changedTouches[0]?.clientX;
              if (startX !== null && endX !== undefined && startX - endX > 64) setMobileOpen(false);
            }}
            className="sidebar-drawer sidebar-glass-surface absolute left-0 flex w-[min(320px,86vw)] flex-col text-white"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3.5">
              <BrandLockup small onClick={() => { setMobileOpen(false); go("/feed"); }} />
              <button
                ref={closeRef}
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
                className="grid size-11 shrink-0 place-items-center rounded-xl border border-white/15 bg-white/5 text-white/70"
              >
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <SidebarContent {...shared} showBrand={false} onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>,
        document.body
      )}

      <FlowShowcase
        open={tourOpen}
        onClose={() => setTourOpen(false)}
        eyebrow="PRODUCT TOUR"
        title="A guided look at ApplyEmail"
        subtitle="Five connected steps — no spreadsheets, no copy-paste, no forgotten follow-ups."
        onContinue={() => { setTourOpen(false); go("/workspace"); }}
        continueLabel="Start a search"
      />

      <ConfirmDialog
        open={signOutOpen}
        title="Sign out of ApplyEmail?"
        description="You can sign back in with the same email whenever you like."
        confirmLabel={signingOut ? "Signing out…" : "Sign out"}
        busy={signingOut}
        tone="danger"
        onConfirm={() => void signOut()}
        onCancel={() => setSignOutOpen(false)}
      />
    </div>
    </WorkspaceShellContext.Provider>
  );
}
