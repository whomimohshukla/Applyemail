import type { ReactNode } from "react";
import { Search, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import "./ui.css";

export type TimelineItem = {
  id: string;
  title: string;
  description: string;
  at: string;
  icon: LucideIcon;
  onClick?: () => void;
};

type Tone = "default" | "green" | "orange" | "amber" | "red" | "muted";

export function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function timeAgo(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff <= 0) return "just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(value);
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="ae-card ae-card-pad ae-page-header">
      <div className="min-w-0">
        {eyebrow ? <p className="ae-eyebrow">{eyebrow}</p> : null}
        <h1 className="ae-page-title">{title}</h1>
        {description ? <p className="ae-card-sub">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function MetricCard({
  label,
  value,
  icon: Icon,
  tone = "default",
  hint,
  onClick
}: {
  label: string;
  value: number | string;
  icon: LucideIcon;
  tone?: Tone;
  hint?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className={`ae-metric-icon is-${tone}`}><Icon size={16} aria-hidden="true" /></span>
      <span className="ae-metric-label">{label}</span>
      <strong className="ae-metric-value">{value}</strong>
      {hint ? <span className="ae-metric-hint">{hint}</span> : null}
    </>
  );
  const className = `ae-card ae-card-pad ae-metric-card is-${tone}`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${className} is-clickable`}>{body}</button>
  ) : (
    <div className={className}>{body}</div>
  );
}

export function LoadingSkeleton({ rows = 3, height = 110 }: { rows?: number; height?: number }) {
  return (
    <div className="ae-grid" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="ae-skeleton" style={{ height }} />
      ))}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="ae-empty-state">
      <span className="ae-metric-icon is-default"><Icon size={18} aria-hidden="true" /></span>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="ae-filter-bar">{children}</div>;
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className = ""
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div className={`ae-search ${className}`}>
      <Search size={15} aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
      />
      {value ? (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search">
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function Tabs({
  ariaLabel,
  active,
  onChange,
  tabs
}: {
  ariaLabel?: string;
  active: string;
  onChange: (id: string) => void;
  tabs: { id: string; label: string; count?: number }[];
}) {
  return (
    <div className="ae-tabs" role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={active === tab.id}
          className={active === tab.id ? "is-active" : ""}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
          {typeof tab.count === "number" ? <span className="ae-tab-count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function StatusBadge({
  tone = "default",
  children
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return <span className={`ae-status-badge is-${tone}`}>{children}</span>;
}

export function ActivityTimeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="ae-timeline">
      {items.map((item) => {
        const Icon = item.icon;
        const content = (
          <>
            <span className="ae-timeline-icon"><Icon size={15} aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
              <strong>{item.title}</strong>
              <span>{item.description}</span>
            </span>
            <time dateTime={item.at}>{timeAgo(item.at)}</time>
          </>
        );
        return (
          <li key={item.id}>
            {item.onClick ? (
              <button type="button" onClick={item.onClick} className="ae-timeline-row is-clickable">{content}</button>
            ) : (
              <div className="ae-timeline-row">{content}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
