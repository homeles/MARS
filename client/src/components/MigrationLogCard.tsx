import React, { useMemo, useState } from 'react';
import { gql, useQuery } from '@apollo/client';
import {
  AlertIcon,
  CheckCircleIcon,
  DownloadIcon,
  IssueOpenedIcon,
  LinkExternalIcon,
  SearchIcon,
  SyncIcon,
  XCircleIcon,
} from '@primer/octicons-react';
import { Card, Skeleton } from './ui';
import { formatDateTime, formatDuration } from '../utils/format';

export const GET_MIGRATION_LOG = gql`
  query GetMigrationLog($migrationId: ID!, $refresh: Boolean) {
    migrationLog(migrationId: $migrationId, refresh: $refresh) {
      status
      source
      reason
      text
      truncated
      issueUrl
      fetchedAt
      startedBy
      startedAt
      completedAt
      endedAt
      durationMs
      lineCount
      warnings { timestamp level message }
      errors { timestamp level message }
      phases { name startedAt completedAt durationMs }
    }
  }
`;

interface LogEntry { timestamp: string; level: string; message: string }
interface LogPhase { name: string; startedAt?: string; completedAt?: string; durationMs?: number }
export interface MigrationLogData {
  status: 'AVAILABLE' | 'UNAVAILABLE';
  source?: 'API' | 'ISSUE';
  reason?: string;
  text?: string;
  truncated?: boolean;
  issueUrl?: string;
  fetchedAt: string;
  startedBy?: string;
  startedAt?: string;
  completedAt?: string;
  endedAt?: string;
  durationMs?: number;
  lineCount: number;
  warnings: LogEntry[];
  errors: LogEntry[];
  phases: LogPhase[];
}

