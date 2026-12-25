import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  cancelScheduledFollowUp,
  getSentHistory,
  type SentCompany,
  type SentContact,
  type SentHistory,
  type SentMessage
} from '../lib/campaigns-api';
import { CompanyLogo } from '../components/CompanyLogo';
import { FullscreenModal } from '../components/FullscreenModal';
import { Glyph } from '../components/Glyph.js';
import { ArrowRight } from '../components/Icons.js';
import { toast } from '../lib/feedback.js';
import { emailsOf } from '../lib/contact-emails.js';
import {
  ArrowLeft,
  Ban,
  Building2,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Inbox,
  MailCheck,
  Paperclip,
  Plus,
  Search,
  Send,
  Users
} from 'lucide-react';

type SelectedMessage = {
  company: SentCompany;
  contact: SentContact;
  message: SentMessage;
};

function hostOf(website: string | null) {
  if (!website) return '';
  try {
    return new URL(website.startsWith('http') ? website : `https://${website}`).hostname.replace(/^www\./, '');
  } catch {
    return website;
  }
}

function formatDate(value: string, withTime = false) {
  return new Date(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {})
  });
}

const statusStyles: Record<string, string> = {
  SENT: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  DELIVERED: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  OPENED: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  REPLIED: 'bg-[#dff5e9] text-[#218a5f] ring-[#b1eecd]',
  BOUNCED: 'bg-rose-50 text-rose-700 ring-rose-200',
  FAILED: 'bg-rose-50 text-rose-700 ring-rose-200',
  PENDING: 'bg-neutral-100 text-neutral-600 ring-neutral-200',
  SCHEDULED: 'bg-sky-50 text-sky-700 ring-sky-200',
  CANCELLED: 'bg-neutral-100 text-neutral-500 ring-neutral-200',
  SKIPPED: 'bg-neutral-100 text-neutral-500 ring-neutral-200'
};

function ResumeFileName({ name }: { name: string }) {
  // Break long resume names after separators rather than mid-word on mobile.
  const parts = name.match(/[^_]+_*/g) ?? [name];
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={`${part}-${index}`}>
          <span className="whitespace-nowrap">{part}</span>
          {index < parts.length - 1 && <wbr />}
        </Fragment>
      ))}
    </>
  );
}

