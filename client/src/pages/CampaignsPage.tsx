import { useEffect, useMemo, useState } from 'react';
import { getCampaigns, type Campaign } from '../lib/campaigns-api';
import CampaignCard from '../components/CampaignCard';
import { ArrowRight } from '../components/Icons.js';
import { Glyph } from '../components/Glyph.js';
import { ListPlus, Mail, MailCheck, Plus, Users } from 'lucide-react';
import { toast } from '../lib/feedback.js';

const filters = ['', 'DRAFT', 'RUNNING', 'PAUSED', 'COMPLETED'] as const;

export default function CampaignsPage({ navigate }: { navigate: (path: string) => void }) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('');
  const [error, setError] = useState('');

  useEffect(() => {
    void loadCampaigns();
  }, []);

  async function loadCampaigns() {
    setLoading(true);
    setError('');
    try {
      // Fetch every campaign once; filtering stays instant and the stat
      // totals never shrink just because a status pill is selected.
      const { campaigns: fetchedCampaigns } = await getCampaigns();
      setCampaigns(fetchedCampaigns);
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : 'Failed to load campaigns.';
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  function handleViewCampaign(campaign: Campaign) {
    navigate(`/campaigns/${campaign.id}`);
  }

  const stats = useMemo(() => {
    const running = campaigns.filter((campaign) => campaign.status === 'RUNNING').length;
    const sent = campaigns.reduce((total, campaign) => total + campaign.sentCount, 0);
    const replies = campaigns.reduce((total, campaign) => total + campaign.replyCount, 0);
    return { total: campaigns.length, running, sent, replies };
  }, [campaigns]);

  const visibleCampaigns = useMemo(
    () => (filter ? campaigns.filter((campaign) => campaign.status === filter) : campaigns),
    [campaigns, filter]
  );

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">

      <section className="mx-auto w-full max-w-6xl px-6 py-9 max-sm:px-4 max-sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="eyebrow">Outreach campaigns</p>
            <h1 className="page-title">Campaigns</h1>
            <p className="page-subtitle">
              On Starter and Pro, build a sequence from your contacts, send it from Gmail, and track replies and follow-ups in one place.
            </p>
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            <button
              type="button"
              onClick={() => navigate('/sent')}
              className="btn-ghost !min-h-11 w-full whitespace-nowrap !text-sm max-sm:justify-center sm:w-auto"
            >
              <Glyph icon={MailCheck} size={15} /> Sent
            </button>
            <button
              type="button"
              onClick={() => navigate('/contacts')}
              className="btn-ghost !min-h-11 w-full whitespace-nowrap !text-sm max-sm:justify-center sm:w-auto"
            >
              <Glyph icon={Users} size={15} /> Contacts
            </button>
            <button
              type="button"
              onClick={() => navigate('/campaigns/create?mode=bulk')}
              className="btn-secondary !min-h-11 w-full whitespace-nowrap !text-sm max-sm:justify-center sm:w-auto"
            >
              <Glyph icon={ListPlus} size={15} /> Bulk email list
            </button>
            <button
              type="button"
              onClick={() => navigate('/campaigns/create')}
              className="btn-primary !min-h-11 w-full whitespace-nowrap !text-sm max-sm:justify-center sm:w-auto"
            >
              <Glyph icon={Plus} size={16} strokeWidth={2.2} /> New campaign
            </button>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-4 gap-3 max-sm:grid-cols-2">
          {[
            { label: 'Campaigns', value: stats.total, accent: 'stat-accent' },
            { label: 'Running', value: stats.running, accent: 'stat-accent stat-accent-green' },
            { label: 'Emails sent', value: stats.sent, accent: 'stat-accent stat-accent-coral' },
            { label: 'Replies', value: stats.replies, accent: 'stat-accent stat-accent-cream' }
          ].map((stat) => (
            <div key={stat.label} className="stat-card animate-in">
              <span className={stat.accent} aria-hidden="true" />
              <span className="stat-value">{stat.value}</span>
              <span className="stat-label">{stat.label}</span>
            </div>
          ))}
        </div>

        <div
          role="group"
          aria-label="Filter campaigns by status"
          className="mt-6 flex flex-wrap items-center gap-2"
        >
          {filters.map((value) => (
            <button
              key={value || 'ALL'}
              type="button"
              onClick={() => setFilter(value)}
              aria-pressed={filter === value}
              className={`pill shrink-0 ${filter === value ? 'pill-active' : ''}`}
            >
              {value || 'All'}
              <span className="pill-count">
                {value ? campaigns.filter((campaign) => campaign.status === value).length : campaigns.length}
              </span>
            </button>
          ))}
        </div>

        {error && (
          <div className="alert alert-error mt-5" role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => void loadCampaigns()} className="alert-dismiss">
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="animate-pulse rounded-2xl border border-slate-200 bg-white p-5">
                <div className="h-4 w-1/3 rounded bg-slate-100" />
                <div className="mt-2 h-3 w-2/3 rounded bg-slate-100" />
                <div className="mt-4 grid grid-cols-3 gap-2">
                  {[0, 1, 2].map((cell) => <div key={cell} className="h-16 rounded-xl bg-slate-50" />)}
                </div>
              </div>
            ))}
          </div>
        ) : error ? null : visibleCampaigns.length === 0 ? (
          <div className="empty-state mt-5">
            <span className="empty-icon" aria-hidden="true"><Glyph icon={Mail} size={22} /></span>
            <h2 className="empty-title">
              {campaigns.length === 0 ? 'No campaigns yet' : `No ${filter.toLowerCase()} campaigns`}
            </h2>
            <p className="empty-copy">
              {campaigns.length === 0
                ? 'Choose one company, pick its people, and let ApplyEmail write a company-aligned email you can edit person by person before sending from your Gmail account.'
                : `You have ${campaigns.length} ${campaigns.length === 1 ? 'campaign' : 'campaigns'}, but none currently in this state.`}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2 max-sm:flex-col max-sm:items-stretch">
              {campaigns.length === 0 ? (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/campaigns/create')}
                    className="btn-primary btn-sm max-sm:w-full max-sm:justify-center"
                  >
                    Create campaign <ArrowRight />
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/contacts')}
                    className="btn-ghost btn-sm max-sm:w-full max-sm:justify-center"
                  >
                    View contacts
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  className="btn-primary btn-sm max-sm:w-full max-sm:justify-center"
                >
                  Show all campaigns
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {visibleCampaigns.map((campaign) => (
              <CampaignCard key={campaign.id} campaign={campaign} onView={handleViewCampaign} />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