const LINE = /^\[([^\]]+)\]\s+([A-Z]+)\s+--\s?(.*)$/;
const URL_RE = /(https?:\/\/[^\s"'<>)]+)/g;

/** Turns bare URLs in a log message into links. */
const Linkified: React.FC<{ text: string }> = ({ text }) => (
  <>
    {text.split(URL_RE).map((part, i) =>
      i % 2 === 1 ? (
        <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{part}</a>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      ),
    )}
  </>
);

const time = (ts?: string) => {
  if (!ts) return '';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

/** "2m 34s" for phases; formatDuration rounds to minutes, too coarse here. */
export function formatSeconds(ms?: number | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  return formatDuration(ms);
}

const levelClass: Record<string, string> = {
  WARN: 'text-warning',
  WARNING: 'text-warning',
  ERROR: 'text-danger',
  FATAL: 'text-danger',
};

const EntryList: React.FC<{ entries: LogEntry[]; tone: 'warning' | 'danger'; title: string }> = ({ entries, tone, title }) => {
  const Icon = tone === 'danger' ? XCircleIcon : AlertIcon;
  return (
    <div className={`rounded-lg border ${tone === 'danger' ? 'border-danger/30 bg-danger/5' : 'border-warning/30 bg-warning/5'}`}>
      <p className={`flex items-center gap-2 border-b px-4 py-2 text-sm font-semibold ${tone === 'danger' ? 'border-danger/20 text-danger' : 'border-warning/20 text-warning'}`}>
        <Icon size={16} /> {title}
      </p>
      <ul className="divide-y divide-line/60">
        {entries.map((e, i) => (
          <li key={i} className="flex gap-3 px-4 py-2.5 text-sm">
            <span className="shrink-0 pt-px font-mono text-xs text-muted" title={formatDateTime(e.timestamp)}>{time(e.timestamp)}</span>
            <span className="min-w-0 break-words text-fg"><Linkified text={e.message} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** Phase timeline: one proportional bar per phase. */
const Phases: React.FC<{ phases: LogPhase[]; failed: boolean }> = ({ phases, failed }) => {
  const longest = Math.max(1, ...phases.map((p) => p.durationMs ?? 0));
  return (
    <ol className="space-y-2.5">
      {phases.map((p, i) => {
        const done = p.completedAt !== undefined && p.completedAt !== null;
        const pct = done ? Math.max(2, ((p.durationMs ?? 0) / longest) * 100) : 100;
        return (
          <li key={i} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-1.5">
              {done ? <CheckCircleIcon size={14} className="shrink-0 text-success" />
                : failed ? <XCircleIcon size={14} className="shrink-0 text-danger" />
                  : <SyncIcon size={14} className="shrink-0 text-muted" />}
              <span className="truncate" title={p.name}>{p.name}</span>
            </span>
            <span className="h-2 overflow-hidden rounded-full bg-line/60">
              <span className={`block h-full rounded-full ${done ? 'bg-accent' : failed ? 'bg-danger/70' : 'bg-muted/50'}`} style={{ width: `${pct}%` }} />
            </span>
            <span className="w-16 text-right font-mono text-xs text-muted">{done ? formatSeconds(p.durationMs) : failed ? 'failed' : '…'}</span>
          </li>
        );
      })}
    </ol>
  );
};

type Filter = 'all' | 'warn' | 'error';

const FullLog: React.FC<{ text: string }> = ({ text }) => {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const lines = useMemo(() => text.replace(/\s+$/, '').split(/\r?\n/), [text]);
  const parsed = useMemo(() => lines.map((l) => ({ raw: l, m: LINE.exec(l) })), [lines]);
  const q = query.trim().toLowerCase();
  const shown = parsed
    .map((p, i) => ({ ...p, n: i + 1 }))
    .filter(({ raw, m }) => {
      if (filter === 'warn' && !(m && /^WARN/.test(m[2]))) return false;
      if (filter === 'error' && !(m && /^(ERROR|FATAL)$/.test(m[2]))) return false;
      return !q || raw.toLowerCase().includes(q);
    });

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-line p-0.5 text-xs" role="group" aria-label="Show lines">
          {(['all', 'warn', 'error'] as Filter[]).map((f) => (
            <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
              className={`rounded-md px-2.5 py-1 font-medium ${filter === f ? 'bg-subtle text-fg' : 'text-muted hover:text-fg'}`}>
              {f === 'all' ? 'All' : f === 'warn' ? 'Warnings' : 'Errors'}
            </button>
          ))}
        </div>
        <label className="relative min-w-[10rem] flex-1">
          <span className="sr-only">Search the log</span>
          <SearchIcon size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input h-8 pl-8 text-xs" placeholder="Search the log" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-lg border border-line bg-canvas" data-testid="migration-log-text">
        <table className="w-full border-collapse font-mono text-[12px] leading-5">
          <tbody>
            {shown.map(({ raw, m, n }) => (
              <tr key={n} className="align-top hover:bg-subtle/60">
                <td className="select-none border-r border-line px-2 text-right text-muted/70">{n}</td>
                <td className="whitespace-pre-wrap break-words px-3">
                  {m ? (
                    <>
                      <span className="text-muted">[{m[1]}] </span>
                      <span className={`font-semibold ${levelClass[m[2]] ?? 'text-muted'}`}>{m[2]}</span>
                      <span className="text-muted"> -- </span>
                      <span className={levelClass[m[2]] ? levelClass[m[2]] : 'text-fg'}><Linkified text={m[3]} /></span>
                    </>
                  ) : (
                    <span className="text-fg">{raw}</span>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td className="px-3 py-6 text-center text-muted" colSpan={2}>No lines match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const sourceLabel = (log: MigrationLogData) =>
  log.source === 'ISSUE' ? (
    <>From the{' '}
      {log.issueUrl ? (
        <a href={log.issueUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">“Migration Log” issue</a>
      ) : '“Migration Log” issue'}{' '}
      (GitHub's 24-hour link had expired)
    </>
  ) : (
    <>Downloaded from GitHub {log.fetchedAt ? formatDateTime(log.fetchedAt) : ''}</>
  );

const MigrationLogCard: React.FC<{
  migrationId: string;
  repositoryName: string;
  finished: boolean;
  failed: boolean;
}> = ({ migrationId, repositoryName, finished, failed }) => {
  const { data, loading, error, refetch, networkStatus } = useQuery<{ migrationLog: MigrationLogData | null }>(GET_MIGRATION_LOG, {
    variables: { migrationId },
    skip: !finished,
    notifyOnNetworkStatusChange: true,
  });
  const refetching = networkStatus === 4;

  const download = (text: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `migration-log-${repositoryName}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!finished) {
    return (
      <Card title="Migration log">
        <p className="text-sm text-muted">GitHub writes the log when the migration finishes. Check back after the next sync.</p>
      </Card>
    );
  }

  if (loading && !data) {
    return (
      <Card title="Migration log" description="Fetching from GitHub…">
        <div className="space-y-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-16 w-full" /><Skeleton className="h-4 w-2/3" /></div>
      </Card>
    );
  }

  const log = data?.migrationLog;
  const retry = (
    <button type="button" className="btn-secondary h-8 px-2.5 text-xs" disabled={refetching}
      onClick={() => refetch({ migrationId, refresh: true })}>
      <SyncIcon size={14} className={refetching ? 'animate-spin' : ''} /> {refetching ? 'Checking…' : 'Try again'}
    </button>
  );

  if (error || !log || log.status !== 'AVAILABLE' || !log.text) {
    return (
      <Card title="Migration log" actions={retry}>
        <div className="flex gap-3 text-sm">
          <IssueOpenedIcon size={16} className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p className="font-medium text-fg">Log not available</p>
            <p className="mt-0.5 text-muted">{error?.message || log?.reason || "GitHub didn't return a log for this migration."}</p>
          </div>
        </div>
      </Card>
    );
  }

  const runTime = log.durationMs;
  return (
    <Card
      title="Migration log"
      description={sourceLabel(log)}
      actions={
        <>
          {log.issueUrl && (
            <a href={log.issueUrl} target="_blank" rel="noopener noreferrer" className="btn-ghost h-8 px-2.5 text-xs" title="Open the Migration Log issue">
              <LinkExternalIcon size={14} /> <span className="hidden sm:inline">Issue</span>
            </a>
          )}
          <button type="button" className="btn-secondary h-8 px-2.5 text-xs" onClick={() => download(log.text!)}>
            <DownloadIcon size={14} /> Download
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div><dt className="text-xs font-medium text-muted">Run time</dt><dd className="mt-1 text-sm font-medium">{formatSeconds(runTime)}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Started by</dt><dd className="mt-1 truncate text-sm">{log.startedBy || '—'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Warnings</dt><dd className={`mt-1 text-sm ${log.warnings.length ? 'text-warning' : ''}`}>{log.warnings.length}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Errors</dt><dd className={`mt-1 text-sm ${log.errors.length ? 'text-danger' : ''}`}>{log.errors.length}</dd></div>
        </dl>

        {log.errors.length > 0 && <EntryList entries={log.errors} tone="danger" title={`${log.errors.length} error${log.errors.length === 1 ? '' : 's'}`} />}
        {log.warnings.length > 0 && <EntryList entries={log.warnings} tone="warning" title={`${log.warnings.length} warning${log.warnings.length === 1 ? '' : 's'}`} />}

        {log.phases.length > 0 && (
          <div>
            <p className="mb-2.5 text-xs font-medium text-muted">Phases</p>
            <Phases phases={log.phases} failed={failed} />
          </div>
        )}

        <details className="group" open={log.lineCount <= 40}>
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted hover:text-fg">
            <span className="transition-transform group-open:rotate-90" aria-hidden>▸</span>
            Full log · {log.lineCount} line{log.lineCount === 1 ? '' : 's'}
          </summary>
          <div className="mt-2.5">
            <FullLog text={log.text} />
            {log.truncated && <p className="mt-2 text-xs text-warning">This log was too large to store in full; it ends early. Download it from the issue for the rest.</p>}
          </div>
        </details>
      </div>
    </Card>
  );
};

export default MigrationLogCard;
