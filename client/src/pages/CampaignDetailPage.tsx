import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getCampaign,
  startCampaign,
  pauseCampaign,
  deleteCampaign,
  saveRecipientMessage,
  generateRecipientMessage,
  type Campaign,
  type CampaignMessage,
  type CampaignStats
} from '../lib/campaigns-api';
import { toast } from '../lib/feedback.js';
import { setPrimaryEmail } from '../lib/contacts-api.js';
import { emailsOf } from '../lib/contact-emails.js';
import { Glyph } from '../components/Glyph.js';
import { CompanyLogo } from '../components/CompanyLogo.js';
import { FullscreenModal } from '../components/FullscreenModal.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { SendEmailDialog } from '../components/SendEmailDialog.js';
import { SendingOverlay } from '../components/SendingOverlay.js';
import { WritingSheet } from '../components/StreamingText.js';
import { useWordStream } from '../hooks/useWordStream.js';
import { RECIPIENT_PERSONA_OPTIONS, personaInfoFor } from '../lib/recipient-personas.js';
import {
  ArrowLeft,
  Clock,
  Inbox,
  Mail,
  Pause,
  Paperclip,
  Play,
  Save,
  Sparkles,
  Trash2,
  Users
} from 'lucide-react';
import { ArrowRight } from '../components/Icons.js';

const statusColors: Record<string, string> = {
  DRAFT: 'bg-neutral-100 text-neutral-700 ring-neutral-200',
  SCHEDULED: 'bg-sky-50 text-sky-800 ring-sky-200',
  RUNNING: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  PAUSED: 'bg-amber-50 text-amber-800 ring-amber-200',
  COMPLETED: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  CANCELLED: 'bg-neutral-100 text-neutral-500 ring-neutral-200',
  PENDING: 'bg-neutral-100 text-neutral-600 ring-neutral-200',
  SENDING: 'bg-sky-50 text-sky-800 ring-sky-200',
  SENT: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  FAILED: 'bg-rose-50 text-rose-800 ring-rose-200',
  REPLIED: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  BOUNCED: 'bg-rose-50 text-rose-800 ring-rose-200',
  OPENED: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  SKIPPED: 'bg-neutral-100 text-neutral-500 ring-neutral-200'
};

const statusDots: Record<string, string> = {
  DRAFT: 'bg-neutral-400',
  SCHEDULED: 'bg-sky-500',
  RUNNING: 'bg-emerald-500',
  PAUSED: 'bg-amber-500',
  COMPLETED: 'bg-indigo-500',
  CANCELLED: 'bg-neutral-300'
};

type Recipient = NonNullable<Campaign['contacts']>[number];

function firstNameOf(fullName: string) {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

function resolveTemplate(template: string, recipient: Recipient, campaign: Campaign) {
  const contact = recipient.contact;
  const company = contact.companyLead ?? campaign.company ?? null;
  const values: Record<string, string> = {
    firstName: firstNameOf(contact.fullName),
    lastName: contact.fullName.trim().split(/\s+/).slice(1).join(' '),
    fullName: contact.fullName,
    position: contact.position ?? '',
    email: contact.email ?? '',
    companyName: company?.name ?? '',
    companyWebsite: company?.website ?? '',
    companyIndustry: company?.industry ?? '',
    companyLocation: company?.location ?? ''
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => values[key] ?? '');
}

function latestMessageFor(
  messages: CampaignMessage[] | undefined,
  contactId: string
): CampaignMessage | null {
  if (!messages) return null;
  const candidates = messages.filter(
    (message) => message.contactId === contactId && message.status !== 'FAILED'
  );
  if (candidates.length === 0) return null;

  const timeOf = (message: CampaignMessage) => {
    const value = message.sentAt ?? message.updatedAt ?? message.createdAt;
    const time = value ? new Date(value).getTime() : 0;
    return Number.isNaN(time) ? 0 : time;
  };
  return candidates.slice().sort((a, b) => timeOf(b) - timeOf(a))[0] ?? null;
}

function formatDate(value: string | null | undefined, withTime = false) {
  if (!value) return '';
  return new Date(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {})
  });
}

