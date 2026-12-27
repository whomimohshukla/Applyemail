import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Ban,
  Building2,
  CalendarClock,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  CornerUpLeft,
  ExternalLink,
  Inbox,
  Mail,
  MailCheck,
  Paperclip,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  X
} from "lucide-react";
import { cancelScheduledFollowUp } from "../lib/campaigns-api";
import {
  generateFollowUpDraft,
  generateReplyDraft,
  getFollowUpInbox,
  getFollowUpThread,
  saveFollowUp,
  sendReply,
  type InboxConversation,
  type InboxFollowUp,
  type InboxResponse,
  type ThreadReply,
  type ThreadResponse,
  type ThreadTimelineItem
} from "../lib/inbox-api";
import { CompanyLogo } from "../components/CompanyLogo";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { SendEmailDialog } from "../components/SendEmailDialog";
import { FullscreenModal } from "../components/FullscreenModal";
import { Glyph } from "../components/Glyph.js";
import { LogoMark } from "../components/Logo.js";
import { WritingSheet } from "../components/StreamingText.js";
import { useWordStream } from "../hooks/useWordStream.js";
import { notifyActivityChanged, toast } from "../lib/feedback.js";

type FilterKey = "all" | "needs_follow_up" | "scheduled" | "sent" | "replied" | "bounced" | "cancelled";

type ConfirmAction =
  | { type: "cancel"; followUpId: string; contactName: string; companyName: string | null }
  | { type: "send_now"; source: "banner" | "composer"; contactName: string; recipientEmail: string; subject: string; body: string }
  | { type: "reply"; contactName: string; recipientEmail: string; subject: string; body: string };

type ComposerState = {
  conversation: InboxConversation;
  editing: boolean;
  subject: string;
  body: string;
  days: number;
  loadingDraft: boolean;
  regenerating: boolean;
  draftError: string;
  formError: string;
  saving: "schedule" | "send_now" | null;
};

type ReplyComposerState = {
  conversation: InboxConversation;
  latestReply: ThreadReply | null;
  subject: string;
  body: string;
  loadingDraft: boolean;
  regenerating: boolean;
  draftError: string;
  formError: string;
  sending: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;

const filterDefinitions: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "All emails" },
  { key: "needs_follow_up", label: "Needs follow-up" },
  { key: "scheduled", label: "Scheduled" },
  { key: "sent", label: "Follow-up sent" },
  { key: "replied", label: "Replied" },
  { key: "bounced", label: "Bounced" },
  { key: "cancelled", label: "Cancelled" }
];

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function firstNameOf(name: string) {
  return name.trim().split(/\s+/).filter(Boolean)[0] ?? name;
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function formatListDate(value: string) {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function relativeFuture(value: string) {
  const diff = new Date(value).getTime() - Date.now();
  if (diff <= 0) return "due now";
  if (diff < 60 * 60 * 1000) return "in under an hour";
  const hours = Math.round(diff / (60 * 60 * 1000));
  if (hours < 24) return `in ${Math.max(1, hours)}h`;
  const days = Math.round(diff / DAY_MS);
  if (days <= 1) return "tomorrow";
  return `in ${days} days`;
}

function replySubjectFor(subject: string) {
  const base = subject.trim().replace(/^(?:(?:re|fwd?):\s*)+/i, "").trim();
  return base ? `Re: ${base}` : "Re: your email";
}

function trimPreview(value: string, maxLength = 150) {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 1).trimEnd()}…` : collapsed;
}

function summarize(conversations: InboxConversation[]) {
  return {
    all: conversations.length,
    needsFollowUp: conversations.filter(
      (item) => !item.replied && !item.bounced && ["none", "cancelled", "skipped"].includes(item.followUpState)
    ).length,
    scheduled: conversations.filter(
      (item) => !item.replied && !item.bounced && item.followUpState === "scheduled"
    ).length,
    sent: conversations.filter((item) => item.followUpState === "sent").length,
    replied: conversations.filter((item) => item.replied).length,
    bounced: conversations.filter((item) => item.bounced).length,
    cancelled: conversations.filter((item) => !item.bounced && item.followUpState === "cancelled").length
  };
}

function matchesFilter(conversation: InboxConversation, filter: FilterKey) {
  if (filter === "all") return true;
  if (filter === "needs_follow_up") {
    return !conversation.replied && !conversation.bounced && ["none", "cancelled", "skipped"].includes(conversation.followUpState);
  }
  if (filter === "scheduled") return !conversation.replied && !conversation.bounced && conversation.followUpState === "scheduled";
  if (filter === "sent") return conversation.followUpState === "sent";
  if (filter === "replied") return conversation.replied;
  if (filter === "bounced") return Boolean(conversation.bounced);
  return !conversation.bounced && conversation.followUpState === "cancelled";
}

function followUpStatusLabel(followUp: InboxFollowUp) {
  if (followUp.status === "SENT") return "Sent";
  if (followUp.status === "PENDING" || followUp.status === "SCHEDULED") return "Scheduled";
  if (followUp.status === "CANCELLED") return "Cancelled";
  return "Not sent";
}

function nextStepFor(conversation: InboxConversation): { label: string; tone: string; icon: typeof Clock } {
  if (conversation.bounced) return { label: "Address blocked", tone: "text-rose-700", icon: Ban };
  if (conversation.replied) return { label: "Open to reply", tone: "text-[#ad2f1c]", icon: Reply };
  const followUp = conversation.followUp;
  if (followUp && (followUp.status === "PENDING" || followUp.status === "SCHEDULED")) {
    return { label: `Sends ${relativeFuture(followUp.scheduledFor)}`, tone: "text-[#8a6511]", icon: CalendarClock };
  }
  if (followUp?.status === "SENT") {
    return { label: "Waiting for reply", tone: "text-[#176347]", icon: Clock };
  }
  return { label: "Write a follow-up", tone: "text-[#8a6511]", icon: Sparkles };
}

function conversationPreview(conversation: InboxConversation) {
  const followUp = conversation.followUp;
  if (conversation.bounced) {
    const when = conversation.bouncedAt ? ` ${formatListDate(conversation.bouncedAt)}` : "";
    return `Address bounced${when}${conversation.bounceReason ? ` — ${trimPreview(conversation.bounceReason, 120)}` : ""}. This address won't be emailed again.`;
  }
  if (conversation.replied) {
    const when = conversation.repliedAt ? ` ${formatListDate(conversation.repliedAt)}` : "";
    return `They replied${when} — open to read it and reply in the thread.`;
  }
  if (followUp && (followUp.status === "PENDING" || followUp.status === "SCHEDULED")) {
    return `Follow-up ${relativeFuture(followUp.scheduledFor)} · ${trimPreview(followUp.body ?? "", 130)}`;
  }
  if (followUp?.status === "SENT") {
    return `Follow-up sent ${formatListDate(followUp.sentAt ?? followUp.scheduledFor)} · ${trimPreview(followUp.body ?? "", 120)}`;
  }
  if (followUp && (followUp.status === "CANCELLED" || followUp.status === "SKIPPED")) {
    return `Follow-up ${followUp.status === "CANCELLED" ? "cancelled" : "not sent"}${followUp.cancelReason ? ` — ${followUp.cancelReason}` : ""}`;
  }
  return `No follow-up yet · ${conversation.snippet}`;
}

function bodyStats(body: string) {
  const trimmed = body.trim();
  const words = trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
  const withoutGreeting = body
    .split("\n")
    .filter((line) => !/^\s*hi\s+/i.test(line.trim()))
    .join(" ");
  const sentences = (withoutGreeting.match(/[.!?]+/g) ?? []).length;
  return { words, sentences };
}

function validateComposer(state: ComposerState): string | null {
  if (!state.subject.trim()) return "Add a short reply subject.";
  if (!state.body.trim()) return "Write a short follow-up message first.";
  const { words, sentences } = bodyStats(state.body);
  if (words > 50) return "Keep the follow-up under 50 words so it reads like a quick check-in.";
  if (sentences > 3) return "Keep the follow-up to 3 short sentences or fewer.";
  return null;
}

function validateReply(state: ReplyComposerState): string | null {
  if (!state.subject.trim()) return "Add a short reply subject.";
  if (!state.body.trim()) return "Write a reply message first.";
  return null;
}

function daysUntil(value: string) {
  const diff = new Date(value).getTime() - Date.now();
  return Math.min(30, Math.max(1, Math.ceil(diff / DAY_MS)));
}

function InboxStatusPill({ conversation }: { conversation: InboxConversation }) {
  if (conversation.bounced) {
    return (
      <span
        className="fu-pill fu-pill--bounced"
        title={conversation.bounceReason ?? "Recipient address bounced"}
      >
        <Glyph icon={Ban} size={11} /> Bounced
      </span>
    );
  }
  if (conversation.replied) {
    return (
      <span className="fu-pill fu-pill--replied">
        <Glyph icon={Reply} size={11} /> Replied
      </span>
    );
  }
  if (conversation.followUpState === "scheduled") {
    return (
      <span className="fu-pill fu-pill--scheduled">
        <Glyph icon={Clock} size={11} /> Scheduled
      </span>
    );
  }
  if (conversation.followUpState === "sent") {
    return (
      <span className="fu-pill fu-pill--sent">
        <Glyph icon={MailCheck} size={11} /> Follow-up sent
      </span>
    );
  }
  if (conversation.followUpState === "cancelled" || conversation.followUpState === "skipped") {
    return (
      <span className="fu-pill fu-pill--muted">
        {conversation.followUpState === "cancelled" ? "Cancelled" : "Not sent"}
      </span>
    );
  }
  return (
    <span className="fu-pill fu-pill--none">
      <Glyph icon={Clock} size={11} /> No follow-up
    </span>
  );
}

