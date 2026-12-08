import React from 'react';
import { CheckCircleIcon, XCircleIcon, SyncIcon, AlertIcon } from '@primer/octicons-react';

interface SyncProgressProps {
  organizationName: string;
  totalPages: number;
  currentPage: number;
  migrationsCount: number;
  isCompleted: boolean;
  error?: string;
  estimatedTimeRemainingMs?: number;
  elapsedTimeMs?: number;
  processingRate?: number;
}

const formatTime = (ms: number): string => {
  if (ms < 0) return '0s';
  const s = Math.floor((ms / 1000) % 60);
  const m = Math.floor((ms / 60_000) % 60);
  const h = Math.floor(ms / 3_600_000);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

/** One row per organization while a sync runs. */
const SyncProgress: React.FC<SyncProgressProps> = ({
  organizationName,
  totalPages,
  currentPage,
  migrationsCount,
  isCompleted,
  error,
  estimatedTimeRemainingMs,
  elapsedTimeMs,
}) => {
  const pct = isCompleted ? 100 : totalPages > 0 && currentPage > 0 ? Math.min(Math.round((currentPage / totalPages) * 100), 100) : 0;
  const state = error ? 'error' : isCompleted ? 'done' : 'running';
  const bar = { error: 'bg-danger', done: 'bg-success', running: 'bg-accent' }[state];

  return (
    <div className="py-3">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="flex min-w-0 items-center gap-2 font-medium">
          {state === 'done' && <CheckCircleIcon size={16} className="shrink-0 text-success" />}
          {state === 'error' && <XCircleIcon size={16} className="shrink-0 text-danger" />}
          {state === 'running' && <SyncIcon size={16} className="shrink-0 animate-spin text-accent" />}
          <span className="truncate">{organizationName}</span>
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted">
          {migrationsCount.toLocaleString()} migration{migrationsCount === 1 ? '' : 's'}
          {totalPages > 0 && ` · page ${currentPage}/${totalPages}`}
          {elapsedTimeMs !== undefined && ` · ${formatTime(elapsedTimeMs)}`}
          {state === 'running' && estimatedTimeRemainingMs !== undefined && ` · ~${formatTime(estimatedTimeRemainingMs)} left`}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line/60" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
        aria-label={`${organizationName} sync progress`}>
        <div className={`h-full rounded-full transition-[width] duration-500 ${bar}`} style={{ width: `${state === 'running' && pct === 0 ? 4 : pct}%` }} />
      </div>
      {error && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-danger"><AlertIcon size={14} className="mt-px shrink-0" />{error}</p>
      )}
    </div>
  );
};

export default SyncProgress;
