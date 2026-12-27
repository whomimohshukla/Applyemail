import { useEffect, useRef, useState } from "react";
import { Glyph } from "../components/Glyph.js";
import { StreamingStatus } from "../components/StreamingText.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { UserAvatar } from "../components/UserAvatar.js";
import {
  ArrowLeft,
  ArrowUpRight,
  Camera,
  Check,
  ChevronDown,
  CreditCard,
  Fingerprint,
  FlaskConical,
  Globe2,
  KeyRound,
  LogOut,
  Mail,
  Trash2,
  Upload,
  UserRound,
  X
} from "lucide-react";
import { GmailConnectButton } from "../components/GmailConnectButton.js";
import { ContactOutLab } from "../components/ContactOutLab.js";
import { getEmailAccount, getApiKey, getGmailAuthUrl, disconnectEmail, setApiKey } from "../lib/integrations-api.js";
import { GoogleIcon, LinkedInIcon } from "../components/Icons.js";
import { linkAuthUrl, request } from "../lib/api.js";
import { getFeedPreferences, updateFeedPreferences } from "../lib/feed-api.js";
import { toast } from "../lib/feedback.js";
import {
  clearStoredAvatar,
  getStoredAvatar,
  onAvatarChange,
  setStoredAvatar
} from "../lib/avatar.js";
import type { User } from "../types/user.js";

function providerName(provider: string) {
  if (provider === "google") return "Google";
  if (provider === "linkedin") return "LinkedIn";
  return "Email";
}

function WrapEmail({ email }: { email: string }) {
  const [local, domain] = email.split("@");
  return (
    <>
      <span className="break-all">{local}</span>
      {domain ? (
        <>
          <wbr />
          <span className="inline-block whitespace-nowrap">@{domain}</span>
        </>
      ) : null}
    </>
  );
}

function ProviderIcon({ provider }: { provider: string }) {
  if (provider === "google") return <GoogleIcon />;
  if (provider === "linkedin") return <LinkedInIcon />;
  return <Glyph icon={Mail} size={16} />;
}

const accountErrorMessages: Record<string, string> = {
  linkedin_already_linked: "That LinkedIn account is already connected to a different ApplyEmail account.",
  google_already_linked: "That Google account is already connected to a different ApplyEmail account.",
  linkedin_signin_failed: "LinkedIn rejected the app credentials. Update LINKEDIN_CLIENT_SECRET in server/.env with the secret from your LinkedIn developer app, then try again.",
  google_signin_failed: "Google could not be connected. Please try again.",
  linkedin_not_configured: "LinkedIn is not configured on this server yet.",
  google_not_configured: "Google is not configured on this server yet.",
  signin_expired: "That connection attempt expired. Please start again."
};

const baseSectionIds = ["profile", "sign-in", "billing", "gmail", "contactout", "feed", "danger"];
const adminSectionIds = ["profile", "sign-in", "billing", "gmail", "contactout", "lab", "feed", "danger"];

