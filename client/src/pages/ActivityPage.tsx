import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  MailCheck,
  MessageSquare,
  RefreshCw,
  Send,
  Sparkles,
  Target
} from "lucide-react";
import { request } from "../lib/api.js";
import { getCampaigns, type Campaign } from "../lib/campaigns-api.js";
import { getRecords, type OutreachRecords } from "../lib/records-api.js";
import { getInboxActivity, type InboxActivityItem, type InboxActivityResponse } from "../lib/inbox-api.js";
import type { CompanyLead, ResearchRunSummary } from "../types/research.js";
import {
  ActivityTimeline,
  EmptyState,
  FilterBar,
  LoadingSkeleton,
  MetricCard,
  PageHeader,
  SearchInput,
  StatusBadge,
  Tabs,
  formatDate,
  timeAgo,
  type TimelineItem
} from "../components/app/ui.js";

type ActivityFilter = "all" | "replies" | "followups" | "scheduled";

const FILTER_TYPES: Record<ActivityFilter, InboxActivityItem["type"][] | null> = {
  all: null,
  replies: ["reply_received"],
  followups: ["follow_up_sent", "needs_follow_up", "follow_up_closed"],
  scheduled: ["follow_up_scheduled"]
};

function iconFor(type: string) {
  switch (type) {
    case "reply_received":
      return MessageSquare;
    case "follow_up_sent":
      return MailCheck;
    case "follow_up_scheduled":
      return CalendarClock;
    case "needs_follow_up":
      return Clock;
    default:
      return CheckCircle2;
  }
}