export default function SentPage({ navigate }: { navigate: (path: string) => void }) {
  const [history, setHistory] = useState<SentHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<SelectedMessage | null>(null);
  const [copied, setCopied] = useState(false);
  const [cancellingFollowUp, setCancellingFollowUp] = useState(false);

  useEffect(() => {
    void loadHistory();
  }, []);

  async function loadHistory() {
    setLoading(true);
    setError('');
    try {
      const result = await getSentHistory();
      setHistory(result);
      setExpanded((current) => {
        if (current.size > 0) return current;
        return result.companies[0] ? new Set([result.companies[0].id]) : new Set();
      });
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : 'Could not load your sent emails.';
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  const filtered = useMemo(() => {
    if (!history) return [];
    const needle = query.trim().toLowerCase();
    if (!needle) return history.companies;

    return history.companies
      .map((company) => {
        const companyMatches =
          company.name.toLowerCase().includes(needle) ||
          hostOf(company.website).toLowerCase().includes(needle) ||
          (company.industry ?? '').toLowerCase().includes(needle);

        const contacts = company.contacts
          .map((contact) => {
            const contactMatches =
              contact.fullName.toLowerCase().includes(needle) ||
              (contact.email ?? '').toLowerCase().includes(needle) ||
              (contact.position ?? '').toLowerCase().includes(needle);
            const messages = contact.messages.filter(
              (message) =>
                contactMatches ||
                companyMatches ||
                message.subject.toLowerCase().includes(needle) ||
                message.body.toLowerCase().includes(needle)
            );
            return { ...contact, messages };
          })
          .filter((contact) => contact.messages.length > 0);

        return { ...company, contacts };
      })
      .filter((company) => company.contacts.length > 0);
  }, [history, query]);

  function toggleCompany(companyId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(companyId)) next.delete(companyId);
      else next.add(companyId);
      return next;
    });
  }

  function openMessage(company: SentCompany, contact: SentContact, message: SentMessage) {
    setCopied(false);
    setSelected({ company, contact, message });
  }

  async function copyEmail() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(`Subject: ${selected.message.subject}\n\n${selected.message.body}`);
      setCopied(true);
      toast.success('Email copied to clipboard.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy this email.');
    }
  }

  async function cancelFollowUp() {
    const followUp = selected?.message.followUp;
    if (!followUp || cancellingFollowUp) return;
    setCancellingFollowUp(true);
    try {
      await cancelScheduledFollowUp(followUp.id);
      setSelected((current) =>
        current?.message.followUp
          ? {
              ...current,
              message: {
                ...current.message,
                followUp: { ...current.message.followUp, status: "CANCELLED", cancelReason: "Cancelled by you" }
              }
            }
          : current
      );
      toast.success("Follow-up cancelled. It won't send.");
      void loadHistory();
    } catch (cancelError) {
      toast.error(cancelError instanceof Error ? cancelError.message : "Could not cancel this follow-up.");
    } finally {
      setCancellingFollowUp(false);
    }
  }

  const totals = history?.totals ?? { messages: 0, companies: 0, people: 0, resumes: 0, replies: 0 };

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">

      <section className="mx-auto w-full max-w-6xl px-6 py-9 max-sm:px-4 max-sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="eyebrow">Outreach history</p>
            <h1 className="page-title">Sent</h1>
            <p className="page-subtitle">
              Every email you have sent, grouped by company and person — with the exact message and the resume that went with it.
            </p>
          </div>
          <div className="sent-header-actions flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <button
              type="button"
              onClick={() => navigate('/follow-ups')}
              className="btn-secondary !min-h-11 !text-sm max-sm:flex-1 max-sm:justify-center"
            >
              <Glyph icon={Inbox} size={15} /> Follow-ups
            </button>
            <button
              type="button"
              onClick={() => navigate('/campaigns')}
              className="btn-ghost !min-h-11 !text-sm max-sm:flex-1 max-sm:justify-center"
            >
              <Glyph icon={ArrowLeft} size={15} /> Campaigns
            </button>
            <button
              type="button"
              onClick={() => navigate('/campaigns/create')}
              className="btn-primary !min-h-11 !text-sm max-sm:flex-1 max-sm:justify-center"
            >
              <Glyph icon={Plus} size={16} strokeWidth={2.2} /> New campaign
            </button>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-4 gap-3 max-sm:grid-cols-2">
          {[
            { label: 'Emails sent', value: totals.messages, icon: MailCheck, accent: 'text-[#218a5f] bg-[#dff5e9]' },
            { label: 'Companies', value: totals.companies, icon: Building2, accent: 'text-[#912718] bg-[#fbeee6]' },
            { label: 'People', value: totals.people, icon: Users, accent: 'text-[#735a17] bg-[#fceecd]' },
            { label: 'Resumes attached', value: totals.resumes, icon: Paperclip, accent: 'text-[#19703f] bg-[#e1f6eb]' }
          ].map((stat) => (
            <div key={stat.label} className="stat-card animate-in">
              <span className={`mb-2 grid size-8 place-items-center rounded-lg ${stat.accent}`} aria-hidden="true">
                <Glyph icon={stat.icon} size={15} />
              </span>
              <span className="stat-value">{stat.value}</span>
              <span className="stat-label">{stat.label}</span>
            </div>
          ))}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <label className="relative w-full max-w-md">
            <span className="sr-only">Search sent emails</span>
            <Glyph icon={Search} size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search company, person or text"
              className="field-input !pl-10"
            />
          </label>
          {history && history.companies.length > 0 && (
            <p className="text-xs text-neutral-500">
              {filtered.reduce(
                (sum, company) =>
                  sum + company.contacts.reduce((contactSum, contact) => contactSum + contact.messages.length, 0),
                0
              )}{' '}
              emails across {filtered.length} companies
            </p>
          )}
        </div>

        {error && (
          <div className="alert alert-error mt-5" role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => void loadHistory()} className="alert-dismiss">
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="mt-5 grid gap-3">
            {[0, 1, 2].map((item) => (
              <div key={item} className="animate-pulse rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex items-center gap-3">
                  <div className="size-11 rounded-xl bg-slate-100" />
                  <div className="flex-1">
                    <div className="h-4 w-1/3 rounded bg-slate-100" />
                    <div className="mt-2 h-3 w-1/4 rounded bg-slate-100" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : error ? null : filtered.length === 0 ? (
          <div className="empty-state mt-5">
            <span className="empty-icon" aria-hidden="true">
              <Glyph icon={query ? Search : Inbox} size={22} />
            </span>
            <h2 className="empty-title">{query ? 'No matching emails' : 'No sent emails yet'}</h2>
            <p className="empty-copy">
              {query
                ? 'Try a company name, a person, or a phrase from the email.'
                : 'Emails you send from a company page or a campaign will appear here with the message and resume that went out.'}
            </p>
            {!query && (
              <div className="mt-5 flex flex-wrap justify-center gap-2 max-sm:flex-col max-sm:items-stretch">
                <button
                  type="button"
                  onClick={() => navigate('/campaigns/create')}
                  className="btn-primary btn-sm max-sm:w-full max-sm:justify-center"
                >
                  Start a campaign <ArrowRight />
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/companies')}
                  className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center"
                >
                  Open companies
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-5 grid gap-3">
            {filtered.map((company) => {
              const open = expanded.has(company.id) || Boolean(query);
              return (
                <section key={company.id} className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm">
                  <button
                    type="button"
                    onClick={() => toggleCompany(company.id)}
                    aria-expanded={open}
                    className="flex w-full items-center gap-3 px-4 py-4 text-left transition hover:bg-[#fcf9f4] sm:px-5"
                  >
                    <CompanyLogo name={company.name} website={company.website} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-0 break-words text-base font-semibold text-neutral-900">{company.name}</span>
                        <span className="rounded-full bg-[#dff5e9] px-2 py-0.5 text-[10px] font-semibold text-[#218a5f]">
                          {company.messageCount} {company.messageCount === 1 ? 'email' : 'emails'}
                        </span>
                      </span>
                      <span className="mt-0.5 block break-words text-xs leading-5 text-neutral-500">
                        {[company.industry, hostOf(company.website)].filter(Boolean).join(' · ') || 'Company'}
                        {' · '}
                        {company.contacts.length} {company.contacts.length === 1 ? 'person' : 'people'}
                        {' · Last sent '}
                        {formatDate(company.lastSentAt)}
                      </span>
                    </span>
                    <Glyph
                      icon={ChevronDown}
                      size={18}
                      className={`shrink-0 text-neutral-400 transition-transform ${open ? 'rotate-180' : ''}`}
                    />
                  </button>

                  {open && (
                    <div className="border-t border-neutral-100">
                      {company.contacts.map((contact) => (
                        <div key={contact.id} className="border-b border-neutral-100 last:border-b-0">
                          <div className="flex items-center gap-3 bg-[#fffdfa] px-4 py-3 sm:px-5">
                            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#dff5e9] text-[10px] font-bold text-[#218a5f]">
                              {contact.fullName.slice(0, 2).toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                                <p className="min-w-0 break-words text-sm font-semibold text-neutral-900">{contact.fullName}</p>
                                <span className="shrink-0 text-[11px] text-neutral-400">
                                  {contact.messages.length} {contact.messages.length === 1 ? 'email' : 'emails'}
                                </span>
                              </div>
                              <p className="break-words text-[11px] leading-4 text-neutral-500 [overflow-wrap:anywhere]">
                                {contact.position || 'Team member'}
                                {contact.email ? ` · ${contact.email}` : ''}
                              </p>
                            </div>
                          </div>

                          <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 px-4 pb-4 sm:px-5">
                            {contact.messages.map((message) => (
                              <li key={message.id} className="min-w-0">
                                <button
                                  type="button"
                                  onClick={() => openMessage(company, contact, message)}
                                  className="group flex w-full flex-wrap items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 text-left transition hover:border-[#84e0b2] hover:bg-[#f3f7ef]"
                                >
                                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#e1f6eb] text-[#26a16e]" aria-hidden="true">
                                    <Glyph icon={Send} size={13} />
                                  </span>
                                  <span className="min-w-0 flex-1 basis-48">
                                    <span className="block break-words text-[13px] font-semibold leading-5 text-neutral-900">
                                      {message.subject}
                                    </span>
                                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-neutral-500 max-sm:gap-x-1.5 max-sm:text-[10.5px]">
                                      <span className="inline-flex items-center gap-1">
                                        <Glyph icon={Clock} size={11} /> {formatDate(message.sentAt, true)}
                                      </span>
                                      {message.campaign && (
                                        <span className="break-words">· {message.campaign.name}</span>
                                      )}
                                      {message.resumeAttached && message.resumeFileName && (
                                        <span className="inline-flex min-w-0 items-center gap-1">
                                          <Glyph icon={Paperclip} size={11} className="shrink-0" /> <span className="min-w-0 text-[10px] leading-4 [overflow-wrap:anywhere] max-sm:tracking-[-0.01em] sm:text-[11px]"><ResumeFileName name={message.resumeFileName} /></span>
                                        </span>
                                      )}
                                    </span>
                                  </span>
                                  <span className="flex shrink-0 items-center gap-2 max-sm:ml-auto">
                                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${statusStyles[message.status] ?? statusStyles.SENT}`}>
                                      {message.status}
                                    </span>
                                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-neutral-500 transition group-hover:text-neutral-900">
                                      View <ArrowRight />
                                    </span>
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </section>

      <FullscreenModal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        eyebrow="SENT EMAIL"
        title={selected?.message.subject ?? 'Sent email'}
        subtitle={
          selected
            ? `${selected.contact.fullName}${selected.contact.position ? ` · ${selected.contact.position}` : ''} · ${selected.company.name}`
            : undefined
        }
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
            <div className="flex flex-wrap items-center gap-2 max-sm:order-2 max-sm:justify-center">
              <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ring-1 ring-inset ${selected ? statusStyles[selected.message.status] ?? statusStyles.SENT : ''}`}>
                {selected?.message.status}
              </span>
              {selected?.message.campaign && (
                <button
                  type="button"
                  onClick={() => {
                    const campaign = selected.message.campaign;
                    setSelected(null);
                    if (campaign) navigate(`/campaigns/${campaign.id}`);
                  }}
                  className="btn-ghost btn-sm"
                >
                  <Glyph icon={Users} size={13} /> {selected.message.campaign.name}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 max-sm:order-1 max-sm:w-full">
              <button type="button" onClick={() => void copyEmail()} className="btn-secondary btn-sm max-sm:flex-1 max-sm:justify-center">
                <Glyph icon={copied ? Check : Copy} size={13} /> {copied ? 'Copied' : 'Copy email'}
              </button>
              <button type="button" onClick={() => setSelected(null)} className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center">
                Close
              </button>
            </div>
          </div>
        }
      >
        {selected && (
          <div className="grid gap-4">
            <div className="grid gap-x-6 gap-y-3 rounded-xl border border-neutral-200 bg-[#fcf9f4] p-4 text-sm text-neutral-700 sm:grid-cols-2 sm:p-5">
              {[
                { label: 'To', value: selected.message.recipientEmail ?? selected.contact.email ?? selected.contact.fullName },
                { label: 'Sent', value: formatDate(selected.message.sentAt, true) },
                {
                  label: 'Company',
                  value: [selected.company.name, hostOf(selected.company.website)].filter(Boolean).join(' · ')
                },
                {
                  label: 'Resume',
                  value: selected.message.resumeAttached
                    ? selected.message.resumeFileName || 'Attached'
                    : 'Not attached'
                },
                { label: 'Campaign', value: selected.message.campaign?.name ?? 'Direct email' },
                ...(selected.message.coverLetterAttached
                  ? [{ label: 'Cover letter', value: 'Included (legacy send)' }]
                  : [])
              ].map((item) => (
                <div key={item.label} className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400">{item.label}</p>
                  <p className="mt-0.5 break-words font-medium leading-5 text-neutral-800 [overflow-wrap:anywhere]">
                    {item.value || '—'}
                  </p>
                </div>
              ))}
              <div className="min-w-0 sm:col-span-2">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400">Saved addresses</p>
                <p className="mt-0.5 break-words font-medium leading-5 text-neutral-800 [overflow-wrap:anywhere]">
                  {emailsOf(selected.contact).join(' · ') || '—'}
                </p>
              </div>
            </div>

            {selected.message.status === 'BOUNCED' && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5 text-xs leading-5 text-rose-900">
                <p className="font-semibold">Delivery failed — recipient address bounced</p>
                <p className="mt-1 break-words [overflow-wrap:anywhere]">
                  {selected.message.bounceReason || "The recipient's mail server rejected the message."}
                </p>
                <p className="mt-1 text-[11px] text-rose-700/80">
                  Follow-ups were cancelled and this address is blocked from future sends.
                </p>
              </div>
            )}

            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">Message</p>
              <div className="whitespace-pre-wrap break-words rounded-xl border border-neutral-200 bg-white p-4 text-sm leading-7 text-neutral-800 [overflow-wrap:anywhere] sm:p-5">
                {selected.message.body}
              </div>
              {!selected.message.bodyIncludesSignature && (
                <p className="mt-2 text-[11px] text-neutral-400">
                  This is the message body stored when the email was sent. Your signature and links were added by Gmail at send time.
                </p>
              )}
            </div>

            {selected.message.followUp && (
              <div className="rounded-xl border border-neutral-200 bg-[#fcf9f4] p-4 text-sm text-neutral-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-2 font-semibold text-neutral-900">
                    <Glyph icon={Send} size={13} /> Follow-up
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${statusStyles[selected.message.followUp.status] ?? statusStyles.PENDING}`}>
                      {selected.message.followUp.status}
                    </span>
                  </p>
                  {(selected.message.followUp.status === "PENDING" || selected.message.followUp.status === "SCHEDULED") && (
                    <button
                      type="button"
                      onClick={() => void cancelFollowUp()}
                      disabled={cancellingFollowUp}
                      className="btn-ghost btn-sm disabled:opacity-50"
                    >
                      <Glyph icon={Ban} size={13} /> {cancellingFollowUp ? "Cancelling…" : "Cancel follow-up"}
                    </button>
                  )}
                </div>
                <p className="mt-1 text-xs text-neutral-500">
                  {selected.message.followUp.sentAt
                    ? `Sent ${formatDate(selected.message.followUp.sentAt, true)}`
                    : `Scheduled for ${formatDate(selected.message.followUp.scheduledFor, true)}`}
                  {selected.message.followUp.cancelReason ? ` · ${selected.message.followUp.cancelReason}` : ''}
                  {(selected.message.followUp.status === "PENDING" || selected.message.followUp.status === "SCHEDULED") &&
                    " · Auto-cancelled if they reply before it sends"}
                </p>
                {selected.message.followUp.body && (
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-neutral-700 [overflow-wrap:anywhere]">
                    {selected.message.followUp.body}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </FullscreenModal>
    </main>
  );
}