function ConversationRow({
  conversation,
  selected,
  onSelect
}: {
  conversation: InboxConversation;
  selected: boolean;
  onSelect: () => void;
}) {
  const companyName = conversation.company?.name;
  const nextStep = nextStepFor(conversation);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      className={`fu-card ${selected ? "is-selected" : ""}`}
    >
      <span className="flex items-start gap-3">
        {conversation.company ? (
          <CompanyLogo name={companyName ?? conversation.contact.fullName} website={conversation.company.website} size="sm" />
        ) : (
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#e4f8ed] text-[11px] font-bold text-[#176347]">
            {initialsOf(conversation.contact.fullName)}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-start justify-between gap-2">
            <span className="min-w-0 break-words text-[13.5px] font-semibold leading-5 text-[#17150f]">
              {conversation.contact.fullName}
            </span>
            <span className="shrink-0 pt-0.5 text-[10.5px] tabular-nums text-neutral-400">
              {formatListDate(conversation.lastActivityAt)}
            </span>
          </span>
          <span className="mt-0.5 block break-words text-[11.5px] leading-4 text-neutral-500">
            {[companyName, conversation.contact.position].filter(Boolean).join(" · ") || "Direct email"}
          </span>
          <span className="mt-1.5 line-clamp-1 block text-[12.5px] font-semibold text-neutral-800 [overflow-wrap:anywhere]">
            {conversation.subject}
          </span>
          <span className="mt-0.5 line-clamp-1 block text-[11px] leading-[1.45] text-neutral-500 [overflow-wrap:anywhere]">
            {conversationPreview(conversation)}
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-black/[.05] pt-2">
            <InboxStatusPill conversation={conversation} />
            {conversation.resumeAttached && (
              <span className="fu-pill fu-pill--muted">
                <Glyph icon={Paperclip} size={10} /> Resume
              </span>
            )}
            <span className={`fu-card-hint ml-auto inline-flex items-center gap-1 text-[11px] font-semibold ${nextStep.tone}`}>
              <Glyph icon={nextStep.icon} size={12} />
              {nextStep.label}
              <Glyph icon={ChevronRight} size={12} className="text-neutral-400" />
            </span>
          </span>
        </span>
      </span>
    </button>
  );
}

function MessageCard({
  item,
  conversation,
  onReply
}: {
  item: ThreadTimelineItem;
  conversation: InboxConversation;
  onReply?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const outgoing = item.direction === "out";
  const isOriginal = item.type === "original";
  const isFollowUp = item.type === "followup";
  const isReply = item.type === "reply";
  const isBounce = item.type === "bounce";
  const isInboundReply = isReply && !outgoing;
  const isOutgoingReply = isReply && outgoing;
  const label = isBounce
    ? "Delivery failed · bounced"
    : isOriginal
      ? "Original email"
      : isFollowUp
        ? "Follow-up sent"
        : isOutgoingReply
          ? "Your reply"
          : "Reply received";
  const typeIcon = isBounce ? Ban : isOriginal ? Send : isFollowUp ? MailCheck : Reply;
  const tone = isBounce
    ? "fu-message--bounce"
    : isOriginal
      ? ""
      : isFollowUp
        ? "fu-message--followup"
        : isInboundReply
          ? "fu-message--reply-in"
          : "fu-message--reply-out";
  const labelTone = isBounce
    ? "fu-message-label--bounce"
    : isOriginal
      ? "fu-message-label--original"
      : isInboundReply
        ? "fu-message-label--reply-in"
        : "fu-message-label--followup";
  const senderName = outgoing
    ? "You"
    : isBounce
      ? item.fromName?.trim() || "Mail Delivery Subsystem"
      : item.fromName?.trim() || conversation.contact.fullName;
  const senderEmail = item.from || conversation.contact.email || "";
  const recipient = outgoing
    ? item.to || conversation.recipientEmail || conversation.contact.email || conversation.contact.fullName
    : "You";
  const isLong = item.body.length > 860;
  const displayBody = isLong && !expanded
    ? `${item.body.slice(0, 860).trimEnd()}…`
    : item.body;
  const showOriginalFooter = isOriginal && (Boolean(item.resumeAttached) || Boolean(conversation.campaign));
  const showFooter = showOriginalFooter || isLong || (isInboundReply && Boolean(onReply));

  return (
    <article className={`fu-message ${tone}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className={`grid size-9 shrink-0 place-items-center rounded-xl text-[10px] font-bold ${
              outgoing
                ? "bg-[#17150f] text-white"
                : isBounce
                  ? "bg-rose-100 text-rose-700 ring-1 ring-inset ring-rose-200"
                  : "bg-[#fff2ea] text-[#ab2c17] ring-1 ring-inset ring-[#f9c3ba]"
            }`}
            aria-hidden="true"
          >
            {outgoing ? <Glyph icon={typeIcon} size={13} /> : initialsOf(senderName)}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-semibold text-[#17150f]">
              {senderName}
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-neutral-500">
              {outgoing ? `To ${recipient}` : senderEmail}
            </span>
          </span>
        </div>
        <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <span className={`fu-message-label ${labelTone}`}>
            <Glyph icon={typeIcon} size={11} /> {label}
          </span>
          <span className="text-[10px] tabular-nums text-neutral-400">{formatDateTime(item.at)}</span>
        </span>
      </div>

      <p className="mt-3.5 break-words text-xs font-semibold leading-5 text-neutral-700 [overflow-wrap:anywhere]">
        {item.subject}
      </p>
      <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-7 text-neutral-800 [overflow-wrap:anywhere]">
        {displayBody}
      </p>

      {showFooter && (
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-black/5 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {item.resumeAttached && (
              <span className="fu-pill fu-pill--sent">
                <Glyph icon={Paperclip} size={10} /> {item.resumeFileName || "Resume attached"}
              </span>
            )}
            {isOriginal && conversation.campaign && (
              <span className="fu-pill fu-pill--muted">
                <Glyph icon={Users} size={10} /> {conversation.campaign.name}
              </span>
            )}
            {isLong && (
              <button
                type="button"
                onClick={() => setExpanded((current) => !current)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-1.5 text-[11px] font-semibold text-[#26a16e] transition hover:text-[#17150f]"
              >
                <Glyph icon={expanded ? ChevronUp : ChevronDown} size={13} />
                {expanded ? "Show less" : "Show full email"}
              </button>
            )}
          </div>
          {isInboundReply && onReply && (
            <button
              type="button"
              onClick={onReply}
              className="btn-ghost btn-sm !min-h-8 !px-2.5 text-[11px]"
            >
              <Glyph icon={CornerUpLeft} size={12} /> Reply to {firstNameOf(senderName)}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function PlannedFollowUpCard({
  followUp,
  replied,
  bounced
}: {
  followUp: InboxFollowUp;
  replied: boolean;
  bounced?: boolean;
}) {
  const pending = followUp.status === "PENDING" || followUp.status === "SCHEDULED";
  const cancelled = followUp.status === "CANCELLED";
  const skipped = followUp.status === "SKIPPED";
  const title = bounced
    ? "Follow-up cancelled — address bounced"
    : replied
      ? "Follow-up not sent"
      : pending
        ? "Planned follow-up"
        : cancelled
          ? "Follow-up cancelled"
          : skipped
            ? "Follow-up not sent"
            : "Follow-up";
  const description = bounced
    ? "The recipient address bounced — this planned check-in was cancelled automatically."
    : replied
      ? "They replied first — this planned check-in was cancelled automatically."
      : pending
        ? `Scheduled for ${formatDateTime(followUp.scheduledFor)} (${relativeFuture(followUp.scheduledFor)}).`
        : followUp.cancelReason || "Not scheduled.";

  return (
    <article className="fu-planned">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className={`fu-action-icon !size-9 ${
              bounced
                ? "fu-action-icon--bounced"
                : replied
                  ? ""
                  : pending
                    ? "fu-action-icon--scheduled"
                    : "fu-action-icon--waiting"
            }`}
            aria-hidden="true"
          >
            <Glyph icon={bounced ? Ban : replied ? CheckCheck : Clock} size={15} />
          </span>
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-neutral-900">{title}</p>
            <p className="mt-0.5 text-[11.5px] leading-5 text-neutral-500">{description}</p>
          </div>
        </div>
        <span className="fu-pill fu-pill--muted">
          {followUpStatusLabel(followUp)}
        </span>
      </div>
      {(followUp.subject || followUp.body) && (
        <div className="mt-3 rounded-xl border border-[#ece8df] bg-white p-3.5">
          {followUp.subject && (
            <p className="break-words text-xs font-semibold text-neutral-700 [overflow-wrap:anywhere]">
              {followUp.subject}
            </p>
          )}
          {followUp.body && (
            <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-6 text-neutral-600 [overflow-wrap:anywhere]">
              {followUp.body}
            </p>
          )}
        </div>
      )}
      {pending && (
        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-neutral-500">
          <ShieldCheck size={13} className="mt-1 shrink-0 text-[#27a55a]" aria-hidden="true" />
          Auto-cancels if they reply before it sends. No resume or links are included in a follow-up.
        </p>
      )}
    </article>
  );
}

function FollowUpStatusBanner({
  conversation,
  accountConnected,
  canReply,
  busy,
  onWrite,
  onReply,
  onCancel,
  onSendNow,
  onConnectGmail
}: {
  conversation: InboxConversation;
  accountConnected: boolean;
  canReply: boolean;
  busy: "cancel" | "send_now" | null;
  onWrite: () => void;
  onReply: () => void;
  onCancel: () => void;
  onSendNow: () => void;
  onConnectGmail: () => void;
}) {
  const followUp = conversation.followUp;
  const pending = followUp && (followUp.status === "PENDING" || followUp.status === "SCHEDULED");

  if (conversation.bounced) {
    return (
      <div className="fu-action-box fu-action-box--bounced">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="fu-action-icon fu-action-icon--bounced" aria-hidden="true">
              <Glyph icon={Ban} size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#17150f]">
                Email bounced — this address is blocked from future sends
              </p>
              <p className="mt-1 break-words text-xs leading-5 text-neutral-700 [overflow-wrap:anywhere]">
                {conversation.bounceReason || "The recipient's mail server rejected the message."}
                {conversation.bouncedAt ? ` · Detected ${formatDateTime(conversation.bouncedAt)}` : ""}
                {followUp?.cancelReason ? ` · ${followUp.cancelReason}.` : ""}
              </p>
              <p className="mt-1 text-[11px] leading-5 text-neutral-500">
                Follow-ups were cancelled and this address won't be emailed again. Update the contact with a different address to reach them.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (conversation.replied) {
    const sentBeforeReply = followUp?.status === "SENT";
    return (
      <div className="fu-action-box fu-action-box--replied">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="fu-action-icon" aria-hidden="true">
              <Glyph icon={Reply} size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#17150f]">
                {sentBeforeReply ? "Follow-up sent, then they replied" : "They replied — send a reply in this thread"}
              </p>
              <p className="mt-1 text-xs leading-5 text-neutral-600">
                {sentBeforeReply
                  ? `Follow-up went out ${formatDateTime(followUp?.sentAt ?? followUp?.scheduledFor ?? conversation.sentAt)}.`
                  : `Reply received${conversation.repliedAt ? ` ${formatDateTime(conversation.repliedAt)}` : ""}. Any pending follow-up was cancelled automatically.`}
                {followUp?.cancelReason && !sentBeforeReply ? ` ${followUp.cancelReason}.` : ""}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {accountConnected ? (
              <button
                type="button"
                onClick={onReply}
                disabled={!canReply}
                title={canReply ? undefined : "Waiting for the reply to load from Gmail"}
                className="btn-primary btn-sm !min-h-9 !px-3.5 disabled:opacity-50"
              >
                <Glyph icon={Reply} size={13} /> Reply
              </button>
            ) : (
              <button type="button" onClick={onConnectGmail} className="btn-ghost btn-sm !min-h-9 !px-3">
                <Glyph icon={Mail} size={13} /> Connect Gmail
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (pending && followUp) {
    const overdue = new Date(followUp.scheduledFor).getTime() <= Date.now();
    return (
      <div className="fu-action-box fu-action-box--scheduled">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="fu-action-icon fu-action-icon--scheduled" aria-hidden="true">
              <Glyph icon={CalendarClock} size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#17150f]">
                {overdue ? "Follow-up sending soon" : "Follow-up scheduled"}
              </p>
              <p className="mt-1 text-xs leading-5 text-neutral-600">
                Sends {formatDateTime(followUp.scheduledFor)} ({relativeFuture(followUp.scheduledFor)}) · auto-cancels if they reply first.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:gap-2">
            <button
              type="button"
              onClick={onWrite}
              disabled={busy !== null}
              className="btn-ghost btn-sm !min-h-9 !px-3 max-sm:!min-h-10 max-sm:w-full max-sm:justify-center max-sm:whitespace-nowrap max-sm:!px-2 disabled:opacity-50"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={onSendNow}
              disabled={busy !== null}
              className="btn-secondary btn-sm !min-h-9 !px-3 max-sm:!min-h-10 max-sm:w-full max-sm:justify-center max-sm:whitespace-nowrap max-sm:!px-2 disabled:opacity-50"
            >
              <Glyph icon={Send} size={12} /> {busy === "send_now" ? "Sending…" : "Send now"}
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={busy !== null}
              className="btn-ghost btn-sm !min-h-9 !px-3 max-sm:!min-h-10 max-sm:col-span-2 max-sm:w-full max-sm:justify-center text-[#912718] disabled:opacity-50"
            >
              <Glyph icon={Ban} size={12} /> {busy === "cancel" ? "Cancelling…" : "Cancel"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (followUp?.status === "SENT") {
    return (
      <div className="fu-action-box fu-action-box--sent">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="fu-action-icon fu-action-icon--sent" aria-hidden="true">
              <Glyph icon={MailCheck} size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#17150f]">Follow-up sent</p>
              <p className="mt-1 text-xs leading-5 text-neutral-600">
                Sent {formatDateTime(followUp.sentAt ?? followUp.scheduledFor)}. No reply yet — replies from {conversation.contact.fullName} will appear here automatically.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isCancelled = followUp?.status === "CANCELLED";
  const isSkipped = followUp?.status === "SKIPPED";
  return (
    <div className="fu-action-box">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="fu-action-icon fu-action-icon--waiting" aria-hidden="true">
            <Glyph icon={Clock} size={17} />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#17150f]">
              {isCancelled ? "Follow-up cancelled" : isSkipped ? "Follow-up not sent" : "No follow-up scheduled yet"}
            </p>
            <p className="mt-1 text-xs leading-5 text-neutral-600">
              {isCancelled
                ? `Cancelled${followUp?.cancelReason ? ` · ${followUp.cancelReason}` : ""}. You can still follow up on the original email.`
                : isSkipped
                  ? `${followUp?.cancelReason || "This follow-up was skipped"}. You can schedule a fresh follow-up below.`
                  : "Write a short check-in based on the original email below. It goes out once, without the resume or links."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!accountConnected ? (
            <button type="button" onClick={onConnectGmail} className="btn-ghost btn-sm !min-h-9 !px-3">
              <Glyph icon={Mail} size={13} /> Connect Gmail
            </button>
          ) : (
            <button
              type="button"
              onClick={onWrite}
              disabled={busy !== null || !conversation.canSchedule}
              title={conversation.canSchedule ? undefined : "Follow-ups are unavailable for this email"}
              className="btn-primary btn-sm !min-h-9 !px-3.5 max-sm:w-full max-sm:justify-center disabled:opacity-50"
            >
              <Glyph icon={Sparkles} size={13} /> {isCancelled || isSkipped ? "Write a new follow-up" : "Write follow-up"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function FollowUpsPage({ navigate }: { navigate: (path: string) => void }) {
  const [inbox, setInbox] = useState<InboxResponse | null>(null);
  const [loadingInbox, setLoadingInbox] = useState(true);
  const [inboxError, setInboxError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thread, setThread] = useState<ThreadResponse | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [bannerBusy, setBannerBusy] = useState<"cancel" | "send_now" | null>(null);
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [replyComposer, setReplyComposer] = useState<ReplyComposerState | null>(null);
  // Word-by-word reveal for freshly written follow-ups and replies.
  const [composerReveal, setComposerReveal] = useState({ key: 0, active: false });
  const [replyReveal, setReplyReveal] = useState({ key: 0, active: false });
  const composerBodyStream = useWordStream(composer?.body ?? "", {
    enabled: composerReveal.active,
    resetKey: composerReveal.key,
    msPerWord: 20,
    minMsPerWord: 12,
    maxDurationMs: 1800,
    onComplete: () => setComposerReveal((current) => ({ ...current, active: false }))
  });
  const replyBodyStream = useWordStream(replyComposer?.body ?? "", {
    enabled: replyReveal.active,
    resetKey: replyReveal.key,
    msPerWord: 16,
    minMsPerWord: 9,
    maxDurationMs: 2400,
    onComplete: () => setReplyReveal((current) => ({ ...current, active: false }))
  });
  const threadRequestRef = useRef(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const inboxRef = useRef<HTMLDivElement | null>(null);

  const loadInbox = useCallback(async (refresh = false) => {
    setLoadingInbox(true);
    setInboxError("");
    try {
      const result = await getFollowUpInbox({ refresh });
      setInbox(result);
      setSelectedId((current) => {
        if (current && result.conversations.some((item) => item.id === current)) return current;
        if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) {
          return result.conversations[0]?.id ?? null;
        }
        return null;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load your follow-ups.";
      setInboxError(message);
      toast.error(message);
    } finally {
      setLoadingInbox(false);
    }
  }, []);

  const loadThread = useCallback(async (messageId: string) => {
    const requestId = ++threadRequestRef.current;
    setThreadLoading(true);
    setThreadError("");
    try {
      const result = await getFollowUpThread(messageId);
      if (threadRequestRef.current !== requestId) return;
      setThread(result);
      setInbox((current) => current
        ? {
            ...current,
            conversations: current.conversations.map((item) =>
              item.id === result.conversation.id ? result.conversation : item
            )
          }
        : current);
    } catch (error) {
      if (threadRequestRef.current !== requestId) return;
      const message = error instanceof Error ? error.message : "Could not load this conversation.";
      setThreadError(message);
      setThread(null);
    } finally {
      if (threadRequestRef.current === requestId) setThreadLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  useEffect(() => {
    if (!selectedId) {
      setThread(null);
      setThreadError("");
      return;
    }
    void loadThread(selectedId);
  }, [selectedId, loadThread]);

  // Selecting a conversation lifts the inbox into view so the thread fills the
  // screen instead of leaving the user to scroll past the page header.
  useEffect(() => {
    if (!selectedId) return;
    const el = inboxRef.current;
    if (!el) return;
    const stickyTop = window.matchMedia("(min-width: 1024px)").matches ? 12 : 76;
    const target = el.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (Math.abs(window.scrollY - target) < 8) return;
    window.scrollTo({ top: target, behavior: "smooth" });
  }, [selectedId]);

  // "/" jumps straight to search from anywhere on this page; Escape clears it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (composer || replyComposer || confirmAction) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [composer, replyComposer, confirmAction]);

  const conversations = inbox?.conversations ?? [];
  const totals = useMemo(() => summarize(conversations), [conversations]);
  const selectedListItem = conversations.find((item) => item.id === selectedId) ?? null;
  const activeThread = thread && thread.conversation.id === selectedId ? thread : null;
  const activeConversation = activeThread?.conversation ?? selectedListItem;

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return conversations
      .filter((conversation) => matchesFilter(conversation, filter))
      .filter((conversation) => {
        if (!needle) return true;
        const haystack = [
          conversation.subject,
          conversation.snippet,
          conversation.contact.fullName,
          conversation.contact.email ?? "",
          conversation.company?.name ?? "",
          conversation.company?.industry ?? "",
          conversation.followUp?.subject ?? "",
          conversation.followUp?.body ?? "",
          conversation.campaign?.name ?? ""
        ].join(" ").toLowerCase();
        return haystack.includes(needle);
      });
  }, [conversations, filter, query]);

  const accountConnected = inbox?.emailAccount.connected ?? false;
  const canReplyNow = Boolean(
    activeConversation?.replied
    && accountConnected
    && activeThread
    && activeThread.replies.length > 0
  );

  const latestInboundReply = activeThread?.replies.length
    ? activeThread.replies[activeThread.replies.length - 1]!
    : null;
  const latestOutgoingReply = activeThread
    ? activeThread.timeline.filter((item) => item.type === "reply" && item.direction === "out").slice(-1)[0] ?? null
    : null;
  const repliedAfterLatest = Boolean(
    latestInboundReply
    && latestOutgoingReply
    && new Date(latestOutgoingReply.at).getTime() > new Date(latestInboundReply.receivedAt).getTime()
  );

  async function refreshConversation(messageId: string) {
    await Promise.all([loadInbox(true), loadThread(messageId)]);
  }

  function openComposer(conversation: InboxConversation) {
    const existing = conversation.followUp;
    const useExisting = Boolean(existing?.body && existing?.subject);
    setComposer({
      conversation,
      editing: Boolean(existing && (existing.status === "PENDING" || existing.status === "SCHEDULED")),
      subject: useExisting ? existing!.subject ?? "" : "",
      body: useExisting ? existing!.body ?? "" : "",
      days: existing ? daysUntil(existing.scheduledFor) : 4,
      loadingDraft: !useExisting,
      regenerating: false,
      draftError: "",
      formError: "",
      saving: null
    });
    setComposerReveal((current) => ({ ...current, active: false }));
    if (!useExisting) {
      void loadDraftIntoComposer(conversation.id, false);
    }
  }

  async function loadDraftIntoComposer(messageId: string, regenerate: boolean) {
    setComposer((current) => current && current.conversation.id === messageId
      ? {
          ...current,
          loadingDraft: !regenerate,
          regenerating: regenerate,
          draftError: "",
          formError: ""
        }
      : current);
    try {
      const draft = await generateFollowUpDraft(messageId);
      setComposerReveal((current) => ({ key: current.key + 1, active: true }));
      setComposer((current) => {
        if (!current || current.conversation.id !== messageId) return current;
        return {
          ...current,
          subject: draft.subject,
          body: draft.body,
          days: regenerate ? current.days : Math.min(30, Math.max(1, draft.days || current.days)),
          loadingDraft: false,
          regenerating: false
        };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not write a follow-up right now.";
      setComposer((current) => current && current.conversation.id === messageId
        ? { ...current, loadingDraft: false, regenerating: false, draftError: message }
        : current);
    }
  }

  async function performComposerAction(action: "schedule" | "send_now") {
    const state = composer;
    if (!state || state.saving || state.loadingDraft) return;
    const issue = validateComposer(state);
    if (issue) {
      setComposer({ ...state, formError: issue });
      setConfirmAction((current) => current?.type === "send_now" && current.source === "composer" ? null : current);
      return;
    }
    setComposer({ ...state, saving: action, formError: "", draftError: "" });
    try {
      await saveFollowUp(state.conversation.id, {
        action,
        days: state.days,
        subject: state.subject.trim(),
        body: state.body.trim()
      });
      toast.success(
        action === "send_now"
          ? "Follow-up sent."
          : `Follow-up scheduled for ${formatDateTime(new Date(Date.now() + state.days * DAY_MS).toISOString())}.`
      );
      setConfirmAction(null);
      setComposer(null);
      await refreshConversation(state.conversation.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save this follow-up.";
      setConfirmAction(null);
      setComposer((current) => current && current.conversation.id === state.conversation.id
        ? { ...current, saving: null, formError: message }
        : current);
      toast.error(message);
    }
  }

  function requestComposerSendNow() {
    if (!composer || composer.saving || composer.loadingDraft) return;
    const issue = validateComposer(composer);
    if (issue) {
      setComposer({ ...composer, formError: issue });
      return;
    }
    setConfirmAction({
      type: "send_now",
      source: "composer",
      contactName: composer.conversation.contact.fullName,
      recipientEmail: composer.conversation.recipientEmail
        || composer.conversation.contact.email
        || "",
      subject: composer.subject.trim(),
      body: composer.body.trim()
    });
  }

  function openReplyComposer(conversation: InboxConversation) {
    if (!accountConnected) {
      navigate("/settings");
      return;
    }
    const latestReply = activeThread && activeThread.conversation.id === conversation.id
      ? latestInboundReply
      : null;
    if (activeThread && activeThread.conversation.id === conversation.id && !latestReply) {
      toast.error("No reply was found from Gmail yet. Refresh replies or open the thread in Gmail.");
      return;
    }
    const fallbackSubject = replySubjectFor(latestReply?.subject || conversation.subject);
    setReplyComposer({
      conversation,
      latestReply,
      subject: fallbackSubject,
      body: "",
      loadingDraft: true,
      regenerating: false,
      draftError: "",
      formError: "",
      sending: false
    });
    setReplyReveal((current) => ({ ...current, active: false }));
    void loadReplyDraftIntoComposer(conversation.id, fallbackSubject, false);
  }

  async function loadReplyDraftIntoComposer(conversationId: string, subjectFallback: string, regenerate: boolean) {
    setReplyComposer((current) => current && current.conversation.id === conversationId
      ? {
          ...current,
          loadingDraft: !regenerate,
          regenerating: regenerate,
          draftError: "",
          formError: ""
        }
      : current);
    try {
      const draft = await generateReplyDraft(conversationId);
      setReplyReveal((current) => ({ key: current.key + 1, active: true }));
      setReplyComposer((current) => {
        if (!current || current.conversation.id !== conversationId) return current;
        return {
          ...current,
          subject: draft.subject?.trim() || subjectFallback || current.subject,
          body: draft.body || "",
          loadingDraft: false,
          regenerating: false
        };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not write a reply right now.";
      setReplyComposer((current) => current && current.conversation.id === conversationId
        ? {
            ...current,
            loadingDraft: false,
            regenerating: false,
            draftError: message,
            subject: current.subject || subjectFallback
          }
        : current);
    }
  }

  function requestReplySend() {
    if (!replyComposer || replyComposer.sending || replyComposer.loadingDraft) return;
    const issue = validateReply(replyComposer);
    if (issue) {
      setReplyComposer({ ...replyComposer, formError: issue });
      return;
    }
    setConfirmAction({
      type: "reply",
      contactName: replyComposer.conversation.contact.fullName,
      recipientEmail: replyComposer.latestReply?.from
        || replyComposer.conversation.recipientEmail
        || replyComposer.conversation.contact.email
        || "the recipient",
      subject: replyComposer.subject.trim(),
      body: replyComposer.body.trim()
    });
  }

  async function performReplySend() {
    const state = replyComposer;
    if (!state || state.sending) return;
    setReplyComposer({ ...state, sending: true, formError: "", draftError: "" });
    try {
      const result = await sendReply(state.conversation.id, {
        subject: state.subject.trim(),
        body: state.body.trim()
      });
      toast.success(`Reply sent to ${result.reply.to}.`);
      notifyActivityChanged();
      setConfirmAction(null);
      setReplyComposer(null);
      await refreshConversation(state.conversation.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not send this reply.";
      setConfirmAction(null);
      setReplyComposer((current) => current && current.conversation.id === state.conversation.id
        ? { ...current, sending: false, formError: message }
        : current);
      toast.error(message);
    }
  }

  async function performBannerCancel() {
    const action = confirmAction;
    if (!action || action.type !== "cancel") return;
    setBannerBusy("cancel");
    try {
      await cancelScheduledFollowUp(action.followUpId);
      toast.success("Follow-up cancelled. It won't send.");
      notifyActivityChanged();
      setConfirmAction(null);
      if (selectedId) await refreshConversation(selectedId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not cancel this follow-up.";
      toast.error(message);
      setConfirmAction(null);
    } finally {
      setBannerBusy(null);
    }
  }

  async function performBannerSendNow() {
    const conversation = activeConversation;
    if (!conversation) return;
    const followUp = conversation.followUp;
    setBannerBusy("send_now");
    try {
      await saveFollowUp(conversation.id, {
        action: "send_now",
        days: 4,
        subject: followUp?.subject ?? undefined,
        body: followUp?.body ?? undefined
      });
      toast.success("Follow-up sent.");
      notifyActivityChanged();
      setConfirmAction(null);
      await refreshConversation(conversation.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not send this follow-up.";
      toast.error(message);
      setConfirmAction(null);
    } finally {
      setBannerBusy(null);
    }
  }

  const composerBodyStats = composer ? bodyStats(composer.body) : { words: 0, sentences: 0 };
  const replyBodyWords = replyComposer?.body.trim()
    ? replyComposer.body.trim().split(/\s+/).filter(Boolean).length
    : 0;
  const confirmBusy = confirmAction?.type === "cancel"
    ? bannerBusy === "cancel"
    : confirmAction?.type === "reply"
      ? Boolean(replyComposer?.sending)
      : confirmAction?.type === "send_now"
        ? confirmAction.source === "composer"
          ? composer?.saving === "send_now"
          : bannerBusy === "send_now"
        : false;

  const selectedDateTime = composer
    ? new Date(Date.now() + composer.days * DAY_MS).toISOString()
    : null;

  const statCards = [
    {
      key: "needs_follow_up" as FilterKey,
      label: "Needs follow-up",
      value: totals.needsFollowUp,
      icon: Clock,
      iconTone: "bg-[#fff2ea] text-[#912718]",
      accent: "stat-accent-coral"
    },
    {
      key: "scheduled" as FilterKey,
      label: "Scheduled",
      value: totals.scheduled,
      icon: CalendarClock,
      iconTone: "bg-[#fceecd] text-[#7e5e13]",
      accent: "stat-accent-cream"
    },
    {
      key: "sent" as FilterKey,
      label: "Follow-ups sent",
      value: totals.sent,
      icon: MailCheck,
      iconTone: "bg-[#dff5e9] text-[#218a5f]",
      accent: "stat-accent-aqua"
    },
    {
      key: "replied" as FilterKey,
      label: "Replied",
      value: totals.replied,
      icon: Reply,
      iconTone: "bg-[#fff2ea] text-[#ad2f1c]",
      accent: "stat-accent-green"
    },
    {
      key: "bounced" as FilterKey,
      label: "Bounced",
      value: totals.bounced,
      icon: Ban,
      iconTone: "bg-rose-100 text-rose-700",
      accent: "stat-accent-coral"
    }
  ];

  return (
    <>
      <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
        <section className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 sm:py-5">
          <div className="relative overflow-hidden rounded-[28px] border border-[#e5e1d7] bg-white shadow-[0_24px_60px_-44px_rgba(26,24,19,.5)]">
            <div className="flex h-1 w-full" aria-hidden="true">
              <span className="h-full w-1/2 bg-[#26a665]" />
              <span className="h-full w-1/4 bg-[#fcd571]" />
              <span className="h-full w-1/4 bg-[#f55b43]" />
            </div>
            <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between lg:px-6 lg:py-5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <LogoMark size={24} tone="dark" />
                  <p className="eyebrow !text-[10.5px]">Follow-up inbox</p>
                </div>
                <h1 className="page-title !mt-2">Follow-ups</h1>
                <p className="page-subtitle mt-1 max-w-2xl !text-[12.5px] !leading-5">
                  Every sent email in one calm thread — check whether a follow-up is scheduled or sent, plan one from the original email, and reply in the same thread when someone writes back.
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-2.5 lg:items-end">
                <div className="followup-hero-actions flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <button
                    type="button"
                    onClick={() => navigate("/sent")}
                    className="btn-ghost btn-sm !min-h-10 max-sm:flex-1 max-sm:justify-center"
                  >
                    <Glyph icon={Mail} size={14} /> Sent history
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void loadInbox(true);
                      if (selectedId) void loadThread(selectedId);
                    }}
                    disabled={loadingInbox}
                    className="btn-primary btn-sm !min-h-10 max-sm:flex-1 max-sm:justify-center disabled:opacity-60"
                  >
                    <Glyph icon={RefreshCw} size={14} className={loadingInbox ? "animate-spin" : ""} /> Refresh
                  </button>
                </div>
                <p className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#e6dfd2] bg-[#fcf9f4] px-2.5 py-1 text-[11px] text-[#5b574d]">
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      inbox === null
                        ? "animate-pulse bg-neutral-300"
                        : accountConnected
                          ? "bg-[#28a468]"
                          : "bg-[#f55b43]"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 truncate">
                    {inbox === null
                      ? "Checking your Gmail connection…"
                      : accountConnected
                        ? `Replies sync from ${inbox.emailAccount.email}`
                        : "Connect Gmail to sync replies"}
                  </span>
                </p>
              </div>
            </div>
          </div>

          <div className="fu-stats mt-5">
            {statCards.map((stat) => (
              <button
                key={stat.key}
                type="button"
                onClick={() => setFilter(stat.key)}
                aria-pressed={filter === stat.key}
                className={`stat-card animate-in ${filter === stat.key ? "is-active" : ""}`}
              >
                <span className={`stat-accent ${stat.accent}`} aria-hidden="true" />
                <span className={`stat-icon mb-2 grid size-8 place-items-center rounded-lg ${stat.iconTone}`} aria-hidden="true">
                  <Glyph icon={stat.icon} size={15} />
                </span>
                <span className="stat-value">{inbox ? stat.value : "…"}</span>
                <span className="stat-label">{stat.label}</span>
              </button>
            ))}
          </div>

          {!accountConnected && inbox && (
            <div className="alert alert-warning mt-5" role="status">
              <p>Connect Gmail in Settings to load replies from your inbox and schedule new follow-ups.</p>
              <button type="button" onClick={() => navigate("/settings")} className="btn-ghost btn-sm !min-h-10 shrink-0 px-3.5">
                Open Settings
              </button>
            </div>
          )}

          {inboxError && (
            <div className="alert alert-error mt-5" role="alert">
              <p>{inboxError}</p>
              <button type="button" onClick={() => void loadInbox(true)} className="btn-ghost btn-sm !min-h-10 shrink-0 px-3.5">
                Retry
              </button>
            </div>
          )}

          <div className="mt-4 rounded-2xl border border-[#e5e1d7] bg-white p-2.5 shadow-[0_1px_2px_rgba(26,24,19,.03)] sm:p-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label className="relative block w-full sm:max-w-md">
                <span className="sr-only">Search follow-ups</span>
                <Glyph icon={Search} size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && query) {
                      event.preventDefault();
                      setQuery("");
                    }
                  }}
                  placeholder="Search people, company, text"
                  className="field-input !pl-10 !pr-16"
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => { setQuery(""); searchRef.current?.focus(); }}
                    aria-label="Clear search"
                    className="fu-search-clear absolute right-2.5 top-1/2 -translate-y-1/2"
                  >
                    <Glyph icon={X} size={14} />
                  </button>
                ) : (
                  <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-[#e4e1d8] bg-[#faf8f3] px-1.5 py-0.5 font-mono text-[10px] text-neutral-400 sm:inline-block">
                    /
                  </kbd>
                )}
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                {inbox && (
                  <p className="hidden text-[11px] leading-5 text-neutral-500 sm:block sm:text-right">
                    {totals.all} {totals.all === 1 ? "email" : "emails"} · {totals.scheduled} scheduled · {totals.sent} follow-up{totals.sent === 1 ? "" : "s"} sent · {totals.replied} replied{totals.bounced > 0 ? ` · ${totals.bounced} bounced` : ""}
                  </p>
                )}
                {(filter !== "all" || query.trim()) && (
                  <button
                    type="button"
                    onClick={() => { setQuery(""); setFilter("all"); }}
                    className="btn-ghost btn-xs !min-h-8 !px-2.5 text-[11px]"
                  >
                    <Glyph icon={X} size={11} /> Reset
                  </button>
                )}
              </div>
            </div>

            <div className="followup-filter-pills mt-2 flex gap-2 overflow-x-auto pb-0.5 max-sm:-mx-1 max-sm:px-1" role="tablist" aria-label="Filter follow-ups">
              {filterDefinitions.map((item) => {
                const count = item.key === "all"
                  ? totals.all
                  : item.key === "needs_follow_up"
                    ? totals.needsFollowUp
                    : item.key === "scheduled"
                      ? totals.scheduled
                      : item.key === "sent"
                        ? totals.sent
                      : item.key === "replied"
                        ? totals.replied
                        : item.key === "bounced"
                          ? totals.bounced
                          : totals.cancelled;
                const active = filter === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(item.key)}
                    className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-xs font-semibold transition max-sm:min-h-8 max-sm:px-3 max-sm:text-[11.5px] ${
                      active
                        ? "border-[#17150f] bg-[#17150f] text-white"
                        : "border-[#dcd5c8] bg-white text-neutral-600 hover:border-[#26a665] hover:text-neutral-900"
                    }`}
                  >
                    {item.label}
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${active ? "bg-white/15 text-white/80" : "bg-neutral-100 text-neutral-500"}`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {loadingInbox && !inbox ? (
            <div className="mt-5 grid gap-3">
              {[0, 1, 2].map((item) => (
                <div key={item} className="animate-pulse rounded-2xl border border-neutral-200 bg-white p-5">
                  <div className="flex items-center gap-3">
                    <div className="size-10 rounded-xl bg-neutral-100" />
                    <div className="flex-1">
                      <div className="h-4 w-1/3 rounded bg-neutral-100" />
                      <div className="mt-2 h-3 w-1/2 rounded bg-neutral-100" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : inbox && conversations.length === 0 ? (
            <div className="empty-state mt-5">
              <span className="empty-icon" aria-hidden="true">
                <Glyph icon={Inbox} size={22} />
              </span>
              <h2 className="empty-title">No sent emails yet</h2>
              <p className="empty-copy">
                Send your first email from a company page or campaign. It will appear here with its follow-up status and replies in one thread.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2 max-sm:flex-col max-sm:items-stretch">
                <button type="button" onClick={() => navigate("/companies")} className="btn-primary btn-sm max-sm:w-full max-sm:justify-center">
                  Open companies
                </button>
                <button type="button" onClick={() => navigate("/campaigns/create")} className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center">
                  Start a campaign
                </button>
              </div>
            </div>
          ) : (
            <div id="followup-conversations" ref={inboxRef} className="fu-pane mt-4">
              <div className="fu-pane-grid">
                <div className={`fu-list-pane border-[#eeebe4] lg:border-r ${selectedId ? "hidden lg:flex" : "flex"}`}>
                  <div className="fu-list-header">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">Conversations</p>
                      <p className="mt-0.5 text-[11px] text-neutral-500">
                        {filtered.length} {filtered.length === 1 ? "email" : "emails"} shown
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e7e2d8] bg-white px-2.5 py-1 text-[10px] font-medium tabular-nums text-neutral-500">
                      {loadingInbox && <Glyph icon={RefreshCw} size={10} className="animate-spin text-[#26a665]" />}
                      {loadingInbox ? "Refreshing…" : `${totals.all} total`}
                    </span>
                  </div>
                  {filtered.length === 0 ? (
                    <div className="px-5 py-12 text-center">
                      <span className="mx-auto grid size-11 place-items-center rounded-xl bg-[#f1efe8] text-neutral-500" aria-hidden="true">
                        <Glyph icon={Search} size={18} />
                      </span>
                      <p className="mt-3 text-sm font-semibold text-neutral-800">No matching emails</p>
                      <p className="mt-1 text-xs leading-5 text-neutral-500">
                        Try another search, or clear the filter to see all sent emails.
                      </p>
                      <button
                        type="button"
                        onClick={() => { setQuery(""); setFilter("all"); }}
                        className="btn-ghost btn-sm mt-4"
                      >
                        Clear filters
                      </button>
                    </div>
                  ) : (
                    <ul className="fu-list" aria-label="Follow-up conversations">
                      {filtered.map((conversation) => (
                        <li key={conversation.id}>
                          <ConversationRow
                            conversation={conversation}
                            selected={conversation.id === selectedId}
                            onSelect={() => setSelectedId(conversation.id)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className={`fu-thread-pane min-w-0 ${selectedId ? "flex" : "hidden lg:flex"}`}>
                  {!selectedId ? (
                    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto bg-[#fdfcfa] px-6 py-8 text-center">
                      <span className="grid size-16 place-items-center rounded-2xl bg-[#e1f6eb] text-[#26a16e] ring-1 ring-inset ring-[#b1eecd]" aria-hidden="true">
                        <Glyph icon={Mail} size={26} />
                      </span>
                      <h2 className="mt-4 font-display text-xl font-semibold tracking-[-0.02em] text-neutral-900">
                        Pick a conversation
                      </h2>
                      <p className="mt-1.5 max-w-sm text-sm leading-6 text-neutral-500">
                        Each email stays in one thread — from the original send to any follow-up and reply.
                      </p>
                      <div className="mt-5 grid w-full max-w-xs gap-2 text-left">
                        {[
                          { label: "Original email", note: "What you sent, with attachment details", icon: Send },
                          { label: "Follow-up status", note: "Scheduled, sent, cancelled or bounced", icon: CalendarClock },
                          { label: "Replies & reply", note: "Read their reply and respond in-thread", icon: Reply }
                        ].map((step) => (
                          <span
                            key={step.label}
                            className="flex items-center gap-2.5 rounded-xl border border-[#e7e2d8] bg-white px-3 py-2.5"
                          >
                            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[#eef8f2] text-[#176347]" aria-hidden="true">
                              <Glyph icon={step.icon} size={13} />
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[11.5px] font-semibold text-neutral-800">{step.label}</span>
                              <span className="block text-[10.5px] leading-4 text-neutral-500">{step.note}</span>
                            </span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : threadError && !activeThread ? (
                    <div className="p-6">
                      <div className="alert alert-error" role="alert">
                        <p>{threadError}</p>
                        <button type="button" onClick={() => void loadThread(selectedId)} className="btn-ghost btn-sm !min-h-8 shrink-0">
                          Retry
                        </button>
                      </div>
                    </div>
                  ) : !activeThread || !activeConversation ? (
                    <div className="animate-pulse space-y-4 overflow-y-auto p-5 sm:p-6">
                      <div className="h-5 w-2/3 rounded bg-neutral-100" />
                      <div className="h-3 w-1/3 rounded bg-neutral-100" />
                      <div className="h-32 rounded-2xl bg-neutral-100" />
                      <div className="h-24 rounded-2xl bg-neutral-100" />
                    </div>
                  ) : (
                    <div className="fu-thread">
                      <div className="shrink-0 border-b border-[#eeebe4] bg-white px-4 py-4 sm:px-6">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() => setSelectedId(null)}
                              aria-label="Back to conversations"
                              className="btn-ghost btn-sm !min-h-9 !px-2.5 lg:hidden"
                            >
                              <Glyph icon={ArrowLeft} size={15} />
                            </button>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h2 className="min-w-0 font-display text-[21px] font-semibold leading-tight tracking-[-0.03em] text-[#17150f] [overflow-wrap:anywhere] sm:text-[24px]">
                                  {activeConversation.subject}
                                </h2>
                                <InboxStatusPill conversation={activeConversation} />
                              </div>
                              <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-neutral-500">
                                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                                  To {activeConversation.recipientEmail ?? activeConversation.contact.email ?? activeConversation.contact.fullName}
                                </span>
                                <span className="text-neutral-300" aria-hidden="true">·</span>
                                <span className="whitespace-nowrap">Sent {formatDateTime(activeConversation.sentAt)}</span>
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                void loadThread(activeConversation.id);
                                void loadInbox(true);
                              }}
                              disabled={threadLoading}
                              title={threadLoading ? "Refreshing replies…" : "Refresh replies from Gmail"}
                              className="btn-ghost btn-sm !min-h-9 !px-3 disabled:opacity-50"
                            >
                              <Glyph icon={RefreshCw} size={13} className={threadLoading ? "animate-spin" : ""} />
                              <span className="max-sm:sr-only">Refresh replies</span>
                            </button>
                            {activeConversation.gmailThreadId ? (
                              <a
                                href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(activeConversation.gmailThreadId)}`}
                                target="_blank"
                                rel="noreferrer"
                                className="btn-ghost btn-sm !min-h-9 !px-3"
                              >
                                <Glyph icon={ExternalLink} size={13} /> Open in Gmail
                              </a>
                            ) : (
                              <button
                                type="button"
                                disabled
                                title="This email isn't linked to a Gmail thread yet"
                                className="btn-ghost btn-sm !min-h-9 !px-3"
                              >
                                <Glyph icon={ExternalLink} size={13} /> Open in Gmail
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-[#eeebe3] bg-[#fcf9f4] px-3 py-2.5 text-[11px] text-neutral-600">
                          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 max-sm:w-full">
                            {activeConversation.company ? (
                              <CompanyLogo
                                name={activeConversation.company.name}
                                website={activeConversation.company.website}
                                size="xs"
                              />
                            ) : (
                              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[#e4f8ed] text-[10px] font-bold text-[#176347]">
                                {initialsOf(activeConversation.contact.fullName)}
                              </span>
                            )}
                            <span className="break-words font-semibold text-neutral-800">{activeConversation.contact.fullName}</span>
                            {activeConversation.contact.position && (
                              <span className="break-words text-neutral-500">· {activeConversation.contact.position}</span>
                            )}
                          </span>
                          {activeConversation.company && (
                            <span className="inline-flex min-w-0 items-start gap-1.5 max-sm:w-full">
                              <Glyph icon={Building2} size={12} className="mt-0.5 shrink-0" />
                              <span className="min-w-0 break-words">
                                {activeConversation.company.name}
                                {activeConversation.company.industry ? ` · ${activeConversation.company.industry}` : ""}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 border-b border-[#eeebe4] bg-[#fcf9f4] px-4 py-3 sm:px-6">
                        <FollowUpStatusBanner
                          conversation={activeConversation}
                          accountConnected={accountConnected}
                          canReply={canReplyNow}
                          busy={bannerBusy}
                          onWrite={() => openComposer(activeConversation)}
                          onReply={() => openReplyComposer(activeConversation)}
                          onCancel={() => {
                            if (!activeConversation.followUp) return;
                            setConfirmAction({
                              type: "cancel",
                              followUpId: activeConversation.followUp.id,
                              contactName: activeConversation.contact.fullName,
                              companyName: activeConversation.company?.name ?? null
                            });
                          }}
                          onSendNow={() => {
                            if (!activeConversation.followUp) return;
                            setConfirmAction({
                              type: "send_now",
                              source: "banner",
                              contactName: activeConversation.contact.fullName,
                              recipientEmail: activeConversation.recipientEmail
                                || activeConversation.contact.email
                                || "",
                              subject: activeConversation.followUp.subject || `Re: ${activeConversation.subject}`,
                              body: activeConversation.followUp.body ?? ""
                            });
                          }}
                          onConnectGmail={() => navigate("/settings")}
                        />
                      </div>

                      <div className="fu-thread-scroll bg-[#fefdfb] px-4 py-4 sm:px-6">
                        <div className="mb-3 flex items-center justify-between gap-2">
                          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">Thread</p>
                          <span className="text-[11px] tabular-nums text-neutral-400">
                            {activeThread.timeline.length} {activeThread.timeline.length === 1 ? "message" : "messages"}
                            {activeThread.replies.length > 0 ? ` · ${activeThread.replies.length} ${activeThread.replies.length === 1 ? "reply" : "replies"}` : ""}
                          </span>
                        </div>

                        <div className="fu-timeline">
                          {activeThread.timeline.map((item) => (
                            <div
                              key={`${item.type}-${item.id}`}
                              className="fu-timeline-item space-y-3"
                              data-tone={
                                item.type === "bounce"
                                  ? "bounce"
                                  : item.type === "reply"
                                    ? "reply"
                                    : undefined
                              }
                            >
                              <MessageCard
                                item={item}
                                conversation={activeConversation}
                                onReply={
                                  item.type === "reply"
                                  && item.direction === "in"
                                  && accountConnected
                                  && activeThread.replies.length > 0
                                    ? () => openReplyComposer(activeConversation)
                                    : undefined
                                }
                              />
                              {item.type === "original"
                                && activeConversation.followUp
                                && activeConversation.followUp.status !== "SENT" && (
                                  <PlannedFollowUpCard
                                    followUp={activeConversation.followUp}
                                    replied={activeConversation.replied}
                                    bounced={activeConversation.bounced}
                                  />
                                )}
                            </div>
                          ))}
                        </div>

                        {activeThread.gmailError && (
                          <div className="alert alert-warning mt-4" role="status">
                            <div>
                              <p className="font-semibold">Replies could not be loaded from Gmail</p>
                              <p className="mt-0.5 text-xs leading-5">{activeThread.gmailError}</p>
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-2">
                              {!accountConnected ? (
                                <button type="button" onClick={() => navigate("/settings")} className="btn-ghost btn-sm !min-h-8">
                                  Open Settings
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void loadThread(activeConversation.id)}
                                  disabled={threadLoading}
                                  className="btn-ghost btn-sm !min-h-8 disabled:opacity-50"
                                >
                                  Retry
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {!activeThread.gmailError && activeThread.replies.length === 0 && (
                          <div className="mt-4 flex items-start justify-center gap-2 rounded-2xl border border-dashed border-[#dfd9cc] bg-[#fcf9f4] px-4 py-3.5 text-center text-[11.5px] leading-5 text-neutral-500">
                            <Glyph icon={activeConversation.bounced ? Ban : Reply} size={14} className="mt-0.5 shrink-0" />
                            <span>
                              {activeConversation.bounced
                                ? "This recipient's address bounced — no reply was received and this address is blocked from future sends."
                                : activeConversation.replied
                                  ? "Reply marked as received — refresh replies or open this thread in Gmail to read it."
                                  : `No reply yet — replies from ${activeConversation.contact.fullName} will appear here automatically.`}
                            </span>
                          </div>
                        )}

                        {activeConversation.replied && canReplyNow && (
                          <div className="fu-action-box fu-action-box--replied mt-5">
                            <div className="flex flex-wrap items-center justify-between gap-4">
                              <div className="flex min-w-0 items-start gap-3">
                                <span className="fu-action-icon !size-9" aria-hidden="true">
                                  <Glyph icon={CornerUpLeft} size={16} />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-[13px] font-semibold text-[#17150f]">
                                    {repliedAfterLatest
                                      ? `Reply again to ${firstNameOf(activeConversation.contact.fullName)}`
                                      : `Reply to ${firstNameOf(activeConversation.contact.fullName)}`}
                                  </p>
                                  <p className="mt-0.5 text-[11.5px] leading-5 text-neutral-600">
                                    Continue in the same Gmail thread. Your reply goes out from {inbox?.emailAccount.email ?? "your Gmail"} with your signature added automatically.
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => openReplyComposer(activeConversation)}
                                className="btn-primary btn-sm !min-h-9 !px-3.5 max-sm:w-full max-sm:justify-center"
                              >
                                <Glyph icon={Reply} size={13} /> {repliedAfterLatest ? "Reply again" : "Reply"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </main>

      <FullscreenModal
        open={Boolean(composer)}
        onClose={() => {
          if (!composer?.saving) setComposer(null);
        }}
        eyebrow={composer?.editing ? "EDIT FOLLOW-UP" : "WRITE FOLLOW-UP"}
        title={composer?.editing ? "Adjust your follow-up" : "Follow up on this email"}
        subtitle={
          composer
            ? `${composer.conversation.contact.fullName}${composer.conversation.company ? ` · ${composer.conversation.company.name}` : ""} · ${composer.conversation.subject}`
            : undefined
        }
        footer={
          composer ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
              <p className="text-[11px] leading-5 text-neutral-500">
                One follow-up per email · auto-cancels if they reply first
              </p>
              <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
                <button
                  type="button"
                  onClick={() => setComposer(null)}
                  disabled={composer.saving !== null}
                  className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={requestComposerSendNow}
                  disabled={composer.saving !== null || composer.loadingDraft}
                  className="btn-secondary btn-sm max-sm:flex-1 max-sm:justify-center disabled:opacity-50"
                >
                  <Glyph icon={Send} size={13} /> {composer.saving === "send_now" ? "Sending…" : "Send now"}
                </button>
                <button
                  type="button"
                  onClick={() => void performComposerAction("schedule")}
                  disabled={composer.saving !== null || composer.loadingDraft}
                  className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center disabled:opacity-50"
                >
                  <Glyph icon={CalendarClock} size={14} />
                  {composer.saving === "schedule"
                    ? "Saving…"
                    : composer.editing
                      ? "Save follow-up"
                      : "Schedule follow-up"}
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {composer && (
          <div className="grid gap-5">
            <div className="rounded-xl border border-neutral-200 bg-[#fcf9f4] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400">
                  Following up on
                </p>
                <span className="text-[11px] text-neutral-400">{formatDateTime(composer.conversation.sentAt)}</span>
              </div>
              <p className="mt-1.5 break-words text-sm font-semibold text-neutral-800 [overflow-wrap:anywhere]">
                {composer.conversation.subject}
              </p>
              <p className="mt-1 line-clamp-3 text-xs leading-5 text-neutral-500 [overflow-wrap:anywhere]">
                {composer.conversation.snippet}
              </p>
            </div>

            {(composer.draftError || composer.formError) && (
              <div className="alert alert-error" role="alert">
                <p>{composer.formError || composer.draftError}</p>
              </div>
            )}

            {composer.loadingDraft || composer.regenerating ? (
              <WritingSheet
                title={composer.regenerating ? "Rewriting your follow-up" : "Writing a short follow-up"}
                subtitle={`For ${composer.conversation.contact.fullName}${composer.conversation.company?.name ? ` at ${composer.conversation.company.name}` : ""} — plain, human and under 50 words.`}
                lines={composer.regenerating
                  ? ["Re-reading your original email…", "Changing the angle and wording…", "Trimming it to a short check-in…"]
                  : ["Reading your original email…", "Keeping it short and hand-typed…", "Removing links and re-pitching…"]}
                scribbleLines={5}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs leading-5 text-neutral-500">
                    Plain hand-typed check-in · 25–45 words ideal · no resume, links or re-pitch.
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadDraftIntoComposer(composer.conversation.id, true)}
                    disabled={composer.regenerating || composer.saving !== null || composerReveal.active}
                    className="btn-ghost btn-sm !min-h-8 !px-2.5 text-xs disabled:opacity-50"
                  >
                    <Glyph icon={Sparkles} size={12} className={composer.regenerating ? "animate-pulse" : ""} />
                    {composer.regenerating ? "Rewriting…" : "Rewrite with AI"}
                  </button>
                </div>

                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-neutral-700">Subject</span>
                  <input
                    value={composer.subject}
                    onChange={(event) => setComposer({
                      ...composer,
                      subject: event.target.value,
                      formError: ""
                    })}
                    disabled={composer.saving !== null || composerReveal.active}
                    maxLength={200}
                    placeholder="Re: your original subject"
                    className="field-input"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-neutral-700">
                    <span>Follow-up message</span>
                    <span
                      aria-live="polite"
                      className={`text-[11px] font-medium tabular-nums ${
                        composerBodyStats.words > 50 || composerBodyStats.sentences > 3
                          ? "text-[#912718]"
                          : "text-neutral-400"
                      }`}
                    >
                      {composerBodyStats.words} words · {composerBodyStats.sentences} {composerBodyStats.sentences === 1 ? "sentence" : "sentences"}
                    </span>
                  </span>
                  <textarea
                    value={composerReveal.active ? composerBodyStream.displayed : composer.body}
                    onChange={(event) => setComposer({
                      ...composer,
                      body: event.target.value,
                      formError: ""
                    })}
                    disabled={composer.saving !== null || composerReveal.active}
                    aria-busy={composerReveal.active}
                    rows={7}
                    maxLength={4000}
                    placeholder={"Hi there,\n\nJust checking if you had a chance to see my note…"}
                    className="field-input resize-y"
                  />
                  <span className="mt-1.5 block text-[11px] leading-5 text-neutral-400">
                    Max 50 words and 3 sentences. Links and resume/CV mentions are removed automatically. Must differ from the original email.
                  </span>
                </label>

                <div className="rounded-2xl border border-[#e9e4da] bg-[#fcf9f4] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-neutral-700">When should it send?</p>
                    <span className="text-[10.5px] text-neutral-400">Auto-cancels if they reply first</span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {[2, 4, 7].map((days) => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => setComposer({ ...composer, days, formError: "" })}
                        disabled={composer.saving !== null}
                        aria-pressed={composer.days === days}
                        className={`inline-flex min-h-9 items-center rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition ${
                          composer.days === days
                            ? "border-[#176347] bg-[#176347] text-white"
                            : "border-[#dedad0] bg-white text-neutral-600 hover:border-[#26a665] hover:text-neutral-900"
                        } disabled:opacity-50`}
                      >
                        In {days} days
                      </button>
                    ))}
                    <label className="inline-flex items-center gap-2 rounded-xl border border-[#dedad0] bg-white px-2.5 py-1 text-xs text-neutral-600">
                      <span className="whitespace-nowrap">Custom</span>
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={composer.days}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          setComposer({
                            ...composer,
                            days: Number.isFinite(next) ? Math.min(30, Math.max(1, Math.round(next))) : 1,
                            formError: ""
                          });
                        }}
                        disabled={composer.saving !== null}
                        className="field-input !min-h-8 !w-16 !rounded-lg !border-0 !bg-transparent !py-0 text-center text-xs !shadow-none"
                        aria-label="Days before follow-up sends"
                      />
                      <span className="whitespace-nowrap">days</span>
                    </label>
                  </div>
                  <p className="mt-2.5 flex items-start gap-1.5 border-t border-[#e9e4da] pt-2.5 text-[11px] leading-5 text-neutral-500">
                    <Glyph icon={CalendarClock} size={13} className="mt-0.5 shrink-0 text-[#176347]" />
                    <span>
                      Planned send: <strong className="font-semibold text-neutral-700">{selectedDateTime ? formatDateTime(selectedDateTime) : "—"}</strong>
                      {selectedDateTime ? ` (${relativeFuture(selectedDateTime)})` : ""}. Auto-cancels if they reply before then.
                    </span>
                  </p>
                </div>
              </>
            )}
          </div>
        )}
      </FullscreenModal>

      <FullscreenModal
        open={Boolean(replyComposer)}
        onClose={() => {
          if (!replyComposer?.sending) setReplyComposer(null);
        }}
        eyebrow="REPLY IN THREAD"
        title={replyComposer ? `Reply to ${replyComposer.conversation.contact.fullName}` : "Reply"}
        subtitle={
          replyComposer
            ? [
                replyComposer.conversation.company?.name,
                replyComposer.latestReply ? `Their reply · ${formatDateTime(replyComposer.latestReply.receivedAt)}` : null
              ].filter(Boolean).join(" · ") || undefined
            : undefined
        }
        footer={
          replyComposer ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
              <p className="text-[11px] leading-5 text-neutral-500">
                Same Gmail thread · your signature is added automatically
              </p>
              <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
                <button
                  type="button"
                  onClick={() => setReplyComposer(null)}
                  disabled={replyComposer.sending}
                  className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={requestReplySend}
                  disabled={replyComposer.sending || replyComposer.loadingDraft}
                  className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center disabled:opacity-50"
                >
                  <Glyph icon={Send} size={13} />
                  {replyComposer.sending ? "Sending…" : "Send reply"}
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {replyComposer && (
          <div className="grid gap-5">
            {replyComposer.latestReply ? (
              <div className="rounded-2xl border border-[#f7b5a8] border-l-[3px] border-l-[#f55b43] bg-[#fffaf4] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#fff2ea] text-[10px] font-bold text-[#912718]">
                      {initialsOf(replyComposer.latestReply.fromName || replyComposer.conversation.contact.fullName)}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-neutral-900">
                        {replyComposer.latestReply.fromName || replyComposer.conversation.contact.fullName}
                      </p>
                      <p className="break-words text-[11px] text-neutral-500 [overflow-wrap:anywhere]">
                        {replyComposer.latestReply.from}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 text-[10px] tabular-nums text-neutral-400">
                    {formatDateTime(replyComposer.latestReply.receivedAt)}
                  </span>
                </div>
                <p className="mt-3 break-words text-[11px] font-semibold text-neutral-600 [overflow-wrap:anywhere]">
                  {replyComposer.latestReply.subject}
                </p>
                <p className="mt-1 max-h-44 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-6 text-neutral-700 [overflow-wrap:anywhere]">
                  {replyComposer.latestReply.body}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-[#e8e2d6] bg-[#fcf9f4] p-4 text-xs leading-5 text-neutral-500">
                We couldn't load the reply body from Gmail yet. You can still write a reply below.
              </div>
            )}

            {replyComposer.draftError && !replyComposer.formError && (
              <div className="alert alert-warning" role="status">
                <p>{replyComposer.draftError}</p>
              </div>
            )}
            {replyComposer.formError && (
              <div className="alert alert-error" role="alert">
                <p>{replyComposer.formError}</p>
              </div>
            )}

            {replyComposer.loadingDraft || replyComposer.regenerating ? (
              <WritingSheet
                title={replyComposer.regenerating ? "Rewriting your reply" : "Drafting a reply"}
                subtitle={`Answering ${replyComposer.conversation.contact.fullName} from their message and your background.`}
                lines={replyComposer.regenerating
                  ? ["Reading their reply again…", "Reworking the answer and tone…", "Keeping it concise and human…"]
                  : ["Reading their reply…", "Matching your background and experience…", "Writing a clear, natural response…"]}
                scribbleLines={6}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs leading-5 text-neutral-500">
                    Hand-typed reply · edit anything before sending · no attachments added.
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadReplyDraftIntoComposer(
                      replyComposer.conversation.id,
                      replyComposer.subject,
                      true
                    )}
                    disabled={replyComposer.regenerating || replyComposer.sending || replyReveal.active}
                    className="btn-ghost btn-sm !min-h-8 !px-2.5 text-xs disabled:opacity-50"
                  >
                    <Glyph icon={Sparkles} size={12} className={replyComposer.regenerating ? "animate-pulse" : ""} />
                    {replyComposer.regenerating ? "Rewriting…" : "Rewrite with AI"}
                  </button>
                </div>

                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-neutral-700">Subject</span>
                  <input
                    value={replyComposer.subject}
                    onChange={(event) => setReplyComposer({
                      ...replyComposer,
                      subject: event.target.value,
                      formError: ""
                    })}
                    disabled={replyComposer.sending || replyReveal.active}
                    maxLength={200}
                    placeholder="Re: their reply"
                    className="field-input"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-neutral-700">
                    <span>Reply message</span>
                    <span aria-live="polite" className="text-[11px] font-medium tabular-nums text-neutral-400">
                      {replyBodyWords} {replyBodyWords === 1 ? "word" : "words"}
                    </span>
                  </span>
                  <textarea
                    value={replyReveal.active ? replyBodyStream.displayed : replyComposer.body}
                    onChange={(event) => setReplyComposer({
                      ...replyComposer,
                      body: event.target.value,
                      formError: ""
                    })}
                    disabled={replyComposer.sending || replyReveal.active}
                    aria-busy={replyReveal.active}
                    rows={9}
                    maxLength={8000}
                    placeholder="Hi there, thank you for getting back to me…"
                    className="field-input resize-y"
                  />
                  <span className="mt-1.5 block text-[11px] leading-5 text-neutral-400">
                    Write naturally — answer their question or acknowledge the next step. Don't promise anything you can't do.
                  </span>
                </label>

                <div className="flex items-start gap-2.5 rounded-2xl border border-[#d8efe0] bg-[#f2fbf6] px-4 py-3 text-[11.5px] leading-5 text-[#2f4b3d]">
                  <Glyph icon={ShieldCheck} size={15} className="mt-0.5 shrink-0 text-[#176347]" />
                  <span>
                    Goes to <strong className="font-semibold text-[#176347]">{replyComposer.latestReply?.from || replyComposer.conversation.recipientEmail || "the same thread"}</strong> in the same Gmail thread. Your full signature — name, current role, email, phone and links — is appended automatically.
                  </span>
                </div>
              </>
            )}
          </div>
        )}
      </FullscreenModal>

      <SendEmailDialog
        open={confirmAction?.type === "send_now" || confirmAction?.type === "reply"}
        title={
          confirmAction?.type === "send_now"
            ? "Send this follow-up now?"
            : "Send this reply?"
        }
        description={
          confirmAction?.type === "send_now"
            ? "Review the subject and message one last time before it leaves."
            : "Review the recipient, subject and reply before it leaves."
        }
        recipients={
          confirmAction?.type === "send_now" || confirmAction?.type === "reply"
            ? [
                confirmAction.recipientEmail
                  ? `${confirmAction.contactName} <${confirmAction.recipientEmail}>`
                  : confirmAction.contactName
              ]
            : []
        }
        subject={
          confirmAction?.type === "send_now" || confirmAction?.type === "reply"
            ? confirmAction.subject
            : ""
        }
        body={
          confirmAction?.type === "send_now" || confirmAction?.type === "reply"
            ? confirmAction.body
            : ""
        }
        senderEmail={inbox?.emailAccount.email ?? null}
        resumeAttached={false}
        followUpNote={
          confirmAction?.type === "send_now"
            ? "Sent immediately. Skipped if they already replied."
            : "Sent in the same Gmail thread with your signature added automatically."
        }
        confirmLabel={confirmAction?.type === "reply" ? "Send reply" : "Send now"}
        cancelLabel={confirmAction?.type === "reply" ? "Keep editing" : "Not yet"}
        busyLabel="Sending…"
        busy={confirmBusy}
        onConfirm={() => {
          if (confirmAction?.type === "reply") void performReplySend();
          else if (confirmAction?.type === "send_now") {
            if (confirmAction.source === "composer") void performComposerAction("send_now");
            else void performBannerSendNow();
          }
        }}
        onCancel={() => {
          if (confirmBusy) return;
          setConfirmAction(null);
        }}
      />

      <ConfirmDialog
        open={confirmAction?.type === "cancel"}
        tone="danger"
        title="Cancel this follow-up?"
        description={
          confirmAction?.type === "cancel"
            ? `It won't be sent to ${confirmAction.contactName}${confirmAction.companyName ? ` at ${confirmAction.companyName}` : ""}. You can schedule a new follow-up later.`
            : undefined
        }
        confirmLabel="Cancel follow-up"
        cancelLabel="Keep it"
        busyLabel="Cancelling…"
        busy={confirmBusy}
        onConfirm={() => void performBannerCancel()}
        onCancel={() => {
          if (confirmBusy) return;
          setConfirmAction(null);
        }}
      />
    </>
  );
}