export function ActivityPage({ navigate }: { navigate: (path: string, state?: unknown) => void }) {
  const [activity, setActivity] = useState<InboxActivityResponse | null>(null);
  const [records, setRecords] = useState<OutreachRecords | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [runs, setRuns] = useState<ResearchRunSummary[]>([]);
  const [leads, setLeads] = useState<CompanyLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const results = await Promise.allSettled([
        getInboxActivity(),
        getRecords(),
        getCampaigns(),
        request<{ runs: ResearchRunSummary[] }>("/research/runs"),
        request<{ leads: CompanyLead[] }>("/research/leads")
      ]);
      const [activityResult, recordsResult, campaignsResult, runsResult, leadsResult] = results;
      if (results.every((result) => result.status === "rejected")) {
        throw new Error("Could not load your activity right now.");
      }
      if (activityResult.status === "fulfilled") setActivity(activityResult.value);
      if (recordsResult.status === "fulfilled") setRecords(recordsResult.value);
      if (campaignsResult.status === "fulfilled") setCampaigns(campaignsResult.value.campaigns ?? []);
      if (runsResult.status === "fulfilled") setRuns(runsResult.value.runs ?? []);
      if (leadsResult.status === "fulfilled") setLeads(leadsResult.value.leads ?? []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load your activity.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const recentActivity = activity?.recent ?? [];

  const filterCounts = useMemo<Record<ActivityFilter, number>>(() => {
    const counts: Record<ActivityFilter, number> = { all: recentActivity.length, replies: 0, followups: 0, scheduled: 0 };
    for (const item of recentActivity) {
      if (item.type === "reply_received") counts.replies += 1;
      if (item.type === "follow_up_scheduled") counts.scheduled += 1;
      if (["follow_up_sent", "needs_follow_up", "follow_up_closed"].includes(item.type)) counts.followups += 1;
    }
    return counts;
  }, [recentActivity]);

  const filteredActivity = useMemo(() => {
    const allowed = FILTER_TYPES[filter];
    const needle = query.trim().toLowerCase();
    return recentActivity.filter((item) => {
      if (allowed && !allowed.includes(item.type)) return false;
      if (!needle) return true;
      return `${item.title} ${item.description}`.toLowerCase().includes(needle);
    });
  }, [filter, query, recentActivity]);

  const timelineItems = useMemo<TimelineItem[]>(
    () =>
      filteredActivity.map((item) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        at: item.at,
        icon: iconFor(item.type),
        onClick: () => navigate(item.href)
      })),
    [filteredActivity, navigate]
  );

  const recentRecords = useMemo(
    () =>
      [...(records?.records ?? [])]
        .sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime())
        .slice(0, 6),
    [records]
  );

  const recentRuns = useMemo(
    () =>
      [...runs]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 5),
    [runs]
  );

  const sent = records?.totals.records ?? 0;
  const replies = records?.totals.replies ?? 0;
  const replyRate = sent > 0 ? Math.round((replies / sent) * 100) : 0;
  const activeCampaigns = campaigns.filter((campaign) => campaign.status === "RUNNING" || campaign.status === "SCHEDULED").length;

  return (
    <main className="ae-page">
      <PageHeader
        eyebrow="Workspace"
        title="Activity"
        description="Outreach activity, replies and research history from your workspace."
        actions={
          <button type="button" className="ae-btn ae-btn-outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={14} aria-hidden="true" /> {loading ? "Refreshing…" : "Refresh"}
          </button>
        }
      />

      {error && (
        <div className="ae-alert is-error" role="alert">
          <span>{error}</span>
          <button type="button" className="ae-btn ae-btn-sm ae-btn-outline" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {loading && !activity ? (
        <LoadingSkeleton rows={3} height={110} />
      ) : (
        <>
          <section className="ae-metrics" aria-label="Outreach analytics">
            <MetricCard
              label="Emails sent"
              value={sent}
              icon={Send}
              tone="green"
              hint={`${records?.totals.people ?? 0} people · ${records?.totals.companies ?? 0} companies`}
              onClick={() => navigate("/sent")}
            />
            <MetricCard
              label="Replies received"
              value={replies}
              icon={MessageSquare}
              hint={`${replyRate}% reply rate`}
              onClick={() => navigate("/replies")}
            />
            <MetricCard
              label="Pending follow-ups"
              value={activity?.totals.needsFollowUp ?? 0}
              icon={Clock}
              tone="orange"
              hint={`${activity?.totals.scheduled ?? 0} scheduled`}
              onClick={() => navigate("/follow-ups")}
            />
            <MetricCard
              label="Follow-ups sent"
              value={activity?.totals.sent ?? 0}
              icon={MailCheck}
              hint={`${activity?.totals.cancelled ?? 0} cancelled`}
              onClick={() => navigate("/follow-ups")}
            />
            <MetricCard
              label="Research runs"
              value={runs.length}
              icon={Sparkles}
              hint={`${leads.length} companies researched`}
              onClick={() => navigate("/workspace")}
            />
            <MetricCard
              label="Active campaigns"
              value={activeCampaigns}
              icon={Target}
              hint={`${campaigns.length} total campaigns`}
              onClick={() => navigate("/campaigns")}
            />
          </section>

          <div className="ae-dash-grid">
            <div className="ae-grid">
              <section className="ae-card ae-card-pad">
                <div className="ae-card-head">
                  <div>
                    <h2 className="ae-card-title">Activity timeline</h2>
                    <p className="ae-card-sub">Replies, follow-ups and reminders across your outreach</p>
                  </div>
                  <button type="button" className="ae-btn ae-btn-quiet ae-btn-sm" onClick={() => navigate("/replies")}>
                    Replies <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
                <div style={{ display: "grid", gap: 12 }}>
                  <Tabs
                    ariaLabel="Activity type"
                    active={filter}
                    onChange={(value) => setFilter(value as ActivityFilter)}
                    tabs={[
                      { id: "all", label: "All", count: filterCounts.all },
                      { id: "replies", label: "Replies", count: filterCounts.replies },
                      { id: "followups", label: "Follow-ups", count: filterCounts.followups },
                      { id: "scheduled", label: "Scheduled", count: filterCounts.scheduled }
                    ]}
                  />
                  <FilterBar>
                    <SearchInput
                      value={query}
                      onChange={setQuery}
                      placeholder="Search activity…"
                      ariaLabel="Search activity"
                      className="grow"
                    />
                  </FilterBar>
                </div>
                <div style={{ marginTop: 12 }}>
                  {timelineItems.length === 0 ? (
                    <EmptyState
                      icon={Activity}
                      title={recentActivity.length === 0 ? "No activity yet" : "No activity matches this view"}
                      description={
                        recentActivity.length === 0
                          ? "Send an email or schedule a follow-up and your outreach updates will appear here."
                          : "Try a different activity type or search term."
                      }
                    />
                  ) : (
                    <ActivityTimeline items={timelineItems} />
                  )}
                </div>
              </section>

              <section className="ae-card ae-card-pad">
                <div className="ae-card-head">
                  <div>
                    <h2 className="ae-card-title">Recent outreach</h2>
                    <p className="ae-card-sub">Latest emails recorded in your sent history</p>
                  </div>
                  <button type="button" className="ae-btn ae-btn-quiet ae-btn-sm" onClick={() => navigate("/emails")}>
                    All emails <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
                {recentRecords.length === 0 ? (
                  <EmptyState
                    icon={Send}
                    title="No sent emails yet"
                    description="Your sent outreach will appear here once you send your first email."
                    action={
                      <button type="button" className="ae-btn ae-btn-primary ae-btn-sm" onClick={() => navigate("/campaigns/create")}>
                        Create an email
                      </button>
                    }
                  />
                ) : (
                  <div className="ae-grid" style={{ gap: 0 }}>
                    {recentRecords.map((record) => (
                      <button
                        key={record.id}
                        type="button"
                        onClick={() => navigate("/sent")}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                          padding: "10px 2px",
                          border: 0,
                          borderBottom: "1px solid #F0EDE6",
                          background: "transparent",
                          textAlign: "left",
                          cursor: "pointer",
                          color: "inherit"
                        }}
                      >
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>
                            {record.name} · {record.company || "Company"}
                          </span>
                          <span style={{ display: "block", fontSize: 11.5, color: "var(--ae-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {record.subject}
                          </span>
                        </span>
                        <span style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                          <StatusBadge tone={record.replied ? "green" : record.followUpState === "scheduled" ? "default" : "muted"}>
                            {record.replied ? "Replied" : record.followUpState === "scheduled" ? "Scheduled" : "Sent"}
                          </StatusBadge>
                          <span style={{ fontSize: 11, color: "var(--ae-muted)", whiteSpace: "nowrap" }}>
                            {timeAgo(record.sentAt)}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>

            <aside className="ae-grid">
              <section className="ae-card ae-card-pad">
                <div className="ae-card-head">
                  <div>
                    <h2 className="ae-card-title">Reply performance</h2>
                    <p className="ae-card-sub">Based on recorded sent emails</p>
                  </div>
                </div>
                <div style={{ display: "grid", gap: 13 }}>
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 5 }}>
                      <span style={{ color: "var(--ae-muted)" }}>Reply rate</span>
                      <strong>{replyRate}%</strong>
                    </div>
                    <div className="ae-usage-meter" style={{ height: 6 }}>
                      <span style={{ width: `${Math.min(100, replyRate)}%`, background: "var(--ae-green)" }} />
                    </div>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 9 }}>
                    <div className="ae-card ae-card-pad" style={{ padding: "11px 12px" }}>
                      <p className="ae-metric-label">Total sent</p>
                      <p style={{ margin: "4px 0 0", fontFamily: "var(--ae-font-display)", fontSize: 21, fontWeight: 600 }}>{sent}</p>
                    </div>
                    <div className="ae-card ae-card-pad" style={{ padding: "11px 12px" }}>
                      <p className="ae-metric-label">Replied</p>
                      <p style={{ margin: "4px 0 0", fontFamily: "var(--ae-font-display)", fontSize: 21, fontWeight: 600 }}>{replies}</p>
                    </div>
                    <div className="ae-card ae-card-pad" style={{ padding: "11px 12px" }}>
                      <p className="ae-metric-label">Companies</p>
                      <p style={{ margin: "4px 0 0", fontFamily: "var(--ae-font-display)", fontSize: 21, fontWeight: 600 }}>{records?.totals.companies ?? 0}</p>
                    </div>
                    <div className="ae-card ae-card-pad" style={{ padding: "11px 12px" }}>
                      <p className="ae-metric-label">Resumes attached</p>
                      <p style={{ margin: "4px 0 0", fontFamily: "var(--ae-font-display)", fontSize: 21, fontWeight: 600 }}>{records?.totals.resumes ?? 0}</p>
                    </div>
                  </div>
                  <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.55, color: "var(--ae-muted)" }}>
                    Reply rate is replies divided by sent emails in your outreach records.
                  </p>
                </div>
              </section>

              <section className="ae-card ae-card-pad">
                <div className="ae-card-head">
                  <div>
                    <h2 className="ae-card-title">Research history</h2>
                    <p className="ae-card-sub">Your latest company research runs</p>
                  </div>
                  <button type="button" className="ae-btn ae-btn-quiet ae-btn-sm" onClick={() => navigate("/workspace")}>
                    Research <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
                {recentRuns.length === 0 ? (
                  <EmptyState
                    icon={Building2}
                    title="No research runs yet"
                    description="Start a company research run to see it in your history."
                    action={
                      <button type="button" className="ae-btn ae-btn-primary ae-btn-sm" onClick={() => navigate("/workspace")}>
                        Start research
                      </button>
                    }
                  />
                ) : (
                  <div className="ae-grid" style={{ gap: 0 }}>
                    {recentRuns.map((run) => (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => navigate(`/workspace?run=${encodeURIComponent(run.id)}`)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          padding: "10px 2px",
                          border: 0,
                          borderBottom: "1px solid #F0EDE6",
                          background: "transparent",
                          textAlign: "left",
                          cursor: "pointer",
                          color: "inherit"
                        }}
                      >
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: "block", fontSize: 12.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 240 }}>
                            {run.prompt || "Untitled research run"}
                          </span>
                          <span style={{ display: "block", fontSize: 11.5, color: "var(--ae-muted)" }}>
                            {run.companyCount} {run.companyCount === 1 ? "company" : "companies"} · {formatDate(run.createdAt)}
                          </span>
                        </span>
                        <StatusBadge tone={run.status === "COMPLETED" ? "green" : run.status === "FAILED" ? "red" : "amber"}>
                          {run.status.toLowerCase()}
                        </StatusBadge>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </aside>
          </div>
        </>
      )}
    </main>
  );
}
