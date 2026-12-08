import React from 'react';

interface StatsCardProps {
  title: string;
  value: React.ReactNode;
  /** Small line under the value: context, not fake trends. */
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  /** Colored accent stripe + icon tint. */
  tone?: 'accent' | 'success' | 'danger' | 'info' | 'queued' | 'neutral';
  /** Makes the whole card a button (e.g. to filter the table). */
  onClick?: () => void;
  active?: boolean;
  loading?: boolean;
}

const toneClasses = {
  accent: 'text-accent bg-accent/10',
  success: 'text-success bg-success/10',
  danger: 'text-danger bg-danger/10',
  info: 'text-info bg-info/10',
  queued: 'text-queued bg-queued/10',
  neutral: 'text-muted bg-muted/10',
} as const;

const ringClasses = {
  accent: 'ring-accent/50',
  success: 'ring-success/50',
  danger: 'ring-danger/50',
  info: 'ring-info/50',
  queued: 'ring-queued/50',
  neutral: 'ring-muted/50',
} as const;

const StatsCard: React.FC<StatsCardProps> = ({ title, value, hint, icon, tone = 'neutral', onClick, active, loading }) => {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      aria-pressed={onClick ? !!active : undefined}
      className={`card group flex w-full items-start justify-between gap-3 p-4 text-left transition ${
        onClick ? 'cursor-pointer hover:border-muted/60' : ''
      } ${active ? `ring-2 ${ringClasses[tone]}` : ''}`}
    >
      <div className="min-w-0">
        <p className="truncate text-xs font-medium text-muted">{title}</p>
        {loading ? (
          <div className="skeleton mt-2 h-7 w-16" />
        ) : (
          <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-fg">{value}</p>
        )}
        {hint && <p className="mt-1 truncate text-xs text-muted">{hint}</p>}
      </div>
      {icon && <div className={`shrink-0 rounded-lg p-2 ${toneClasses[tone]}`}>{icon}</div>}
    </Tag>
  );
};

export default StatsCard;
