import React from 'react';
import { HistoryIcon } from '@primer/octicons-react';
import { EmptyState, Alert, Skeleton } from './ui';
import { formatDateTime, formatRelative, toDate } from '../utils/format';

interface SyncHistory {
  syncId: string;
  startTime: string;
  endTime?: string;
  status: string;
  enterpriseName: string;
  organizations: Array<{
    login: string;
    totalMigrations: number;
    totalPages: number;
    elapsedTimeMs: number;
    errors?: string[] | null;
  }>;
  completedOrganizations: number;
  totalOrganizations: number;
}

interface SyncHistoryTableProps {
  syncHistories?: SyncHistory[];
  loading?: boolean;
  error?: { message: string } | null;
}

const elapsed = (start: string, end?: string): string => {
  const s = toDate(start);
  const e = end ? toDate(end) : new Date();
  if (!s || !e) return '—';
  const sec = Math.max(0, Math.round((e.getTime() - s.getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

const STATUS = {
  completed: 'bg-success/10 text-success ring-success/25',
  failed: 'bg-danger/10 text-danger ring-danger/25',
  'in-progress': 'bg-info/10 text-info ring-info/25',
} as Record<string, string>;

const SyncHistoryTable: React.FC<SyncHistoryTableProps> = ({ syncHistories = [], loading = false, error }) => {
  if (loading) {
    return <div className="space-y-3 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-5 w-full" />)}</div>;
  }
  if (error) {
    return <div className="p-5"><Alert title="Couldn't load sync history">{error.message}</Alert></div>;
  }
  if (syncHistories.length === 0) {
    return <EmptyState icon={<HistoryIcon size={24} />} title="No syncs yet" description="Run a sync above and it will show up here." />;
  }

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full">
        <thead className="table-head">
          <tr>
            <th>Started</th>
            <th>Status</th>
            <th>Organizations</th>
            <th className="text-right">Migrations</th>
            <th className="text-right">Took</th>
          </tr>
        </thead>
        <tbody>
          {syncHistories.map((h) => {
            const total = h.organizations.reduce((a, o) => a + (o.totalMigrations || 0), 0);
            const names = h.organizations.map((o) => o.login);
            const errs = h.organizations.flatMap((o) => o.errors || []);
            return (
              <tr key={h.syncId} className="table-row hover:bg-subtle">
                <td className="whitespace-nowrap">
                  <span title={formatDateTime(h.startTime)}>{formatRelative(h.startTime)}</span>
                </td>
                <td>
                  <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ring-1 ring-inset ${STATUS[h.status] || 'bg-muted/10 text-muted ring-muted/25'}`}>
                    {h.status.replace('-', ' ')}
                  </span>
                  {errs.length > 0 && <span className="ml-2 text-xs text-danger" title={errs.join('\n')}>{errs.length} error{errs.length === 1 ? '' : 's'}</span>}
                </td>
                <td className="max-w-[22rem]">
                  <span className="block truncate" title={names.join(', ')}>
                    {names.slice(0, 3).join(', ')}
                    {names.length > 3 && <span className="text-muted"> +{names.length - 3} more</span>}
                  </span>
                  <span className="text-xs text-muted">{h.completedOrganizations}/{h.totalOrganizations} completed</span>
                </td>
                <td className="text-right tabular-nums">{total.toLocaleString()}</td>
                <td className="whitespace-nowrap text-right tabular-nums text-muted">{elapsed(h.startTime, h.endTime)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default SyncHistoryTable;