export default function CampaignDetailPage({
  campaignId,
  navigate
}: {
  campaignId: string;
  navigate: (path: string) => void;
}) {
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [stats, setStats] = useState<CampaignStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [startBusy, setStartBusy] = useState(false);
  const [primaryEmailBusy, setPrimaryEmailBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [confirmAction, setConfirmAction] = useState<'start' | 'delete' | null>(null);

  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [draftSubject, setDraftSubject] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftFollowUp, setDraftFollowUp] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<Date | null>(null);
  const lastSavedCampaignSig = useRef("");
  const [writingEmail, setWritingEmail] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [recipientPersonaOverride, setRecipientPersonaOverride] = useState('');
  const [draftReveal, setDraftReveal] = useState({ key: 0, active: false });
  const draftBodyStream = useWordStream(draftBody, {
    enabled: draftReveal.active,
    resetKey: draftReveal.key,
    msPerWord: 9,
    minMsPerWord: 5,
    maxDurationMs: 2400,
    onComplete: () => setDraftReveal((current) => ({ ...current, active: false }))
  });
  const draftSubjectStream = useWordStream(draftSubject, {
    enabled: draftReveal.active,
    resetKey: draftReveal.key,
    msPerWord: 16,
    minMsPerWord: 8,
    maxDurationMs: 900
  });
  const recipientPersona = recipient
    ? personaInfoFor(recipient.contact.position, recipientPersonaOverride, null)
    : null;

  useEffect(() => {
    if (campaignId) void loadCampaign();
  }, [campaignId]);

  async function loadCampaign() {
    if (!campaignId) return;
    setLoadError('');
    try {
      const result = await getCampaign(campaignId);
      setCampaign(result.campaign);
      setStats(result.stats);
    } catch (error) {
      setCampaign(null);
      const status = (error as { status?: number }).status;
      // A real 404 is a missing campaign, not an outage: show the calm
      // not-found state instead of a retry loop that can never succeed.
      setLoadError(status === 404 ? '' : error instanceof Error ? error.message : 'Could not load this campaign.');
    } finally {
      setLoading(false);
    }
  }

  async function handleStart() {
    if (!campaignId || !campaign) return;
    setConfirmAction(null);
    setActionLoading(true);
    setStartBusy(true);
    try {
      const result = await startCampaign(campaignId);
      setCampaign(result.campaign);
      toast.success('Campaign started — emails are sending from your Gmail.');
      await loadCampaign();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to start campaign');
    } finally {
      setStartBusy(false);
      setActionLoading(false);
    }
  }

  async function handlePause() {
    if (!campaignId || !campaign) return;
    setActionLoading(true);
    try {
      const result = await pauseCampaign(campaignId);
      setCampaign(result.campaign);
      toast.success('Campaign paused.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to pause campaign');
    } finally {
      setActionLoading(false);
    }
  }

  async function handleDelete() {
    if (!campaign) return;
    setConfirmAction(null);
    setActionLoading(true);
    try {
      await deleteCampaign(campaignId);
      toast.success('Campaign deleted.');
      navigate('/campaigns');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to delete campaign');
      setActionLoading(false);
    }
  }

  const company = campaign?.company ?? campaign?.contacts?.[0]?.contact.companyLead ?? null;

  function openRecipient(next: Recipient) {
    if (!campaign) return;
    const message = latestMessageFor(campaign.messages, next.contact.id);
    const editable = campaign.status === 'DRAFT' && message?.status !== 'SENT';

    setRecipient(next);
    setEmailError('');
    const initialSubject = message?.subject ?? resolveTemplate(campaign.subject, next, campaign);
    const initialBody = editable
      ? message?.body ?? resolveTemplate(campaign.templateBody, next, campaign)
      : message?.metadata?.renderedBody ?? message?.body ?? resolveTemplate(campaign.templateBody, next, campaign);
    const initialFollowUp =
      (message?.metadata?.followUp as { body?: string } | null | undefined)?.body ??
        message?.followUps?.[0]?.body ??
        (campaign.followUpEnabled ? message?.metadata?.followUp?.body ?? '' : '');
    setRecipientPersonaOverride('');
    setDraftReveal((current) => ({ ...current, active: false }));
    setDraftSubject(initialSubject);
    setDraftBody(initialBody);
    setDraftFollowUp(initialFollowUp);
    // Seed the auto-save signature with the opened values so merely
    // opening a recipient never writes anything back.
    lastSavedCampaignSig.current = [next.contact.id, initialSubject, initialBody, initialFollowUp].join("\u0001");
    setDraftSavedAt(null);
  }

  function applyMessageToCampaign(message: CampaignMessage) {
    setCampaign((current) => {
      if (!current) return current;
      const rest = (current.messages ?? []).filter((entry) => entry.contactId !== message.contactId);
      return { ...current, messages: [message, ...rest] };
    });
  }

  async function changeSendingEmail(email: string) {
    if (!recipient || email === recipient.contact.email || primaryEmailBusy) return;
    const contactId = recipient.contact.id;
    setPrimaryEmailBusy(true);
    setEmailError('');
    try {
      const { contact } = await setPrimaryEmail(contactId, email);
      setCampaign((current) => current ? {
        ...current,
        contacts: current.contacts?.map((item) => item.contact.id === contactId
          ? { ...item, contact: { ...item.contact, email: contact.email, emails: contact.emails ?? [] } }
          : item)
      } : current);
      setRecipient((current) => current?.contact.id === contactId
        ? { ...current, contact: { ...current.contact, email: contact.email, emails: contact.emails ?? [] } }
        : current);
      toast.success(`Sending to ${recipient.contact.fullName} now uses ${email}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not change the sending email.';
      setEmailError(message);
      toast.error(message);
    } finally {
      setPrimaryEmailBusy(false);
    }
  }

  async function saveEmail() {
    if (!campaign || !recipient) return;
    if (!draftSubject.trim() || !draftBody.trim()) {
      setEmailError('Add a subject and message before saving.');
      return;
    }
    setSavingEmail(true);
    setEmailError('');
    try {
      const result = await saveRecipientMessage(campaign.id, recipient.contact.id, {
        subject: draftSubject,
        body: draftBody,
        followUpBody: draftFollowUp
      });
      applyMessageToCampaign(result.message);
      lastSavedCampaignSig.current = [recipient.contact.id, draftSubject, draftBody, draftFollowUp].join("\u0001");
      setDraftSavedAt(new Date());
      toast.success(`Email saved for ${recipient.contact.fullName}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save this email.';
      setEmailError(message);
      toast.error(message);
    } finally {
      setSavingEmail(false);
    }
  }

  async function writeWithAi() {
    if (!campaign || !recipient) return;
    setWritingEmail(true);
    setEmailError('');
    setDraftReveal((current) => ({ ...current, active: false }));
    try {
      const result = await generateRecipientMessage(
        campaign.id,
        recipient.contact.id,
        undefined,
        recipientPersonaOverride || undefined
      );
      setDraftSubject(result.draft.subject);
      setDraftBody(result.draft.body);
      setDraftFollowUp(result.draft.followUpBody ?? '');
      setDraftReveal((current) => ({ key: current.key + 1, active: true }));
      const refreshed = await getCampaign(campaign.id);
      setCampaign(refreshed.campaign);
      setStats(refreshed.stats);
      toast.success(`A fresh email was written for ${recipient.contact.fullName}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not write this email.';
      setEmailError(message);
      toast.error(message);
    } finally {
      setWritingEmail(false);
    }
  }

  const recipients = campaign?.contacts ?? [];
  const recipientMessage = recipient && campaign
    ? latestMessageFor(campaign.messages, recipient.contact.id)
    : null;
  const recipientFollowUp = recipientMessage?.followUps?.[0] ?? null;
  const recipientEditable = Boolean(campaign?.status === 'DRAFT' && recipientMessage?.status !== 'SENT');
  const recipientSent = Boolean(recipientMessage?.sentAt);

  // Auto-save the recipient draft as it is written (debounced, silent) —
  // closing this popup or leaving the page never loses edits. The manual
  // Save button still saves immediately with its confirmation toast.
  useEffect(() => {
    if (!campaign || !recipient || !recipientEditable || writingEmail) return;
    if (!draftSubject.trim() || !draftBody.trim()) return;
    const signature = [recipient.contact.id, draftSubject, draftBody, draftFollowUp].join("\u0001");
    if (signature === lastSavedCampaignSig.current) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await saveRecipientMessage(campaign.id, recipient.contact.id, {
            subject: draftSubject,
            body: draftBody,
            followUpBody: draftFollowUp
          });
          lastSavedCampaignSig.current = signature;
          setDraftSavedAt(new Date());
          applyMessageToCampaign(result.message);
        } catch {
          // Signature stays stale so the next edit retries the save.
        }
      })();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [campaign, recipient, recipientEditable, draftSubject, draftBody, draftFollowUp, writingEmail]);

  const statsList = useMemo(() => {
    if (!stats) return [];
    return [
      { label: 'Total contacts', value: stats.targetCount, tone: 'text-neutral-900' },
      { label: 'Sent', value: stats.sentCount, tone: 'text-indigo-700' },
      { label: 'Bounced', value: stats.bounceCount, tone: 'text-rose-700' },
      { label: 'Replies', value: stats.replyCount, tone: 'text-emerald-700' },
      {
        label: 'Reply rate',
        value: stats.targetCount > 0
          ? Math.round((stats.replyCount / stats.targetCount) * 100) + '%'
          : '0%',
        tone: 'text-sky-700'
      }
    ];
  }, [stats]);

  if (loading) {
    return (
      <main className="workspace-ui app-aurora min-h-screen pb-24 sm:pb-0">
        <div className="mx-auto grid max-w-6xl gap-4 px-4 py-10 sm:px-6">
          <div className="h-8 w-56 animate-pulse rounded-lg bg-neutral-200" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[0, 1, 2, 3, 4].map((item) => (
              <div key={item} className="h-24 animate-pulse rounded-2xl border border-neutral-200 bg-white" />
            ))}
          </div>
        </div>
      </main>
    );
  }

  if (!campaign) {
    return (
      <main className="workspace-ui app-aurora min-h-screen pb-24 sm:pb-0">
        <div className="mx-auto max-w-2xl px-6 py-24 text-center">
          <div className="mx-auto mb-4 grid size-20 place-items-center rounded-full bg-neutral-100">
            <span className="grid size-14 place-items-center rounded-full bg-neutral-100 text-neutral-500" aria-hidden="true">
              <Glyph icon={Mail} size={26} />
            </span>
          </div>
          <h1 className="font-display text-3xl font-semibold tracking-[-.045em] text-neutral-900">
            {loadError ? 'Campaign unavailable' : 'Campaign not found'}
          </h1>
          <p className="mx-auto mt-2 max-w-md text-[#163a2a]">
            {loadError || 'The campaign you requested could not be found.'}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2 max-sm:flex-col max-sm:items-stretch">
            {loadError && (
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void loadCampaign();
                }}
                className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center"
              >
                Try again
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/campaigns')}
              className="btn-primary btn-sm max-sm:w-full max-sm:justify-center"
            >
              Back to campaigns <ArrowRight />
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">

      <section className="mx-auto w-full max-w-6xl px-6 py-10 max-sm:px-4 max-sm:py-6">
        <button
          type="button"
          onClick={() => navigate('/campaigns')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#163a2a] transition hover:text-[#0b2a1d]"
        >
          <Glyph icon={ArrowLeft} size={15} /> Back to campaigns
        </button>

        <div className="mt-5 flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0">
            <p className="eyebrow">Campaign details</p>
            <h1 className="page-title">{campaign.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-[#163a2a]">
              {company && (
                <span className="inline-flex min-w-0 items-center gap-2">
                  <CompanyLogo name={company.name} website={company.website ?? null} size="xs" />
                  <span className="truncate font-semibold text-neutral-700">{company.name}</span>
                </span>
              )}
              <span className="hidden sm:inline" aria-hidden="true">·</span>
              <span className="line-clamp-1">{campaign.subject}</span>
              <span className="hidden sm:inline" aria-hidden="true">·</span>
              <span>Created {formatDate(campaign.createdAt)}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold ring-1 ring-inset ${statusColors[campaign.status]}`}>
              {campaign.status}
            </span>
            <span className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-neutral-600">
              <span className={`size-2 rounded-full ${statusDots[campaign.status]}`} />
              {campaign.status === 'RUNNING' ? 'Active' : campaign.status === 'PAUSED' ? 'Paused' : 'Idle'}
            </span>
          </div>
        </div>

        <div className="mt-6 grid min-w-0 grid-cols-5 gap-3 max-sm:grid-cols-2">
          {statsList.map((stat) => (
            <div key={stat.label} className="stat-card animate-in !p-4">
              <p className={`text-2xl font-semibold tracking-tight ${stat.tone}`}>{stat.value}</p>
              <p className="mt-1 text-xs font-medium text-neutral-500">{stat.label}</p>
            </div>
          ))}
        </div>

        <div className="mt-8 grid min-w-0 gap-5 lg:grid-cols-2">
          <section className="card-dark animate-in p-5 sm:p-6">
            <h2 className="mb-3 text-sm font-semibold text-neutral-900">Campaign controls</h2>
            <div className="flex flex-wrap gap-2">
              {campaign.status === 'DRAFT' && (
                <button
                  type="button"
                  onClick={() => setConfirmAction('start')}
                  disabled={actionLoading}
                  className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center"
                >
                  Start campaign <ArrowRight />
                </button>
              )}
              {campaign.status === 'RUNNING' && (
                <button
                  type="button"
                  onClick={handlePause}
                  disabled={actionLoading}
                  className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center"
                >
                  <Glyph icon={Pause} size={14} /> Pause campaign
                </button>
              )}
              {campaign.status === 'PAUSED' && (
                <button
                  type="button"
                  onClick={() => setConfirmAction('start')}
                  disabled={actionLoading}
                  className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center"
                >
                  <Glyph icon={Play} size={14} /> Resume campaign
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirmAction('delete')}
                disabled={actionLoading}
                className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center !text-[#921e0e]"
              >
                <Glyph icon={Trash2} size={14} /> Delete campaign
              </button>
            </div>
            {campaign.status === 'DRAFT' && (
              <p className="mt-3 text-xs leading-5 text-neutral-500">
                Open any recipient below to review or edit their email before starting. Emails are written for{' '}
                {company?.name ?? 'the company'} and each person at once.
              </p>
            )}
          </section>

          <section className="card-dark animate-in delay-2 p-5 sm:p-6">
            <h2 className="mb-3 text-sm font-semibold text-neutral-900">Email subject</h2>
            <div className="mb-4 whitespace-pre-wrap rounded-xl border border-slate-200 bg-[#f6f2e9] p-3.5 text-sm text-neutral-800">
              {campaign.subject}
            </div>

            <h2 className="mb-3 mt-6 text-sm font-semibold text-neutral-900">Email template</h2>
            <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-[#f6f2e9] p-3.5 font-mono text-xs leading-relaxed text-neutral-700">
              {campaign.templateBody}
            </div>
          </section>
        </div>

        <div className="mt-8 grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="card-dark animate-in delay-3 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-neutral-900">Recipients ({recipients.length})</h2>
              {campaign.status === 'DRAFT' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#dff5e9] px-2.5 py-1 text-[10px] font-semibold text-[#218a5f]">
                  <Glyph icon={Sparkles} size={11} /> Personal drafts ready
                </span>
              )}
            </div>

            {recipients.length > 0 ? (
              <ul className="mt-4 grid gap-2">
                {recipients.map((cc) => {
                  const message = latestMessageFor(campaign.messages, cc.contact.id);
                  const sent = Boolean(message?.sentAt);
                  const status = message?.status ?? cc.status;
                  return (
                    <li key={cc.id}>
                      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#dff5e9] text-[11px] font-bold text-[#218a5f]">
                          {cc.contact.fullName.slice(0, 2).toUpperCase()}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-neutral-900">{cc.contact.fullName}</p>
                          <p className="truncate text-xs text-neutral-500">
                            {cc.contact.position || 'Team member'}
                            {emailsOf(cc.contact).length > 0
                              ? ` · ${emailsOf(cc.contact).join(' · ')}`
                              : ' · No email'}
                          </p>
                          {message && (
                            <p className="mt-0.5 truncate text-[11px] text-neutral-400">
                              {sent
                                ? `Sent ${formatDate(message.sentAt, true)}`
                                : message.status === 'SCHEDULED'
                                  ? 'Scheduled'
                                  : message.status === 'SENDING'
                                    ? 'Sending'
                                    : 'Draft ready'}
                              {message.metadata?.resumeFileName ? ` · ${message.metadata.resumeFileName}` : ''}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${statusColors[status] ?? statusColors.DRAFT}`}>
                            {status}
                          </span>
                          <button
                            type="button"
                            onClick={() => openRecipient(cc)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-neutral-700 transition hover:border-[#26a665] hover:bg-[#f3f7ef] hover:text-[#218a5f]"
                          >
                            <Glyph icon={Mail} size={12} /> {sent ? 'View email' : 'Review / edit'}
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-[#f6f2e9] p-6 text-center">
                <span className="mx-auto grid size-12 place-items-center rounded-full bg-neutral-100 text-neutral-500" aria-hidden="true">
                  <Glyph icon={Inbox} size={20} />
                </span>
                <h3 className="mt-3 font-medium text-neutral-900">No contacts yet</h3>
                <p className="mt-1 text-xs text-neutral-500">Add contacts to this campaign to start sending.</p>
              </div>
            )}
          </section>

          <section className="card-dark animate-in delay-4 p-5 sm:p-6">
            <h2 className="mb-4 text-sm font-semibold text-neutral-900">Campaign settings</h2>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-[#f6f2e9] px-3 py-2">
                <span className="inline-flex items-center gap-2 text-sm text-neutral-600"><Glyph icon={Paperclip} size={14} /> Resume</span>
                <span className={`rounded-full px-2.5 py-0.5 text-sm font-medium ring-1 ring-inset ${campaign.includeResume ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : 'bg-neutral-50 text-neutral-600 ring-neutral-200'}`}>
                  {campaign.includeResume ? 'Attached' : 'Not attached'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-[#f6f2e9] px-3 py-2">
                <span className="inline-flex items-center gap-2 text-sm text-neutral-600"><Glyph icon={Clock} size={14} /> Delay between emails</span>
                <span className="text-sm font-medium text-neutral-900">{campaign.delayBetweenEmails}s</span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-[#f6f2e9] px-3 py-2">
                <span className="inline-flex items-center gap-2 text-sm text-neutral-600"><Glyph icon={Users} size={14} /> Follow-up</span>
                <span className={`rounded-full px-2.5 py-0.5 text-sm font-medium ring-1 ring-inset ${campaign.followUpEnabled ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : 'bg-neutral-50 text-neutral-600 ring-neutral-200'}`}>
                  {campaign.followUpEnabled ? `After ${campaign.followUpDays} days` : 'Off'}
                </span>
              </div>
            </div>
          </section>
        </div>
      </section>

      <FullscreenModal
        open={Boolean(recipient)}
        onClose={() => setRecipient(null)}
        eyebrow={recipientSent ? 'SENT EMAIL' : 'RECIPIENT EMAIL'}
        title={recipient?.contact.fullName ?? 'Recipient email'}
        subtitle={
          recipient
            ? `${recipient.contact.position || 'Team member'}${company ? ` · ${company.name}` : ''}${recipient.contact.email ? ` · ${recipient.contact.email}` : ''}`
            : undefined
        }
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500">
              {recipientMessage?.metadata?.resumeFileName ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#dff5e9] px-2.5 py-1 font-semibold text-[#218a5f]">
                  <Glyph icon={Paperclip} size={11} /> {recipientMessage.metadata.resumeFileName}
                </span>
              ) : campaign.includeResume ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#dff5e9] px-2.5 py-1 font-semibold text-[#218a5f]">
                  <Glyph icon={Paperclip} size={11} /> Resume attached on send
                </span>
              ) : (
                <span>No resume attached</span>
              )}
              {recipientSent && <span>· Sent {formatDate(recipientMessage?.sentAt, true)}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {recipientEditable && (
                <>
                  <button
                    type="button"
                    onClick={() => void writeWithAi()}
                    disabled={writingEmail || savingEmail}
                    className="btn-ghost btn-sm disabled:opacity-50"
                  >
                    <Glyph icon={Sparkles} size={13} /> {writingEmail ? 'Writing…' : 'Write with AI'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveEmail()}
                    disabled={savingEmail || writingEmail}
                    className="btn-primary btn-sm disabled:opacity-50"
                  >
                    <Glyph icon={Save} size={13} /> {savingEmail ? 'Saving…' : 'Save email'}
                  </button>
                </>
              )}
              {!recipientEditable && (
                <button type="button" onClick={() => setRecipient(null)} className="btn-secondary btn-sm">
                  Close
                </button>
              )}
            </div>
          </div>
        }
      >
        {recipient && (
          <div className="grid gap-4">
            {writingEmail ? (
              <WritingSheet
                title={`Writing an email for ${recipient.contact.fullName}`}
                subtitle={`${recipientPersona?.label ?? 'General contact'}${company ? ` · ${company.name}` : ''} · tailored from the campaign and your resume.`}
                lines={[
                  'Reading the campaign and your resume…',
                  `Tailoring the angle for ${recipient.contact.fullName} (${recipientPersona?.label ?? 'general contact'})…`,
                  'Drafting the message and follow-up…',
                  'Checking facts, links and sign-off…'
                ]}
                steps={[
                  'Reading the campaign brief',
                  'Matching the recipient’s role',
                  'Writing the email',
                  'Writing the follow-up'
                ]}
                scribbleLines={7}
              />
            ) : (
            <>
            {emailError && (
              <div className="alert alert-error" role="alert">
                {emailError}
              </div>
            )}

            {!writingEmail && recipientEditable && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#d9ebe0] bg-[#f7fbf8] px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-[#4d7a64]">Writing for</p>
                  <p className="mt-0.5 text-xs font-semibold text-neutral-900">
                    {recipientPersona?.label}
                    <span className="ml-2 font-normal text-neutral-500">
                      {recipientPersonaOverride ? 'you chose this' : recipientPersona?.source === 'generic' ? 'balanced email' : 'auto-detected from their title'}
                    </span>
                  </p>
                </div>
                <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-500">
                  <span className="hidden sm:inline">Adjust role</span>
                  <select
                    aria-label="Recipient type the email is written for"
                    value={recipientPersonaOverride}
                    disabled={writingEmail || savingEmail}
                    onChange={(event) => setRecipientPersonaOverride(event.target.value)}
                    className="rounded-lg border border-neutral-200 bg-white px-2 py-1.5 text-[11px] font-medium text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-2 focus:ring-[#26a665]/20 disabled:opacity-50"
                  >
                    <option value="">Auto — {recipientPersona?.label}</option>
                    {RECIPIENT_PERSONA_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>{option.label}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {draftReveal.active && !writingEmail && (
              <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#1d7552]" role="status" aria-live="polite">
                <span className="size-1.5 animate-pulse rounded-full bg-[#26a16e]" aria-hidden="true" />
                Writing the email word by word…
              </p>
            )}

            {recipientEditable && emailsOf(recipient.contact).length > 1 && (
              <div className="rounded-xl border border-[#b1eecd] bg-[#f3f7ef] p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#248961]">Send to</p>
                <p className="mt-1 text-[11px] leading-5 text-[#248961]">
                  All saved addresses are listed. Choose the one that should receive this email; follow-ups use the same address.
                </p>
                <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  {emailsOf(recipient.contact).map((email) => (
                    <button
                      key={email}
                      type="button"
                      disabled={primaryEmailBusy || email === recipient.contact.email}
                      onClick={() => void changeSendingEmail(email)}
                      className={`flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition disabled:cursor-default ${
                        email === recipient.contact.email
                          ? 'border-[#26a665] bg-white font-semibold text-[#1d7552]'
                          : 'border-transparent bg-white/70 text-neutral-600 hover:border-[#84e0b2]'
                      }`}
                    >
                      <span className={`size-2 shrink-0 rounded-full ${email === recipient.contact.email ? 'bg-[#26a16e]' : 'bg-neutral-300'}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{email}</span>
                      {email === recipient.contact.email && <span className="shrink-0 text-[9px] font-semibold uppercase tracking-wide text-[#26a16e]">Sending</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid gap-2">
              <label htmlFor="recipient-subject" className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                Subject
              </label>
              {recipientEditable ? (
                <input
                  id="recipient-subject"
                  className="field-input"
                  value={draftReveal.active ? draftSubjectStream.displayed : draftSubject}
                  onChange={(event) => setDraftSubject(event.target.value)}
                  maxLength={200}
                  disabled={draftReveal.active}
                />
              ) : (
                <p className="rounded-xl border border-neutral-200 bg-[#fcf9f4] px-3.5 py-2.5 text-sm font-semibold text-neutral-900">
                  {draftSubject || recipientMessage?.subject}
                </p>
              )}
            </div>

            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="recipient-body" className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                  {recipientEditable ? 'Message' : 'What was sent'}
                </label>
                <span className="text-[11px] text-neutral-400">
                  {draftSavedAt ? `Draft saved ${draftSavedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ` : ''}{draftBody.trim() ? `${draftBody.trim().split(/\s+/).length} words` : 'No body'}
                </span>
              </div>
              {recipientEditable ? (
                <textarea
                  id="recipient-body"
                  className="min-h-72 w-full resize-y rounded-xl border border-neutral-200 bg-white p-3.5 text-sm leading-6 text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15"
                  value={draftReveal.active ? draftBodyStream.displayed : draftBody}
                  onChange={(event) => setDraftBody(event.target.value)}
                  maxLength={12000}
                  disabled={draftReveal.active}
                  aria-busy={draftReveal.active}
                />
              ) : (
                <div className="whitespace-pre-wrap break-words rounded-xl border border-neutral-200 bg-[#fcf9f4] p-4 text-sm leading-7 text-neutral-800 [overflow-wrap:anywhere]">
                  {draftBody}
                </div>
              )}
            </div>

            {recipientEditable && campaign.followUpEnabled && (
              <div className="grid gap-2">
                <label htmlFor="recipient-follow-up" className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                  Follow-up after {campaign.followUpDays} days (optional)
                </label>
                <textarea
                  id="recipient-follow-up"
                  className="min-h-24 w-full resize-y rounded-xl border border-neutral-200 bg-white p-3 text-sm leading-6 text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15"
                  value={draftFollowUp}
                  onChange={(event) => setDraftFollowUp(event.target.value)}
                  placeholder="2–3 short sentences: check in gently and offer to help. No resume or links."
                  maxLength={4000}
                />
              </div>
            )}

            {!recipientEditable && recipientFollowUp && (
              <div className="rounded-xl border border-neutral-200 bg-[#fcf9f4] p-3.5 text-xs leading-5 text-neutral-600">
                <p className="font-semibold text-neutral-800">Follow-up · {recipientFollowUp.status}</p>
                <p className="mt-1">
                  {recipientFollowUp.sentAt
                    ? `Sent ${formatDate(recipientFollowUp.sentAt, true)}`
                    : recipientFollowUp.scheduledFor
                      ? `Scheduled for ${formatDate(recipientFollowUp.scheduledFor, true)}`
                      : 'Not scheduled'}
                </p>
                {recipientFollowUp.body && (
                  <p className="mt-2 whitespace-pre-wrap text-neutral-700">{recipientFollowUp.body}</p>
                )}
              </div>
            )}
            </>
            )}
          </div>
        )}
      </FullscreenModal>

      <SendEmailDialog
        open={confirmAction === 'start' && Boolean(campaign)}
        title={
          campaign?.status === 'PAUSED'
            ? 'Resume sending this campaign?'
            : 'Start sending this campaign?'
        }
        description={`ApplyEmail will send the prepared emails to ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'} from your connected Gmail, with a ${campaign?.delayBetweenEmails ?? 0}-second gap between sends.`}
        recipients={recipients.map((item) => (
          item.contact.email
            ? `${item.contact.fullName} <${item.contact.email}>`
            : item.contact.fullName
        ))}
        subject={campaign?.subject ?? ''}
        body={campaign?.templateBody ?? ''}
        resumeAttached={Boolean(campaign?.includeResume)}
        followUpNote={
          campaign?.followUpEnabled
            ? `Automatic follow-up after ${campaign.followUpDays} days if there's no reply`
            : 'No automatic follow-up'
        }
        note="Template variables are filled per recipient. Make sure you have reviewed each email first."
        confirmLabel={campaign?.status === 'PAUSED' ? 'Resume sending' : 'Start sending'}
        busyLabel="Starting…"
        busy={actionLoading}
        onConfirm={() => void handleStart()}
        onCancel={() => {
          if (!actionLoading) setConfirmAction(null);
        }}
      />

      <ConfirmDialog
        open={confirmAction === 'delete'}
        tone="danger"
        title="Delete this campaign?"
        description="The campaign and its prepared emails will be removed. Messages already sent stay in your Sent history. This cannot be undone."
        confirmLabel="Delete campaign"
        busyLabel="Deleting…"
        busy={actionLoading}
        onConfirm={() => void handleDelete()}
        onCancel={() => {
          if (!actionLoading) setConfirmAction(null);
        }}
      />

      <SendingOverlay
        open={startBusy}
        eyebrow="CAMPAIGN"
        statusLabel="Starting"
        title="Starting your campaign"
        subtitle={`Scheduling ${recipients.length} ${recipients.length === 1 ? 'email' : 'emails'} from your Gmail`}
        steps={[
          'Checking your Gmail connection',
          'Preparing each recipient email',
          'Scheduling sends and follow-ups',
          'Almost there'
        ]}
      />
    </main>
  );
}