/** Square-crop and resize an uploaded photo so it fits comfortably in local storage. */
function resizeAvatarFile(file: File, size = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read-failed"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("decode-failed"));
      image.onload = () => {
        const sourceWidth = image.naturalWidth || image.width;
        const sourceHeight = image.naturalHeight || image.height;
        if (!sourceWidth || !sourceHeight) {
          reject(new Error("empty-image"));
          return;
        }
        const side = Math.min(sourceWidth, sourceHeight);
        const offsetX = (sourceWidth - side) / 2;
        const offsetY = (sourceHeight - side) / 2;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("canvas-unavailable"));
          return;
        }
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, offsetX, offsetY, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function SettingsPage({
  user,
  name,
  busy,
  message,
  error,
  onNameChange,
  onSave,
  onSignOut,
  onDelete,
  navigate,
  isAdmin = false
}: {
  user: User;
  name: string;
  busy: boolean;
  message: string;
  error: string;
  onNameChange: (name: string) => void;
  onSave: (event: React.FormEvent<HTMLFormElement>) => void;
  onSignOut: () => void;
  onDelete: () => void;
  navigate: (path: string) => void;
  isAdmin?: boolean;
}) {
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailEmail, setGmailEmail] = useState("");
  const [loadingGmail, setLoadingGmail] = useState(true);
  const [gmailNotice, setGmailNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [gmailOauth, setGmailOauth] = useState<{ clientId: string | null; redirectUri: string } | null>(null);
  const [feedOptOut, setFeedOptOut] = useState<boolean | null>(null);
  const [savingFeedPref, setSavingFeedPref] = useState(false);
  const [oauthOpen, setOAuthOpen] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 640px)").matches);

  const [contactOutKey, setContactOutKey] = useState("");
  const [savingContactOut, setSavingContactOut] = useState(false);
  const [contactOutMessage, setContactOutMessage] = useState("");
  const [contactOutTone, setContactOutTone] = useState<"success" | "warning" | "error">("success");

  const [providersAvailable, setProvidersAvailable] = useState<{ google: boolean; linkedin: boolean } | null>(null);
  const [accountNotice, setAccountNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const [activeSection, setActiveSection] = useState("profile");
  const [hasCustomAvatar, setHasCustomAvatar] = useState(() => Boolean(getStoredAvatar(user.id)));
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    loadIntegrations();
    void request<{ providers: { google: boolean; linkedin: boolean } }>("/auth/providers")
      .then((result) => setProvidersAvailable(result.providers))
      .catch(() => setProvidersAvailable(null));
  }, []);

  useEffect(() => {
    let cancelled = false;
    getFeedPreferences()
      .then((result) => { if (!cancelled) setFeedOptOut(result.publicFeedOptOut); })
      .catch(() => { if (!cancelled) setFeedOptOut(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setHasCustomAvatar(Boolean(getStoredAvatar(user.id)));
    return onAvatarChange(() => setHasCustomAvatar(Boolean(getStoredAvatar(user.id))));
  }, [user.id]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linked = params.get("linked");
    const err = params.get("error");
    if (linked) {
      setAccountNotice({ tone: "success", text: `${providerName(linked)} is now connected to your account.` });
    } else if (err) {
      setAccountNotice({ tone: "error", text: accountErrorMessages[err] ?? "That sign-in method could not be connected. Please try again." });
    }
    if (linked || err) {
      window.history.replaceState({}, "", "/settings");
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const success = params.get("success");
    const err = params.get("error");
    const reason = params.get("reason");
    if (success === "gmail_connected") {
      setGmailNotice({ tone: "success", text: "Gmail connected. You can now send outreach from your own account." });
    } else if (err) {
      const messages: Record<string, string> = {
        gmail_auth_failed: "Google sign-in was cancelled or failed. Try connecting again.",
        invalid_code: "Google did not return an authorization code. Try connecting again.",
        session_expired: "Your connection session expired. Start the Gmail connection again.",
        gmail_state_mismatch: "The Gmail connection request expired. Start the connection again.",
        gmail_connection_failed: "We could not finish connecting Gmail. Check the server log and try again."
      };
      let text = messages[err] ?? "Gmail could not be connected. Please try again.";
      if (err === "gmail_auth_failed" && reason === "access_denied") {
        text = "Google blocked the sign-in (access_denied). The Google account you chose is not an approved test user for this OAuth client. Add it in Google Cloud → Google Auth Platform → Audience → Test users, in the same project as the client below, or choose an account that is already a tester.";
      }
      setGmailNotice({ tone: "error", text });
    }
    if (success || err) {
      window.history.replaceState({}, "", "/settings");
    }
  }, []);

  useEffect(() => {
    const ids = isAdmin ? adminSectionIds : baseSectionIds;
    let frame = 0;
    const update = () => {
      frame = 0;
      const marker = Math.min(window.innerHeight * 0.34, 240);
      let current = ids[0];
      for (const id of ids) {
        const element = document.getElementById(`settings-${id}`);
        if (element && element.getBoundingClientRect().top <= marker) current = id;
      }
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 6;
      if (atBottom && window.scrollY > 0) current = ids[ids.length - 1];
      setActiveSection(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [isAdmin]);

  useEffect(() => {
    const hash = window.location.hash;
    if (!hash.startsWith("#settings-")) return;
    const timer = window.setTimeout(() => {
      document.querySelector(hash)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    return () => window.clearTimeout(timer);
  }, []);

  function scrollToSection(id: string) {
    setActiveSection(id);
    const element = document.getElementById(`settings-${id}`);
    if (!element) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }

  async function handleAvatarFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Choose an image file (PNG, JPG, or WebP).");
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      toast.error("That image is larger than 12 MB. Choose a smaller photo.");
      return;
    }
    setAvatarBusy(true);
    try {
      const dataUrl = await resizeAvatarFile(file);
      setStoredAvatar(user.id, dataUrl);
      setHasCustomAvatar(true);
      toast.success("Profile photo updated.");
    } catch {
      toast.error("Could not read that image. Try another photo.");
    } finally {
      setAvatarBusy(false);
    }
  }

  function handleRemoveAvatar() {
    clearStoredAvatar(user.id);
    setHasCustomAvatar(false);
    toast.success("Profile photo removed. Your email avatar is back.");
  }

  async function loadIntegrations() {
    try {
      const [emailResult, apiKeyResult] = await Promise.all([
        getEmailAccount(),
        getApiKey()
      ]);

      setGmailConnected(emailResult.connected);
      setGmailEmail(emailResult.account?.email || "");
      setGmailOauth(emailResult.oauth ?? null);
      setContactOutKey(apiKeyResult.apiKey || "");
    } catch (error) {
      console.error("Failed to load integrations:", error);
    } finally {
      setLoadingGmail(false);
    }
  }

  async function handleFeedContributionChange(contribute: boolean) {
    if (savingFeedPref) return;
    setSavingFeedPref(true);
    try {
      const result = await updateFeedPreferences(!contribute);
      setFeedOptOut(result.publicFeedOptOut);
      toast.success(
        result.publicFeedOptOut
          ? "Company Feed contribution turned off."
          : "Company Feed contribution turned on.",
        result.publicFeedOptOut
          ? { description: "Your existing anonymous verifications were removed from public counts." }
          : undefined
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update Company Feed privacy.");
    } finally {
      setSavingFeedPref(false);
    }
  }

  async function handleReconnectGmail() {
    try {
      setGmailNotice(null);
      const { authUrl } = await getGmailAuthUrl();
      window.location.href = authUrl;
    } catch (error) {
      setGmailNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not start the Gmail connection."
      });
    }
  }

  async function handleDisconnectGmail() {
    setDisconnectOpen(false);
    setDisconnecting(true);
    try {
      await disconnectEmail();
      setGmailConnected(false);
      setGmailEmail("");
      setGmailNotice({ tone: "success", text: "Gmail disconnected. You can reconnect at any time." });
      toast.success("Gmail disconnected.");
    } catch (error) {
      setGmailNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not disconnect Gmail."
      });
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleSaveContactOutKey() {
    if (!contactOutKey.trim()) {
      setContactOutMessage("Please enter an API key");
      return;
    }

    setSavingContactOut(true);
    setContactOutMessage("");

    try {
      const saved = await setApiKey({ apiKey: contactOutKey });
      if (saved.sandbox) {
        setContactOutTone("warning");
        setContactOutMessage(saved.message || "ContactOut reports this is a sandbox/demo key that only returns sample data.");
      } else {
        setContactOutTone("success");
        setContactOutMessage("ContactOut API key saved successfully!");
        toast.success("ContactOut API key saved.");
        setTimeout(() => setContactOutMessage(""), 3000);
      }
    } catch (error: any) {
      setContactOutTone("error");
      setContactOutMessage(error.message || "Failed to save API key");
      toast.error(error.message || "Failed to save API key");
    } finally {
      setSavingContactOut(false);
    }
  }

  const sections = [
    {
      id: "profile",
      icon: <Glyph icon={UserRound} size={19} />,
      title: "Personal details",
      description: "Your name, photo, and sign-in email shown across the ApplyEmail workspace.",
      render: (
        <>
          <div className="settings-profile-strip">
            <span className="settings-avatar-ring">
              <UserAvatar user={user} size={72} alt={`${user.name} profile photo`} />
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                className="settings-avatar-edit"
                aria-label="Upload profile photo"
                disabled={avatarBusy}
              >
                <Camera size={13} aria-hidden="true" />
              </button>
            </span>
            <div className="min-w-0 flex-1">
              <p className="settings-block-title">Profile photo</p>
              <p className="settings-block-note">
                Uses your email photo when one exists, or upload your own. Photos are cropped square and saved on this device.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  disabled={avatarBusy}
                  className="settings-mini-btn"
                >
                  <Glyph icon={Upload} size={14} />
                  {avatarBusy ? "Processing…" : hasCustomAvatar ? "Change photo" : "Upload photo"}
                </button>
                {hasCustomAvatar && (
                  <button
                    type="button"
                    onClick={handleRemoveAvatar}
                    disabled={avatarBusy}
                    className="settings-mini-btn is-quiet"
                  >
                    <Glyph icon={X} size={14} />
                    Remove
                  </button>
                )}
              </div>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(event) => void handleAvatarFile(event)}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
              />
            </div>
          </div>

          <div className="settings-divider" />

          <form onSubmit={onSave}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-2 block text-xs font-semibold text-[#5f574a]" htmlFor="name">Display name</label>
                <input
                  id="name"
                  value={name}
                  onChange={(event) => onNameChange(event.target.value)}
                  maxLength={80}
                  required
                  autoComplete="name"
                  className="field-input"
                />
              </div>
              <div>
                <label className="mb-2 block text-xs font-semibold text-[#5f574a]" htmlFor="email">Sign-in email</label>
                <input
                  id="email"
                  value={user.email}
                  readOnly
                  aria-describedby="email-note"
                  className="field-input !bg-[#f6f2e9] !text-[#6b6457]"
                />
              </div>
            </div>
            <p id="email-note" className="mt-2 text-[11px] leading-5 text-[#857d6e]">
              Your sign-in email comes from your identity provider and can’t be changed here.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-[#857d6e]">
                {name.trim() && name.trim() !== user.name ? "You have unsaved name changes." : "Your name appears in the sidebar and outgoing sign-offs."}
              </span>
              <button
                type="submit"
                className="btn-primary btn-sm max-sm:w-full max-sm:justify-center"
                disabled={busy || !name.trim() || name.trim() === user.name}
              >
                <Glyph icon={Check} size={14} strokeWidth={2.5} /> Save changes
              </button>
            </div>
          </form>
        </>
      )
    },
    {
      id: "sign-in",
      icon: <Glyph icon={Fingerprint} size={19} />,
      title: "Sign-in method",
      description: "These providers can sign you into this account.",
      render: (
        <>
          {accountNotice && (
            <div
              className={`alert mb-3 ${accountNotice.tone === "success" ? "alert-success" : "alert-error"}`}
              role={accountNotice.tone === "error" ? "alert" : "status"}
            >
              <p>{accountNotice.text}</p>
              <button type="button" onClick={() => setAccountNotice(null)} className="alert-dismiss">
                Dismiss
              </button>
            </div>
          )}
          <ul className="grid gap-2">
            {user.providers.map((provider) => (
              <li key={provider} className="settings-provider-row">
                <span className="settings-provider-icon"><ProviderIcon provider={provider} /></span>
                <span className="font-medium text-[#2b2820]">{providerName(provider)}</span>
                <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-[#218a5f]">
                  <Glyph icon={Check} size={12} strokeWidth={2.8} /> Connected
                </span>
              </li>
            ))}
          </ul>
          {(["google", "linkedin"] as const).filter((provider) => !user.providers.includes(provider)).map((provider) => (
            providersAvailable?.[provider] === false ? (
              <p key={provider} className="mt-3 rounded-xl border border-dashed border-[#ddd5c6] bg-[#fffdfa] px-4 py-3 text-xs leading-5 text-[#6b6457]">
                {providerName(provider)} sign-in is not configured on this server yet.
              </p>
            ) : (
              <a
                key={provider}
                href={linkAuthUrl(provider)}
                className="settings-provider-row mt-3 !border-dashed !bg-[#fffdfa] transition hover:!border-[#7bdead] hover:!bg-[#ebf8f1]"
              >
                <span className="settings-provider-icon"><ProviderIcon provider={provider} /></span>
                Connect {providerName(provider)}
                <ArrowUpRight className="ml-auto size-3.5 text-[#8f8677]" />
              </a>
            )
          ))}
          <div className="settings-divider" />
          <div className="settings-action-row flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] leading-5 text-[#857d6e]">Sign out of ApplyEmail on this device. Campaigns and drafts stay saved.</p>
            <button
              type="button"
              onClick={onSignOut}
              disabled={busy}
              className="settings-mini-btn"
            >
              <Glyph icon={LogOut} size={14} />
              Sign out
            </button>
          </div>
        </>
      )
    },
    {
      id: "billing",
      icon: <Glyph icon={CreditCard} size={19} />,
      title: "Plan & billing",
      description: "Review your current plan, research usage, and payment history.",
      render: (
        <div className="settings-action-row flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[12.5px] font-semibold text-[#2b2820]">Manage your subscription</p>
            <p className="mt-0.5 text-[11px] leading-5 text-[#857d6e]">
              Upgrade, change, or cancel your plan and download receipts from the billing page.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate("/billing")}
            className="settings-mini-btn"
          >
            <Glyph icon={CreditCard} size={14} />
            Open billing
            <Glyph icon={ArrowUpRight} size={13} />
          </button>
        </div>
      )
    },
    {
      id: "gmail",
      icon: <Glyph icon={Mail} size={19} />,
      title: "Gmail integration",
      description: "Connect your Gmail account to send direct outreach, Quick Send notes, and campaigns.",
      render: (
        <>
          {gmailNotice && (
            <div
              className={`alert mb-3 ${gmailNotice.tone === "success" ? "alert-success" : "alert-error"}`}
              role={gmailNotice.tone === "error" ? "alert" : "status"}
            >
              <p>{gmailNotice.text}</p>
              <button type="button" onClick={() => setGmailNotice(null)} className="alert-dismiss">
                Dismiss
              </button>
            </div>
          )}

          {loadingGmail ? (
            <div className="flex items-center gap-3 py-3">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[#e7f5ec] text-[#218a5f]" aria-hidden="true">
                <span className="size-1.5 animate-pulse rounded-full bg-current" />
              </span>
              <StreamingStatus
                lines={["Checking your Gmail connection…", "Loading your connected account…", "Almost ready…"]}
                intervalMs={1400}
                className="text-sm text-[#6b6457]"
              />
            </div>
          ) : gmailConnected ? (
            <div className="space-y-3">
              <div className="settings-provider-row">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#26a16e] text-white shadow-sm">
                  <Glyph icon={Check} size={15} strokeWidth={2.8} />
                </span>
                <span className="settings-email-value min-w-0 text-[#2b2820]"><WrapEmail email={gmailEmail} /></span>
                <span className="ml-auto shrink-0 text-[11px] font-semibold text-[#218a5f]">Connected</span>
              </div>
              <p className="text-[11px] text-[#857d6e]">Your Gmail account is connected and ready to send emails.</p>
              <div className="settings-button-grid mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleReconnectGmail()}
                  className="settings-mini-btn"
                >
                  Reconnect Gmail
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectOpen(true)}
                  disabled={disconnecting}
                  className="settings-mini-btn is-danger"
                >
                  {disconnecting ? "Disconnecting…" : "Disconnect"}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-[#6b6457]">No Gmail account connected. Connect one to start sending campaigns.</p>
              <GmailConnectButton />
            </div>
          )}

          {isAdmin && gmailOauth && (
            <div className="settings-diagnostic mt-4 rounded-xl border border-[#e4ddcf] bg-[#fcf9f4] p-3.5 text-[11px] leading-relaxed text-[#6b6457]">
              <button
                type="button"
                onClick={() => setOAuthOpen((open) => !open)}
                aria-expanded={oauthOpen}
                aria-controls="gmail-oauth-diagnostic"
                className="flex min-h-11 w-full items-center justify-between gap-3 text-left sm:min-h-0"
              >
                <span className="font-semibold uppercase tracking-wide text-[#857d6e]">OAuth diagnostic</span>
                <Glyph
                  icon={ChevronDown}
                  size={15}
                  className={`shrink-0 text-[#857d6e] transition-transform ${oauthOpen ? "rotate-180" : ""}`}
                />
              </button>
              {oauthOpen && (
                <div id="gmail-oauth-diagnostic" className="mt-1">
                  <dl className="mt-2 space-y-2">
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-[.1em] text-[#857d6e]">Client ID</dt>
                      <dd className="mt-0.5 break-all font-mono text-[11px] leading-relaxed text-[#2b2820]">
                        {gmailOauth.clientId ?? "not configured"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-[.1em] text-[#857d6e]">Redirect URI</dt>
                      <dd className="mt-0.5 break-all font-mono text-[11px] leading-relaxed text-[#2b2820]">
                        {gmailOauth.redirectUri}
                      </dd>
                    </div>
                  </dl>
                  {window.location.hostname === "127.0.0.1" && (
                    <p className="mt-2 font-medium text-amber-800">
                      You are on 127.0.0.1. Open http://localhost:5173 while connecting Gmail so the OAuth session cookie is preserved.
                    </p>
                  )}
                  <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-2">
                    <a href="https://console.cloud.google.com/auth/audience" target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 font-semibold text-[#218a5f] underline underline-offset-2">
                      Audience / test users <Glyph icon={ArrowUpRight} size={10} />
                    </a>
                    <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 font-semibold text-[#218a5f] underline underline-offset-2">
                      OAuth clients <Glyph icon={ArrowUpRight} size={10} />
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )
    },
    {
      id: "contactout",
      icon: <Glyph icon={KeyRound} size={19} />,
      title: "ContactOut API key",
      description: "Optional fallback key for ContactOut lookups. Starter and Pro include verified email and phone lookups.",
      render: (
        <div className="space-y-3">
          <div>
            <label className="mb-2 block text-xs font-semibold text-[#5f574a]" htmlFor="contactout-key">API Key</label>
            <input
              id="contactout-key"
              type="password"
              value={contactOutKey}
              onChange={(event) => setContactOutKey(event.target.value)}
              placeholder="Enter your ContactOut API key"
              autoComplete="off"
              className="field-input"
            />
          </div>

          <div className="settings-contactout-actions flex flex-wrap items-end justify-between gap-3">
            <a
              href="https://contactout.com/meeting?utm_source=api-access"
              target="_blank"
              rel="noopener noreferrer"
              className="settings-mini-btn is-quiet"
            >
              Get a full-access key <Glyph icon={ArrowUpRight} size={13} />
            </a>
            <button
              type="button"
              onClick={handleSaveContactOutKey}
              disabled={savingContactOut || !contactOutKey.trim()}
              className="btn-primary btn-sm"
            >
              {savingContactOut ? "Saving…" : "Save key"}
            </button>
          </div>

          {contactOutMessage && (
            <div
              className={`alert mt-2 ${
                contactOutTone === "success"
                  ? "alert-success"
                  : contactOutTone === "warning"
                    ? "alert-warning"
                    : "alert-error"
              }`}
              role={contactOutTone === "error" ? "alert" : "status"}
            >
              <p>{contactOutMessage}</p>
            </div>
          )}

          <div className="settings-info-box">
            <p>
              <strong>Note:</strong> ApplyEmail uses its own ContactOut access on Starter and Pro, so you usually do not need to add a key here.
              If you save a personal key, ContactOut may charge per request on your account.
              Sandbox/demo keys only return sample data — use a full-access API key for real emails.
              Check your usage at{" "}
              <a href="https://contactout.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-[#2b2820]">contactout.com</a>
            </p>
          </div>
        </div>
      )
    },
    ...(isAdmin
      ? [{
          id: "lab",
          icon: <Glyph icon={FlaskConical} size={19} />,
          title: "ContactOut test lab",
          description: "Run each ContactOut endpoint against your saved key and inspect company, profile, people, and email data.",
          render: <ContactOutLab hasSavedKey={Boolean(contactOutKey.trim())} />
        }]
      : []),
    {
      id: "feed",
      icon: <Glyph icon={Globe2} size={19} />,
      title: "Company Feed privacy",
      description: "Control whether public company facts from your workspace can appear in the shared Company Feed.",
      render: (
        <div className="settings-action-row flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 max-w-xl">
            <p className="text-[12.5px] font-semibold text-[#2b2820]">
              Contribute researched companies to the public feed
            </p>
            <p className="mt-0.5 text-[11px] leading-5 text-[#857d6e]">
              When on, public company facts — name, website, description, industry, location, team size and remote-friendly status — can be shown in the shared Company Feed.
              Contacts, emails, resumes, prompts, fit scores and outreach are never shared.
              Turning this off removes your existing anonymous verifications from public counts.
            </p>
            <p className="mt-1.5 text-[11px] font-medium text-[#5f574a]" aria-live="polite">
              {feedOptOut === null
                ? "Loading your preference…"
                : feedOptOut
                  ? "Off — your workspace does not contribute to the public feed."
                  : "On — public company facts from your research can appear in the feed."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={feedOptOut === false}
            aria-label="Contribute public company facts to the Company Feed"
            disabled={feedOptOut === null || savingFeedPref}
            onClick={() => void handleFeedContributionChange(feedOptOut === true)}
            className="settings-feed-switch"
          />
        </div>
      )
    },
    {
      id: "danger",
      icon: <Glyph icon={Trash2} size={19} />,
      title: "Delete account",
      description: "Permanently remove your account, resume, contacts, campaigns, and connected sign-in records.",
      render: deleteOpen ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4">
          <p className="text-sm font-semibold text-rose-900">This cannot be undone.</p>
          <p className="mt-1 text-xs leading-5 text-rose-900/80">
            Type <span className="font-mono font-semibold">DELETE</span> to permanently remove {user.email} and all of its workspace data.
          </p>
          <label className="mt-3 grid gap-1.5 text-xs font-medium text-rose-900" htmlFor="delete-confirm">
            Confirm deletion
            <input
              id="delete-confirm"
              value={deleteConfirmText}
              onChange={(event) => setDeleteConfirmText(event.target.value)}
              autoComplete="off"
              placeholder="DELETE"
              className="field-input !border-rose-200 focus:!border-rose-400 focus:!ring-rose-200/40"
            />
          </label>
          <div className="settings-confirm-actions mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => { setDeleteOpen(false); setDeleteConfirmText(""); }}
              disabled={busy}
              className="settings-mini-btn is-quiet"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onDelete}
              disabled={busy || deleteConfirmText !== "DELETE"}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-rose-700 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? "Deleting…" : "Delete account forever"}
            </button>
          </div>
        </div>
      ) : (
        <div className="settings-action-row flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] leading-5 text-[#857d6e]">This action removes your workspace data and can’t be undone.</p>
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            disabled={busy}
            className="settings-mini-btn is-danger"
          >
            <Glyph icon={Trash2} size={14} />
            Delete account
          </button>
        </div>
      )
    }
  ];

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
      <section className="mx-auto w-full max-w-6xl px-6 py-8 max-sm:px-4 max-sm:py-5">
        <header className="settings-hero animate-in">
          <span className="settings-hero-ring is-one" aria-hidden="true" />
          <span className="settings-hero-ring is-two" aria-hidden="true" />
          <div className="settings-hero-main">
            <div className="settings-hero-avatar">
              <UserAvatar user={user} size={78} alt={`${user.name} profile photo`} />
            </div>
            <div className="min-w-0">
              <p className="eyebrow !mb-1">Account settings</p>
              <h1 className="page-title !mb-1.5 !text-[clamp(28px,4vw,40px)]">{user.name}</h1>
              <p className="break-all text-sm text-[#6b6457]">{user.email}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <span className="settings-badge">
                  <Glyph icon={Fingerprint} size={12} />
                  {user.providers.length} sign-in {user.providers.length === 1 ? "method" : "methods"}
                </span>
                <span className={`settings-badge ${gmailConnected ? "is-positive" : ""}`}>
                  <span className={`settings-badge-dot ${gmailConnected ? "is-on" : ""}`} aria-hidden="true" />
                  {loadingGmail ? "Checking Gmail…" : gmailConnected ? "Gmail connected" : "Gmail not connected"}
                </span>
                {hasCustomAvatar && <span className="settings-badge">Custom photo</span>}
              </div>
            </div>
          </div>
          <div className="settings-hero-actions">
            <button
              type="button"
              onClick={() => navigate("/workspace")}
              className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center"
            >
              <Glyph icon={ArrowLeft} size={14} /> Back to workspace
            </button>
          </div>
        </header>

        {(message || error) && (
          <div className="mt-4 grid gap-2">
            {message && (
              <div className="alert alert-info animate-in" role="status">
                {message}
              </div>
            )}
            {error && (
              <div className="alert alert-error animate-in" role="alert">
                {error}
              </div>
            )}
          </div>
        )}

        <nav className="settings-mobile-nav mt-5" aria-label="Settings sections">
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              onClick={() => scrollToSection(section.id)}
              className={`settings-mobile-pill ${activeSection === section.id ? "is-active" : ""}`}
              aria-current={activeSection === section.id ? "true" : undefined}
            >
              {section.title}
            </button>
          ))}
        </nav>

        <div className="settings-layout mt-6 grid grid-cols-[minmax(0,1fr)] items-start gap-5 sm:grid-cols-[228px_minmax(0,1fr)]">
          <aside className="settings-nav sticky hidden sm:block" aria-label="Settings sections">
            <div className="settings-nav-card">
              <p className="settings-nav-label">On this page</p>
              <div className="grid gap-1">
                {sections.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    onClick={() => scrollToSection(section.id)}
                    className={`settings-nav-item ${activeSection === section.id ? "is-active" : ""}`}
                    aria-current={activeSection === section.id ? "true" : undefined}
                  >
                    <span className="settings-nav-icon">{section.icon}</span>
                    <span className="truncate">{section.title}</span>
                  </button>
                ))}
              </div>
              <div className="settings-nav-foot">
                <p className="text-[11px] font-semibold text-[#1e855b]">Your workspace is secure</p>
                <p className="mt-0.5 text-[10.5px] leading-[1.55] text-[#857d6e]">
                  Integrations are encrypted at rest and only used for the actions you request.
                </p>
              </div>
            </div>
          </aside>

          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
            {sections.map((section, index) => (
              <section
                key={section.id}
                id={`settings-${section.id}`}
                className={`settings-card min-w-0 ${section.id === "danger" ? "is-danger" : ""}`}
                style={{ "--settings-delay": `${Math.min(index, 5) * 60}ms` } as React.CSSProperties}
              >
                <div className="flex items-start gap-3.5">
                  <span className="settings-icon-tile">{section.icon}</span>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-[#1b1812]">{section.title}</h2>
                    <p className="mt-0.5 text-[12.5px] leading-6 text-[#6b6457]">{section.description}</p>
                  </div>
                </div>
                <div className="mt-5">{section.render}</div>
              </section>
            ))}
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={disconnectOpen}
        tone="danger"
        title="Disconnect Gmail?"
        description="Campaigns and direct sends will stop until you connect a Gmail account again. Emails already sent stay in your Sent history."
        confirmLabel="Disconnect Gmail"
        busy={disconnecting}
        onConfirm={() => void handleDisconnectGmail()}
        onCancel={() => setDisconnectOpen(false)}
      />
    </main>
  );
}
