import React from 'react';
import { Link } from 'react-router-dom';

/* Small presentational building blocks used across pages. */

export const PageHeader: React.FC<{
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  breadcrumb?: { label: string; to: string };
}> = ({ title, description, actions, breadcrumb }) => (
  <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div className="min-w-0">
      {breadcrumb && (
        <Link to={breadcrumb.to} className="mb-1 inline-flex items-center gap-1 text-sm text-muted hover:text-accent">
          <span aria-hidden>←</span> {breadcrumb.label}
        </Link>
      )}
      <h1 className="truncate text-2xl font-semibold tracking-tight text-fg">{title}</h1>
      {description && <p className="mt-1 text-sm text-muted">{description}</p>}
    </div>
    {actions && <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap [&>[data-grow]]:min-w-0 [&>[data-grow]]:flex-1 sm:[&>[data-grow]]:flex-none">{actions}</div>}
  </div>
);

export const Card: React.FC<{
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({ title, description, actions, className = '', bodyClassName = 'p-5', children }) => (
  <section className={`card ${className}`}>
    {(title || actions) && (
      <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          {title && <h2 className="text-sm font-semibold text-fg">{title}</h2>}
          {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
    )}
    <div className={bodyClassName}>{children}</div>
  </section>
);

export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
}> = ({ icon, title, description, action }) => (
  <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
    {icon && <div className="mb-3 rounded-full bg-subtle p-3 text-muted ring-1 ring-line">{icon}</div>}
    <h3 className="text-sm font-semibold text-fg">{title}</h3>
    {description && <p className="mt-1 max-w-md text-sm text-muted">{description}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const Alert: React.FC<{ tone?: 'danger' | 'warning' | 'info'; title?: string; children: React.ReactNode }> = ({
  tone = 'danger',
  title,
  children,
}) => {
  const tones = {
    danger: 'border-danger/30 bg-danger/5 text-danger',
    warning: 'border-warning/30 bg-warning/5 text-warning',
    info: 'border-info/30 bg-info/5 text-info',
  } as const;
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={`rounded-lg border px-4 py-3 text-sm ${tones[tone]}`}>
      {title && <p className="font-semibold">{title}</p>}
      <div className={title ? 'mt-0.5 text-fg/80' : ''}>{children}</div>
    </div>
  );
};

export const Skeleton: React.FC<{ className?: string }> = ({ className = 'h-4 w-full' }) => (
  <div className={`skeleton ${className}`} aria-hidden />
);

/** Label/value pair for detail panels. */
export const Field: React.FC<{ label: React.ReactNode; children: React.ReactNode; mono?: boolean }> = ({ label, children, mono }) => (
  <div className="min-w-0">
    <dt className="text-xs font-medium text-muted">{label}</dt>
    <dd className={`mt-1 break-words text-sm text-fg ${mono ? 'font-mono text-[13px]' : ''}`}>{children}</dd>
  </div>
);

/** Horizontal proportion bar, one segment per value. */
export const SegmentBar: React.FC<{ segments: Array<{ value: number; className: string; label: string }>; className?: string }> = ({
  segments,
  className = 'h-2',
}) => {
  const total = segments.reduce((a, s) => a + s.value, 0);
  return (
    <div className={`flex w-full overflow-hidden rounded-full bg-line/60 ${className}`} role="img"
      aria-label={segments.map((s) => `${s.label}: ${s.value}`).join(', ')}>
      {total > 0 &&
        segments
          .filter((s) => s.value > 0)
          .map((s) => (
            <div key={s.label} className={`${s.className} h-full`} style={{ width: `${(s.value / total) * 100}%` }} title={`${s.label}: ${s.value}`} />
          ))}
    </div>
  );
};
