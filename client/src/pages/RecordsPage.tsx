import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FileType,
  Lock,
  Mail,
  Paperclip,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Table2,
  Users
} from 'lucide-react';
import { Glyph } from '../components/Glyph.js';
import { LinkedInIcon } from '../components/Icons.js';
import { LogoMark } from '../components/Logo.js';
import { toast } from '../lib/feedback.js';
import {
  downloadRecords,
  getRecords,
  resumeDownloadUrl,
  type OutreachRecord,
  type OutreachRecords,
  type RecordsExportFormat
} from '../lib/records-api.js';

type StatusFilter = 'ALL' | 'REPLIED' | 'WAITING' | 'SCHEDULED' | 'RESUME';

const EMPTY_TOTALS = { records: 0, people: 0, companies: 0, resumes: 0, replies: 0 };

function formatDate(value: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function hostOf(value: string | null) {
  if (!value) return '';
  try {
    return new URL(value.startsWith('http') ? value : `https://${value}`).hostname.replace(/^www\./, '');
  } catch {
    return value;
  }
}

function externalUrl(value: string) {
  return value.startsWith('http') ? value : `https://${value}`;
}

function followUpStatus(record: OutreachRecord): { text: string; tone: 'scheduled' | 'sent' | 'muted' } {
  switch (record.followUpState) {
    case 'scheduled':
      return { text: 'Scheduled', tone: 'scheduled' };
    case 'sent':
      return { text: 'Sent', tone: 'sent' };
    case 'cancelled':
      return { text: 'Cancelled', tone: 'muted' };
    case 'skipped':
      return { text: 'Skipped', tone: 'muted' };
    default:
      return { text: 'Not scheduled', tone: 'muted' };
  }
}

function followUpDate(record: OutreachRecord) {
  if (record.followUpState === 'scheduled') return formatDate(record.followUpScheduledFor);
  if (record.followUpState === 'sent') return formatDate(record.followUpSentAt);
  return '—';
}

function statusTone(record: OutreachRecord) {
  if (record.replied) return 'replied';
  if (record.status === 'FAILED' || record.status === 'BOUNCED') return 'failed';
  return 'sent';
}

function followUpTone(tone: 'scheduled' | 'sent' | 'muted') {
  if (tone === 'scheduled') return 'bg-[#fceecd] text-[#735a17] ring-[#eecd76]';
  if (tone === 'sent') return 'bg-[#dff5e9] text-[#218a5f] ring-[#b1eecd]';
  return 'bg-neutral-100 text-neutral-500 ring-neutral-200';
}

const HEAD_CELL = 'sticky top-0 z-10 whitespace-nowrap border-b border-[#17583f] bg-[#1f7953] px-3 py-3 text-[10px] font-bold uppercase tracking-[0.08em] text-[#f5f2e8]';
const CELL = 'px-3 py-3 align-top';

export default function RecordsPage({ navigate }: { navigate: (path: string, state?: any) => void }) {
  const [data, setData] = useState<OutreachRecords | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [exporting, setExporting] = useState<RecordsExportFormat | null>(null);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const result = await getRecords();
      setData(result);
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : 'Could not load your records.';
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const records = data?.records ?? [];
  const totals = data?.totals ?? EMPTY_TOTALS;
  const owner = data?.owner;
  const ownerLabel = owner
    ? [owner.name.trim(), owner.email.trim() ? `<${owner.email.trim()}>` : ''].filter(Boolean).join(' ')
    : '';

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return records.filter((record) => {
      if (filter === 'REPLIED' && !record.replied) return false;
      if (filter === 'WAITING' && record.replied) return false;
      if (filter === 'SCHEDULED' && record.followUpState !== 'scheduled') return false;
      if (filter === 'RESUME' && !record.resumeAttached) return false;
      if (!needle) return true;
      return [
        record.name,
        record.position ?? '',
        record.company ?? '',
        record.industry ?? '',
        record.website ?? '',
        record.email ?? '',
        record.emails.join(' '),
        record.phone ?? '',
        record.linkedinUrl ?? '',
        record.subject,
        record.status,
        record.followUpState,
        record.resumeFileName ?? '',
        record.resumeAttached ? 'resume attached yes' : 'no',
        record.replied ? 'replied yes' : 'replied no',
        record.campaignName ?? ''
      ].join(' ').toLowerCase().includes(needle);
    });
  }, [records, query, filter]);

  async function handleExport(format: RecordsExportFormat) {
    if (exporting) return;
    setExporting(format);
    try {
      await downloadRecords(format);
      toast.success(`${format === 'doc' ? 'Word' : format.toUpperCase()} file downloaded with all columns.`);
    } catch (exportError) {
      toast.error(exportError instanceof Error ? exportError.message : 'Could not export your records.');
    } finally {
      setExporting(null);
    }
  }

  const filters: Array<{ key: StatusFilter; label: string; count: number }> = [
    { key: 'ALL', label: 'All records', count: records.length },
    { key: 'REPLIED', label: 'Replied', count: records.filter((record) => record.replied).length },
    { key: 'WAITING', label: 'Waiting', count: records.filter((record) => !record.replied).length },
    {
      key: 'SCHEDULED',
      label: 'Follow-up scheduled',
      count: records.filter((record) => record.followUpState === 'scheduled').length
    },
    { key: 'RESUME', label: 'Resume sent', count: records.filter((record) => record.resumeAttached).length }
  ];

  const stats = [
    { label: 'Emails sent', value: totals.records, icon: Mail, accent: 'text-[#218a5f] bg-[#dff5e9] ring-[#b1eecd]' },
    { label: 'People', value: totals.people, icon: Users, accent: 'text-[#90650c] bg-[#feefcb] ring-[#f0ce78]' },
    { label: 'Companies', value: totals.companies, icon: Building2, accent: 'text-[#912518] bg-[#fce2de] ring-[#f3aba0]' },
    { label: 'Resumes sent', value: totals.resumes, icon: Paperclip, accent: 'text-[#2c5c86] bg-[#e6f0f9] ring-[#bfd7ea]' },
    { label: 'Replied', value: totals.replies, icon: ShieldCheck, accent: 'text-[#178670] bg-[#e0f5f1] ring-[#a8ecde]' }
  ];

  const exportButtons: Array<{
    format: RecordsExportFormat;
    label: string;
    icon: typeof FileSpreadsheet;
    className: string;
    title: string;
  }> = [
    {
      format: 'csv',
      label: 'CSV',
      icon: FileSpreadsheet,
      className: 'border-[#118a71] bg-[#14a286] text-white shadow-[0_8px_18px_-10px_rgba(20,162,134,.85)] hover:bg-[#11876f]',
      title: 'Download Excel-compatible CSV with all columns'
    },
    {
      format: 'pdf',
      label: 'PDF',
      icon: FileText,
      className: 'border-[#9c1c15] bg-[#c6261c] text-white shadow-[0_8px_18px_-10px_rgba(198,38,28,.9)] hover:bg-[#aa2017]',
      title: 'Download watermarked PDF with all columns'
    },
    {
      format: 'doc',
      label: 'Word',
      icon: FileType,
      className: 'border-[#20467f] bg-[#2b579a] text-white shadow-[0_8px_18px_-10px_rgba(43,87,154,.9)] hover:bg-[#234a85]',
      title: 'Download watermarked Word document with all columns'
    }
  ];

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
      <section className="mx-auto w-full max-w-[1600px] px-6 py-8 max-sm:px-4 max-sm:py-5">
        {/* Official ApplyEmail record header */}
        <div className="relative overflow-hidden rounded-2xl border border-[#d8d2c1] bg-[linear-gradient(135deg,#fffdf8_0%,#f6f1e4_55%,#eef2e4_100%)] px-5 py-4 shadow-[0_10px_30px_-22px_rgba(26,24,19,.5)]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-6 -top-8 size-40 rounded-full border-[10px] border-[#218a5f]/[0.06]"
          />
          <div className="relative flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3.5">
              <LogoMark size={46} className="shrink-0 drop-shadow-[0_4px_8px_rgba(33,138,95,.18)]" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-[22px] font-semibold leading-none tracking-[-0.04em] text-[#144a33]">
                    ApplyEmail
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#218a5f] px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-[#fffdfa]">
                    <Glyph icon={ShieldCheck} size={10} /> Official record
                  </span>
                  <span className="inline-flex items-center rounded-full border border-[#ecc665] bg-[#fceecd] px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-[#735a17]">
                    Confidential
                  </span>
                </div>
                <p className="mt-1.5 truncate text-[11px] font-medium leading-4 text-[#6b6656] max-sm:whitespace-normal" title={ownerLabel || undefined}>
                  Outreach Register · Every sent email, resume and follow-up
                  {ownerLabel ? <> · Licensed to <span className="font-semibold text-[#218a5f]">{ownerLabel}</span></> : null}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-[#d8d2c1] bg-white/70 px-3 py-2 text-[10px] leading-4 text-[#5c584c]">
              <Glyph icon={Lock} size={14} className="shrink-0 text-[#218a5f]" />
              <span>
                <span className="block font-bold uppercase tracking-[0.1em] text-[#144a33]">Watermarked &amp; licensed</span>
                PDF &amp; Word carry the ApplyEmail seal. Do not copy or share.
              </span>
            </div>
          </div>
        </div>

        <div className="mt-7 flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="eyebrow">Outreach data</p>
            <h1 className="page-title">All details</h1>
            <p className="page-subtitle">
              Every sent email in one fully numbered table — person, role, company, email, phone, LinkedIn, resume
              sent and follow-up state. Export the identical columns to CSV, PDF or Word.
            </p>
          </div>
          <div className="grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={refreshing}
              title="Reload the register"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#ebbc40] bg-[#feefcb] px-4 text-sm font-semibold text-[#735a17] shadow-sm transition hover:-translate-y-0.5 hover:bg-[#feedc4] disabled:cursor-not-allowed disabled:opacity-55 max-sm:w-full"
            >
              <Glyph icon={RefreshCw} size={15} className={refreshing ? 'animate-spin' : ''} /> Refresh
            </button>
            {exportButtons.map((button) => (
              <button
                key={button.format}
                type="button"
                onClick={() => void handleExport(button.format)}
                disabled={exporting !== null || records.length === 0}
                title={button.title}
                className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-bold tracking-[0.01em] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 max-sm:w-full ${button.className}`}
              >
                <Glyph
                  icon={button.icon}
                  size={15}
                  className={exporting === button.format ? 'animate-pulse' : ''}
                />
                {exporting === button.format ? 'Preparing…' : button.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-5 gap-3 max-lg:grid-cols-3 max-sm:grid-cols-2">
          {stats.map((stat, index) => (
            <div key={stat.label} className={`stat-card animate-in !border-[#e4dfd2] hover:!border-[#90ddb0] ${index === stats.length - 1 && stats.length % 2 === 1 ? "max-sm:col-span-2" : ""}`}>
              <span
                className={`mb-2 grid size-8 place-items-center rounded-lg ring-1 ${stat.accent}`}
                aria-hidden="true"
              >
                <Glyph icon={stat.icon} size={15} />
              </span>
              <span className="stat-value">{loading ? '…' : stat.value}</span>
              <span className="stat-label">{stat.label}</span>
            </div>
          ))}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <label className="relative w-full max-w-md">
            <span className="sr-only">Search records</span>
            <Glyph
              icon={Search}
              size={16}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400"
            />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search any column: name, role, company, email, phone, LinkedIn, resume…"
              className="field-input !pl-10"
            />
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {filters.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setFilter(item.key)}
                className={`rounded-full border px-3 py-1.5 text-[11px] font-semibold transition ${
                  filter === item.key
                    ? 'border-[#218a5f] bg-[#218a5f] text-white shadow-sm'
                    : 'border-[#e5e1d7] bg-white text-neutral-600 hover:border-[#90ddb0] hover:bg-[#f7faf3]'
                }`}
              >
                {item.label}
                <span className={`ml-1.5 text-[10px] ${filter === item.key ? 'text-[#ceeddd]' : 'text-neutral-400'}`}>
                  {item.count}
                </span>
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="alert alert-error mt-5" role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => void load()} className="btn-ghost btn-sm !min-h-8 shrink-0">
              Retry
            </button>
          </div>
        )}

        <div className="relative mt-5 overflow-hidden rounded-2xl border border-[#ddd7c9] bg-white shadow-[0_12px_34px_-28px_rgba(26,24,19,.55)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ece7db] bg-[#faf8f2] px-4 py-3">
            <p className="inline-flex items-center gap-2 text-[12px] font-semibold text-neutral-700">
              <Glyph icon={Table2} size={14} className="text-[#218a5f]" />
              Showing {filtered.length} of {records.length} records
              <span className="hidden text-[10px] font-medium normal-case text-neutral-400 sm:inline">
                · all {22} columns, scroll sideways to view
              </span>
            </p>
            <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#6b6656]">
              <Glyph icon={ShieldCheck} size={12} className="text-[#218a5f]" />
              Official ApplyEmail register
              {data?.generatedAt ? <span className="text-neutral-400">· {formatDate(data.generatedAt)}</span> : null}
            </p>
          </div>

          {loading ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="h-9 animate-pulse rounded-lg bg-neutral-100" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="grid place-items-center px-6 py-16 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-[#f4f1e8] text-[#6b6656]">
                <Glyph icon={Table2} size={22} />
              </span>
              <p className="mt-4 text-sm font-semibold text-neutral-800">
                {records.length === 0 ? 'No sent emails yet' : 'No records match this search'}
              </p>
              <p className="mt-1 max-w-sm text-xs leading-5 text-neutral-500">
                {records.length === 0
                  ? 'Send an email from Quick send, a company page or a campaign and its full details will appear here.'
                  : 'Clear the search or switch the filter to see the rest of your outreach.'}
              </p>
              {records.length === 0 ? (
                <button type="button" onClick={() => navigate('/quick-send')} className="btn-primary btn-sm mt-4">
                  Quick send
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setFilter('ALL');
                  }}
                  className="btn-ghost btn-sm mt-4"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <>
              <p className="mb-2 text-[11px] font-medium text-[#7c7668] sm:hidden">Swipe sideways to see all 22 columns.</p>
              <div className="relative overflow-x-auto">
              {/* Subtle on-screen ApplyEmail watermark over the data area. */}
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 select-none overflow-hidden">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
                  <span
                    key={index}
                    className="absolute whitespace-nowrap font-display text-[26px] font-bold uppercase tracking-[0.22em] text-[#218a5f] opacity-[0.035]"
                    style={{ top: `${index * 16 - 2}%`, left: `${index % 2 === 0 ? -4 : 28}%`, transform: 'rotate(-18deg)' }}
                  >
                    ApplyEmail · Confidential · Do not copy
                  </span>
                ))}
              </div>
              <table className="relative z-[1] w-full min-w-[3360px] border-collapse text-left text-[12px]">
                <thead>
                  <tr>
                    <th scope="col" className={`${HEAD_CELL} w-16 text-center`}>S.No</th>
                    <th scope="col" className={HEAD_CELL}>Name</th>
                    <th scope="col" className={HEAD_CELL}>Role</th>
                    <th scope="col" className={HEAD_CELL}>Company</th>
                    <th scope="col" className={HEAD_CELL}>Industry</th>
                    <th scope="col" className={HEAD_CELL}>Website</th>
                    <th scope="col" className={HEAD_CELL}>Email</th>
                    <th scope="col" className={HEAD_CELL}>Other emails</th>
                    <th scope="col" className={HEAD_CELL}>Phone</th>
                    <th scope="col" className={HEAD_CELL}>LinkedIn</th>
                    <th scope="col" className={HEAD_CELL}>Subject</th>
                    <th scope="col" className={`${HEAD_CELL} text-center`}>Status</th>
                    <th scope="col" className={`${HEAD_CELL} text-center`}>Replied</th>
                    <th scope="col" className={HEAD_CELL}>Replied date</th>
                    <th scope="col" className={HEAD_CELL}>Sent date</th>
                    <th scope="col" className={`${HEAD_CELL} text-center`}>Resume attached</th>
                    <th scope="col" className={HEAD_CELL}>Resume file</th>
                    <th scope="col" className={HEAD_CELL}>Follow-up status</th>
                    <th scope="col" className={HEAD_CELL}>Follow-up date</th>
                    <th scope="col" className={HEAD_CELL}>Campaign</th>
                    <th scope="col" className={HEAD_CELL}>Source</th>
                    <th scope="col" className={HEAD_CELL}>Licensed to</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#efebe1]">
                  {filtered.map((record, rowIndex) => {
                    const tone = statusTone(record);
                    const followUp = followUpStatus(record);
                    const otherEmails = record.emails.filter((email) => email !== record.email);
                    return (
                      <tr
                        key={record.id}
                        className={`${rowIndex % 2 === 0 ? 'bg-white' : 'bg-[#fbf9f4]'} transition-colors hover:bg-[#eaf8f0]`}
                      >
                        <td className={`${CELL} text-center text-[12px] font-bold tabular-nums text-[#218a5f]`}>
                          {rowIndex + 1}
                        </td>
                        <td className={`${CELL} min-w-[170px]`}>
                          <p className="font-bold text-neutral-900">{record.name}</p>
                        </td>
                        <td className={`${CELL} min-w-[150px] max-w-[200px] text-neutral-700`}>
                          {record.position || <span className="text-neutral-400">—</span>}
                        </td>
                        <td className={`${CELL} min-w-[160px]`}>
                          {record.company ? (
                            <span className="font-semibold text-neutral-800">{record.company}</span>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className={`${CELL} min-w-[120px] text-neutral-600`}>
                          {record.industry || <span className="text-neutral-400">—</span>}
                        </td>
                        <td className={`${CELL} min-w-[160px] max-w-[200px]`}>
                          {record.website ? (
                            <a
                              href={externalUrl(record.website)}
                              target="_blank"
                              rel="noreferrer"
                              title={record.website}
                              className="inline-flex max-w-[180px] items-center gap-1 truncate text-[11px] font-medium text-[#229c67] hover:underline"
                            >
                              {hostOf(record.website)} <Glyph icon={ExternalLink} size={10} className="shrink-0" />
                            </a>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className={`${CELL} min-w-[210px]`}>
                          {record.email ? (
                            <a
                              href={`mailto:${record.email}`}
                              className="inline-flex max-w-[230px] items-center gap-1.5 truncate text-[#196847] hover:underline"
                              title={record.email}
                            >
                              <Glyph icon={Mail} size={11} className="shrink-0 text-neutral-400" />
                              {record.email}
                            </a>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className={`${CELL} min-w-[180px] max-w-[230px] text-[11px] leading-5 text-neutral-600`}>
                          {otherEmails.length > 0 ? otherEmails.join(', ') : <span className="text-neutral-400">—</span>}
                        </td>
                        <td className={`${CELL} min-w-[135px]`}>
                          {record.phone ? (
                            <a
                              href={`tel:${record.phone}`}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap text-neutral-700 hover:text-[#218a5f] hover:underline"
                            >
                              <Glyph icon={Phone} size={11} className="shrink-0 text-neutral-400" /> {record.phone}
                            </a>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className={`${CELL} min-w-[185px]`}>
                          {record.linkedinUrl ? (
                            <a
                              href={externalUrl(record.linkedinUrl)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex max-w-[210px] items-center gap-1.5 truncate text-[#0a66c2] hover:underline"
                              title={record.linkedinUrl}
                            >
                              <LinkedInIcon />
                              <span className="truncate">View profile</span>
                            </a>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className={`${CELL} min-w-[240px] max-w-[300px] text-[11px] leading-5 text-neutral-700`}>
                          {record.subject || <span className="text-neutral-400">—</span>}
                        </td>
                        <td className={`${CELL} min-w-[100px] text-center`}>
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1 ${
                              tone === 'replied'
                                ? 'bg-[#dff5e9] text-[#218a5f] ring-[#b1eecd]'
                                : tone === 'failed'
                                  ? 'bg-rose-50 text-rose-700 ring-rose-200'
                                  : 'bg-sky-50 text-sky-700 ring-sky-200'
                            }`}
                          >
                            {record.replied ? 'Replied' : record.status}
                          </span>
                        </td>
                        <td className={`${CELL} min-w-[85px] text-center`}>
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${
                              record.replied
                                ? 'bg-[#e0f5f1] text-[#178670] ring-[#a8ecde]'
                                : 'bg-neutral-100 text-neutral-500 ring-neutral-200'
                            }`}
                          >
                            {record.replied ? 'Yes' : 'No'}
                          </span>
                        </td>
                        <td className={`${CELL} min-w-[145px] whitespace-nowrap text-[11px] tabular-nums text-neutral-600`}>
                          {formatDate(record.repliedAt)}
                        </td>
                        <td className={`${CELL} min-w-[145px] whitespace-nowrap text-[11px] tabular-nums text-neutral-600`}>
                          {formatDate(record.sentAt)}
                        </td>
                        <td className={`${CELL} min-w-[105px] text-center`}>
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${
                              record.resumeAttached
                                ? 'bg-[#e6f0f9] text-[#2c5c86] ring-[#bfd7ea]'
                                : 'bg-neutral-100 text-neutral-500 ring-neutral-200'
                            }`}
                          >
                            {record.resumeAttached ? 'Yes' : 'No'}
                          </span>
                        </td>
                        <td className={`${CELL} min-w-[195px] max-w-[240px]`}>
                          {record.resumeAttached ? (
                            <a
                              href={resumeDownloadUrl}
                              className="inline-flex max-w-[220px] items-center gap-1.5 text-[11px] font-medium text-[#2c5c86] hover:underline"
                              title={`Download ${record.resumeFileName || 'resume'}`}
                            >
                              <Glyph icon={Paperclip} size={11} className="shrink-0" />
                              <span className="truncate">{record.resumeFileName || 'Attached resume'}</span>
                            </a>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className={`${CELL} min-w-[125px]`}>
                          <span
                            className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${followUpTone(followUp.tone)}`}
                          >
                            {followUp.text}
                          </span>
                        </td>
                        <td className={`${CELL} min-w-[145px] whitespace-nowrap text-[11px] tabular-nums text-neutral-600`}>
                          {followUpDate(record)}
                        </td>
                        <td className={`${CELL} min-w-[145px] max-w-[190px] text-[11px] leading-5 text-neutral-700`}>
                          {record.campaignName || <span className="text-neutral-400">—</span>}
                        </td>
                        <td className={`${CELL} min-w-[105px]`}>
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#f3f1e9] px-2 py-0.5 text-[10px] font-semibold text-[#5f5a4d]">
                            ApplyEmail
                          </span>
                        </td>
                        <td className={`${CELL} min-w-[200px] max-w-[250px] text-[11px] leading-5 text-[#5f5a4d]`}>
                          <span className="inline-flex items-start gap-1">
                            <Glyph icon={Lock} size={10} className="mt-1 shrink-0 text-[#218a5f]" />
                            <span className="break-words">{ownerLabel || 'ApplyEmail account'}</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dfd1] bg-[#faf8f2] px-4 py-3 text-[11px] leading-5 text-[#5f5a4d]">
          <p className="inline-flex items-start gap-2">
            <Glyph icon={Download} size={13} className="mt-0.5 shrink-0 text-[#218a5f]" />
            <span>
              CSV, PDF and Word exports include every record and all 22 columns above — S.No through Licensed to —
              regardless of the current search or filter. PDF and Word are watermarked and stamped with your
              ApplyEmail license.
            </span>
          </p>
          <p className="inline-flex items-center gap-1.5 font-semibold text-[#218a5f] max-sm:whitespace-normal">
            <Glyph icon={Lock} size={12} /> Unauthorized copying, sharing or resale prohibited.
          </p>
        </div>
      </section>
    </main>
  );
}
