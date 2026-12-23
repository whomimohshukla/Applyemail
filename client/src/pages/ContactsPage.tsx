import { useEffect, useRef, useState } from 'react';
import { getContacts, enrichContact, setPrimaryEmail, type Contact, type ContactsStats } from '../lib/contacts-api';
import { toast } from '../lib/feedback.js';
import { getBillingSummary } from '../lib/billing-api';
import ContactCard from '../components/ContactCard';
import { ArrowRight, LinkedInIcon } from '../components/Icons.js';
import { Glyph } from '../components/Glyph.js';
import { Building2, ChevronLeft, ChevronRight, Plus, Search, UsersRound } from 'lucide-react';
import { BadgeCheck, Shield, Sparkles } from 'lucide-react';

type ContactFilter = 'ALL' | 'VERIFIED' | 'READY' | 'MISSING';

const CONTACTS_PER_PAGE = 10;

export default function ContactsPage({ navigate }: { navigate: (path: string, state?: any) => void }) {
  // `contacts` holds only the current server page — search, filtering,
  // counting, and stats all happen in Postgres now, so the directory stays
  // fast no matter how many contacts accumulate.
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [stats, setStats] = useState<ContactsStats>({ total: 0, verified: 0, ready: 0, companies: 0 });
  const [totalFiltered, setTotalFiltered] = useState(0);
  const [serverPageCount, setServerPageCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [premium, setPremium] = useState(false);
  const [selectedContacts, setSelectedContacts] = useState<Set<string>>(new Set());
  const [showEnrichForm, setShowEnrichForm] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filter, setFilter] = useState<ContactFilter>('ALL');
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [primarySavingId, setPrimarySavingId] = useState('');
  const requestSeq = useRef(0);
  const hasLoadedOnce = useRef(false);

  // Plan state and the contacts list are independent — fetch them in
  // parallel instead of waiting for billing before touching contacts.
  useEffect(() => {
    void getBillingSummary()
      .then((summary) => setPremium(summary.premium))
      .catch(() => undefined);
  }, []);

  // Debounce typing so we don't fire a server search per keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  // A new search or filter starts from the first page again.
  useEffect(() => {
    setPage(1);
  }, [debouncedQuery, filter]);

  useEffect(() => {
    const seq = ++requestSeq.current;
    let cancelled = false;
    if (hasLoadedOnce.current) setRefreshing(true);
    void (async () => {
      try {
        const result = await getContacts({
          page,
          limit: CONTACTS_PER_PAGE,
          q: debouncedQuery || undefined,
          filter
        });
        if (cancelled || seq !== requestSeq.current) return;
        const rows = result.contacts ?? [];
        setContacts(rows);
        setTotalFiltered(result.total ?? rows.length);
        setServerPageCount(result.pageCount ?? 1);
        if (result.stats) setStats(result.stats);
        hasLoadedOnce.current = true;
        if (result.pageCount && page > result.pageCount) setPage(result.pageCount);
      } catch (loadError) {
        if (cancelled || seq !== requestSeq.current) return;
        setError(loadError instanceof Error ? loadError.message : 'Failed to load contacts.');
      } finally {
        if (!cancelled && seq === requestSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [page, debouncedQuery, filter, refreshKey]);

  async function changeSendingEmail(contact: Contact, email: string) {
    if (email === contact.email || primarySavingId) return;
    setPrimarySavingId(contact.id);
    setError('');
    try {
      const { contact: updated } = await setPrimaryEmail(contact.id, email);
      setContacts((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      toast.success(`Sending to ${contact.fullName} now uses ${email}.`);
    } catch (changeError) {
      const message = changeError instanceof Error ? changeError.message : 'Could not change the sending email.';
      setError(message);
      toast.error(message);
    } finally {
      setPrimarySavingId('');
    }
  }

  async function handleEnrich() {
    if (!linkedinUrl.trim()) {
      setError('Enter a LinkedIn profile URL first.');
      return;
    }

    setEnriching(true);
    setError('');
    setNotice('');
    try {
      const result = await enrichContact({ linkedinUrl: linkedinUrl.trim() });
      // The new contact lives on the server now; jump back to an unfiltered
      // first page and refetch rather than splicing it into a paged list.
      setQuery('');
      setDebouncedQuery('');
      setFilter('ALL');
      setPage(1);
      setRefreshKey((current) => current + 1);
      setLinkedinUrl('');
      setShowEnrichForm(false);
      setNotice(`Contact found${result.creditsUsed ? ` · ${result.creditsUsed} credit(s) used` : ''}.`);
      toast.success(`Contact found${result.creditsUsed ? ` · ${result.creditsUsed} credit(s) used` : ''}.`);
    } catch (enrichError) {
      setError(enrichError instanceof Error ? enrichError.message : 'Failed to find contact.');
      toast.error(enrichError instanceof Error ? enrichError.message : 'Failed to find contact.');
    } finally {
      setEnriching(false);
    }
  }

  function toggleSelect(contact: Contact) {
    setSelectedContacts((current) => {
      const next = new Set(current);
      if (next.has(contact.id)) {
        next.delete(contact.id);
      } else {
        next.add(contact.id);
      }
      return next;
    });
  }

  function handleCreateCampaign() {
    if (selectedContacts.size === 0) {
      setError('Select at least one contact first.');
      return;
    }
    navigate('/campaigns/create', { contactIds: Array.from(selectedContacts) });
  }

  const pageCount = serverPageCount;
  const currentPage = Math.min(page, pageCount);
  const pageStart = totalFiltered === 0 ? 0 : (currentPage - 1) * CONTACTS_PER_PAGE + 1;
  const pageEnd = Math.min(currentPage * CONTACTS_PER_PAGE, totalFiltered);

  function goToPage(next: number) {
    setPage(Math.max(1, Math.min(pageCount, next)));
    document.getElementById('contacts-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-28 text-neutral-900">

      <section className="mx-auto w-full max-w-6xl px-6 py-9 max-sm:px-4 max-sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="eyebrow">People directory</p>
            <h1 className="page-title">Your contacts</h1>
            <p className="page-subtitle">
              Everyone you have discovered across companies. Pick people, then build a campaign in one flow.
            </p>
          </div>
          <div className="contacts-header-actions flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <button
              type="button"
              onClick={() => navigate('/companies')}
              className="btn-ghost !min-h-11 !text-sm max-sm:flex-1 max-sm:justify-center"
            >
              <Glyph icon={Building2} size={15} /> Companies
            </button>
            <button
              type="button"
              onClick={() => { setShowEnrichForm((open) => !open); setError(''); }}
              className="btn-primary !min-h-11 !text-sm max-sm:flex-1 max-sm:justify-center"
            >
              <Glyph icon={Plus} size={16} strokeWidth={2.2} /> Add contact
            </button>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-4 gap-3 max-sm:grid-cols-2">
          {[
            { label: 'Total contacts', value: stats.total, accent: 'stat-accent' },
            { label: 'Verified', value: stats.verified, accent: 'stat-accent stat-accent-green' },
            { label: 'Ready to email', value: stats.ready, accent: 'stat-accent stat-accent-coral' },
            { label: 'Companies', value: stats.companies, accent: 'stat-accent stat-accent-aqua' }
          ].map((stat) => (
            <div key={stat.label} className="stat-card animate-in">
              <span className={stat.accent} aria-hidden="true" />
              <span className="stat-value">{stat.value}</span>
              <span className="stat-label">{stat.label}</span>
            </div>
          ))}
        </div>

        {showEnrichForm && (
          <section className="card-dark animate-in mt-5 rounded-2xl border border-indigo-100 bg-indigo-50 p-5 shadow-sm">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white text-neutral-700 shadow-sm">
                <LinkedInIcon />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-semibold tracking-[-0.01em] text-neutral-900">Find a contact by LinkedIn</h2>
                <p className="mt-0.5 text-xs text-neutral-500">Runs one ContactOut lookup for that profile.</p>
                {!premium && (
                  <p className="mt-2 rounded-lg border border-[#f6dfa0] bg-[#fefaee] px-3 py-2 text-[12px] leading-5 text-[#75561f]">
                    Finding contacts needs Starter or Pro.{" "}
                    <button type="button" onClick={() => navigate('/billing')} className="font-semibold underline underline-offset-2">
                      See plans
                    </button>
                  </p>
                )}
                <form
                  className="mt-3 flex flex-wrap items-center gap-2"
                  onSubmit={(event) => { event.preventDefault(); void handleEnrich(); }}
                >
                  <input
                    type="url"
                    value={linkedinUrl}
                    onChange={(event) => setLinkedinUrl(event.target.value)}
                    placeholder="https://linkedin.com/in/johndoe"
                    className="field-input min-w-52 flex-1"
                    disabled={enriching || !premium}
                  />
                  <button
                    type="submit"
                    disabled={enriching || !premium}
                    className="btn-primary !min-h-11 !text-sm max-sm:w-full max-sm:justify-center"
                    aria-busy={enriching}
                  >
                    {enriching ? (
                      <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
                    ) : (
                      <Glyph icon={Search} size={15} />
                    )}
                    {enriching ? "Finding contact… this can take a few seconds" : "Find contact"}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowEnrichForm(false); setLinkedinUrl(''); }}
                    className="btn-ghost !min-h-11 !text-sm"
                  >
                    Cancel
                  </button>
                </form>
              </div>
            </div>
          </section>
        )}

        {(error || notice) && (
          <div
            className={`mt-5 ${error ? 'alert alert-error' : 'alert alert-success'}`}
            role={error ? 'alert' : 'status'}
          >
            <p>{error || notice}</p>
            <div className="flex shrink-0 items-center gap-1">
              {error && contacts.length === 0 && (
                <button type="button" className="alert-dismiss" onClick={() => setRefreshKey((current) => current + 1)}>Retry</button>
              )}
              <button
                type="button"
                className="alert-dismiss"
                onClick={() => { setError(''); setNotice(''); }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <div className="toolbar mt-6">
          <label className="sr-only" htmlFor="contact-search">Search contacts</label>
          <span className="relative min-w-48 flex-1 max-md:min-w-full">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true"><Glyph icon={Search} size={16} /></span>
            <input
              id="contact-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, role, or email"
              className="field-input w-full !pl-10"
            />
          </span>
          <div className="contacts-filter-pills flex flex-wrap gap-1.5">
            {([
              ['ALL', 'All'],
              ['READY', 'Ready'],
              ['VERIFIED', 'Verified'],
              ['MISSING', 'Missing email']
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
                className={`pill ${filter === value ? 'pill-active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="toolbar-count" aria-live="polite">
            {totalFiltered === 0
              ? '0 people'
              : pageCount > 1
                ? `${pageStart}–${pageEnd} of ${totalFiltered} people`
                : `${totalFiltered} ${totalFiltered === 1 ? 'person' : 'people'}`}
          </span>
        </div>

        {loading ? (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="animate-pulse rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex gap-3">
                  <div className="size-12 rounded-full bg-slate-100" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-1/2 rounded bg-slate-100" />
                    <div className="h-3 w-2/3 rounded bg-slate-100" />
                  </div>
                </div>
                <div className="mt-4 h-20 rounded-xl bg-slate-50" />
              </div>
            ))}
          </div>
        ) : error && contacts.length === 0 ? null : contacts.length === 0 ? (
          <div className="empty-state mt-5">
            <span className="empty-icon" aria-hidden="true"><Glyph icon={UsersRound} size={22} /></span>
            <h2 className="empty-title">
              {stats.total ? 'No contacts match this view' : 'No contacts yet'}
            </h2>
            <p className="empty-copy">
              {stats.total
                ? 'Try another search or filter.'
                : 'Open a company from your research matches and find its decision-makers. They will appear here automatically.'}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2 max-sm:flex-col max-sm:items-stretch">
              <button
                type="button"
                onClick={() => navigate('/companies')}
                className="btn-primary btn-sm max-sm:w-full max-sm:justify-center"
              >
                Go to companies <ArrowRight />
              </button>
              <button
                type="button"
                onClick={() => navigate('/workspace')}
                className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center"
              >
                Run a search
              </button>
            </div>
          </div>
        ) : (
          <>
            <div id="contacts-list" className={`mt-5 grid grid-cols-1 scroll-mt-24 gap-4 transition-opacity md:grid-cols-2 ${refreshing ? 'opacity-60' : ''}`} aria-busy={refreshing}>
              {contacts.map((contact) => (
                <ContactCard
                  key={contact.id}
                  contact={contact}
                  onSelect={toggleSelect}
                  selected={selectedContacts.has(contact.id)}
                  onPrimaryEmailChange={changeSendingEmail}
                  primaryEmailBusy={primarySavingId === contact.id}
                />
              ))}
            </div>

            {pageCount > 1 && (
              <nav className="mt-6 flex flex-wrap items-center justify-center gap-2" aria-label="Contact pages">
                <button
                  type="button"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage === 1}
                  className="btn-ghost btn-sm disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Glyph icon={ChevronLeft} size={15} /> Previous
                </button>
                {pageCount <= 8 ? (
                  Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => (
                    <button
                      key={pageNumber}
                      type="button"
                      onClick={() => goToPage(pageNumber)}
                      aria-current={pageNumber === currentPage ? 'page' : undefined}
                      className={`${pageNumber === currentPage ? 'btn-primary' : 'btn-ghost'} btn-sm !min-w-10`}
                    >
                      {pageNumber}
                    </button>
                  ))
                ) : (
                  <span className="px-3 text-sm font-medium text-neutral-600">Page {currentPage} of {pageCount}</span>
                )}
                <button
                  type="button"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage === pageCount}
                  className="btn-ghost btn-sm disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next <Glyph icon={ChevronRight} size={15} />
                </button>
              </nav>
            )}
          </>
        )}
      </section>

      {selectedContacts.size > 0 && (
        <div className="workspace-bottom-bar fixed bottom-0 right-0 z-40 border-t border-neutral-200 bg-white/95 px-4 py-3 shadow-[0_-12px_40px_-24px_rgba(21,19,15,.4)] backdrop-blur">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-neutral-700">
              <span className="font-semibold text-neutral-900">{selectedContacts.size}</span> selected for your campaign
            </p>
            <div className="flex items-center gap-2 max-sm:w-full">
              <button
                type="button"
                onClick={() => setSelectedContacts(new Set())}
                className="btn-ghost btn-sm max-sm:flex-1 max-sm:justify-center"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={handleCreateCampaign}
                className="btn-primary btn-sm max-sm:flex-1 max-sm:justify-center"
              >
                Create campaign ({selectedContacts.size}) <ArrowRight />
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
