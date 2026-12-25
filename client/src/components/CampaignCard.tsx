import type { Campaign } from '../lib/campaigns-api';
import { ArrowRight } from './Icons.js';

interface CampaignCardProps {
  campaign: Campaign;
  onView: (campaign: Campaign) => void;
}

const statusStyles: Record<string, string> = {
  DRAFT: 'bg-neutral-100 text-neutral-700 ring-neutral-200',
  SCHEDULED: 'bg-sky-50 text-sky-800 ring-sky-200',
  RUNNING: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  PAUSED: 'bg-amber-50 text-amber-800 ring-amber-200',
  COMPLETED: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  CANCELLED: 'bg-neutral-100 text-neutral-500 ring-neutral-200'
};

const statusDot: Record<string, string> = {
  DRAFT: 'bg-neutral-400',
  SCHEDULED: 'bg-sky-500',
  RUNNING: 'bg-emerald-500',
  PAUSED: 'bg-amber-500',
  COMPLETED: 'bg-indigo-500',
  CANCELLED: 'bg-neutral-300'
};

export default function CampaignCard({ campaign, onView }: CampaignCardProps) {
  const company = campaign.company ?? campaign.contacts?.[0]?.contact.companyLead ?? null;
  const replyRate = campaign.sentCount > 0
    ? Math.round((campaign.replyCount / campaign.sentCount) * 100)
    : 0;
  const progress = campaign.targetCount > 0
    ? Math.min(100, Math.round((campaign.sentCount / campaign.targetCount) * 100))
    : 0;

  return (
    <article
      className="card-dark group relative cursor-pointer overflow-hidden p-5 shadow-sm outline-none animate-in focus-visible:ring-2 focus-visible:ring-[#26a665] focus-visible:ring-offset-2"
      onClick={() => onView(campaign)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onView(campaign);
        }
      }}
      role="button"
      tabIndex={0}
    >
      <span className={`absolute inset-x-0 top-0 h-0.5 ${statusDot[campaign.status] ?? statusDot.DRAFT}`} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold text-neutral-900">{campaign.name}</h3>
          {company && (
            <p className="mt-0.5 truncate text-[11px] font-semibold uppercase tracking-[.12em] text-[#29a364]">
              {company.name}
            </p>
          )}
          <p className="mt-1 line-clamp-1 text-sm text-neutral-600">{campaign.subject}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold ring-1 ring-inset ${statusStyles[campaign.status] ?? statusStyles.DRAFT}`}>
          {campaign.status}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-[#f6f2e9] px-3 py-2.5">
          <p className="text-xl font-semibold tracking-tight text-neutral-900">{campaign.sentCount}</p>
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">Sent</p>
        </div>
        <div className="rounded-xl bg-[#f6f2e9] px-3 py-2.5">
          <p className="text-xl font-semibold tracking-tight text-neutral-900">{campaign.replyCount}</p>
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">Replies</p>
        </div>
        <div className="rounded-xl bg-[#f6f2e9] px-3 py-2.5">
          <p className="text-xl font-semibold tracking-tight text-neutral-900">{replyRate}%</p>
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">Reply rate</p>
        </div>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between text-[11px] text-neutral-500">
          <span>{campaign.sentCount} of {campaign.targetCount} sent</span>
          <span>{progress}%</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-100">
          <div
            className="h-full rounded-full bg-neutral-700 transition-[width] duration-500"
            style={{ width: `${progress}%` }}
          />
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500">
          <span>{campaign.targetCount} contacts</span>
          <span aria-hidden="true">·</span>
          <span>{new Date(campaign.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
          {campaign.followUpEnabled && (
            <span className="rounded-full bg-neutral-100 px-2 py-0.5 font-medium text-neutral-600">
              Follow-ups on
            </span>
          )}
        </div>
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-800 transition group-hover:gap-2">
          View <ArrowRight />
        </span>
      </div>
    </article>
  );
}
