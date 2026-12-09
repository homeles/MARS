import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, gql } from '@apollo/client';
import { Bar, Doughnut } from 'react-chartjs-2';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  ArcElement,
  Tooltip,
  Legend,
} from 'chart.js';
import { GraphIcon, GearIcon, CheckCircleIcon, AlertIcon, OrganizationIcon, ClockIcon } from '@primer/octicons-react';
import StatsCard from '../components/StatsCard';
import { PageHeader, Card, EmptyState, Alert, Skeleton, SegmentBar } from '../components/ui';
import { useTheme } from '../utils/ThemeContext';
import { formatDuration, formatNumber, formatPercent, formatSourceType, toDate } from '../utils/format';
import { MigrationState } from '../types';
import { useLiveMigrations } from '../utils/useLiveMigrations';

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend);

const GET_MIGRATION_METRICS = gql`
  query GetMigrationMetrics($enterpriseName: String) {
    allMigrations(pageSize: -1, page: 1, orderBy: { field: CREATED_AT, direction: ASC }, enterpriseName: $enterpriseName) {
      totalCount
      completedCount
      failedCount
      inProgressCount
      queuedMigrations
      nodes {
        id
        state
        createdAt
        duration
        warningsCount
        organizationName
        failureReason
        migrationSource {
          type
        }
      }
    }
  }
`;

interface Node {
  id: string;
  state: MigrationState;
  createdAt: string;
  duration?: number | null;
  warningsCount: number;
  organizationName: string;
  failureReason?: string | null;
  migrationSource?: { type: string } | null;
}

type Range = '30' | '90' | '365' | 'all';
const RANGES: Array<{ key: Range; label: string }> = [
  { key: '30', label: '30 days' },
  { key: '90', label: '90 days' },
  { key: '365', label: '12 months' },
  { key: 'all', label: 'All time' },
];

const FAILED = new Set<string>([MigrationState.FAILED, MigrationState.FAILED_VALIDATION]);
const ACTIVE = new Set<string>([MigrationState.IN_PROGRESS, MigrationState.PENDING_VALIDATION, MigrationState.NOT_STARTED]);

/** Read the resolved CSS variable so charts follow the active theme. */
const cssRgb = (name: string, alpha = 1) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim().split(/\s+/).join(', ');
  return `rgba(${v}, ${alpha})`;
};

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Bucket by ISO week (Monday) when the range is long, else by day. */
const bucketKey = (d: Date, weekly: boolean) => {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (weekly) day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};

const Reporting: React.FC = () => {
  const { isDarkMode } = useTheme();
  const enterprise = import.meta.env.VITE_GITHUB_ENTERPRISE_NAME || undefined;
  const [range, setRange] = useState<Range>('all');

  useLiveMigrations();
  const { data, loading, error } = useQuery(GET_MIGRATION_METRICS, {
    variables: { enterpriseName: enterprise },
    pollInterval: 60_000,
  });

  const all: Node[] = data?.allMigrations?.nodes || [];

  const m = useMemo(() => {
    const cutoff = range === 'all' ? 0 : Date.now() - Number(range) * 86_400_000;
    const nodes = all.filter((n) => (toDate(n.createdAt)?.getTime() ?? 0) >= cutoff);
    const succeeded = nodes.filter((n) => n.state === MigrationState.SUCCEEDED);
    const failed = nodes.filter((n) => FAILED.has(n.state));
    const active = nodes.filter((n) => ACTIVE.has(n.state));
    const queued = nodes.filter((n) => n.state === MigrationState.QUEUED);
    const finished = succeeded.length + failed.length;
    const durations = succeeded.map((n) => n.duration).filter((d): d is number => !!d && d > 0);
    const warnings = nodes.reduce((a, n) => a + (n.warningsCount || 0), 0);

    // Throughput over time
    const times = nodes.map((n) => toDate(n.createdAt)?.getTime()).filter((t): t is number => !!t);
    const spanDays = times.length ? (Math.max(...times) - Math.min(...times)) / 86_400_000 : 0;
    const weekly = spanDays > 45;
    const buckets = new Map<string, { s: number; f: number; o: number }>();
    nodes.forEach((n) => {
      const d = toDate(n.createdAt);
      if (!d) return;
      const k = bucketKey(d, weekly);
      const b = buckets.get(k) || { s: 0, f: 0, o: 0 };
      if (n.state === MigrationState.SUCCEEDED) b.s++;
      else if (FAILED.has(n.state)) b.f++;
      else b.o++;
      buckets.set(k, b);
    });
    const series = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b));

    // Per organization
    const orgs = new Map<string, { total: number; s: number; f: number; durations: number[]; warnings: number }>();
    nodes.forEach((n) => {
      const o = orgs.get(n.organizationName) || { total: 0, s: 0, f: 0, durations: [], warnings: 0 };
      o.total++;
      if (n.state === MigrationState.SUCCEEDED) {
        o.s++;
        if (n.duration) o.durations.push(n.duration);
      } else if (FAILED.has(n.state)) o.f++;
      o.warnings += n.warningsCount || 0;
      orgs.set(n.organizationName, o);
    });
    const orgRows = [...orgs.entries()].sort((a, b) => b[1].total - a[1].total);

    // Sources
    const sources = new Map<string, number>();
    nodes.forEach((n) => {
      const t = formatSourceType(n.migrationSource?.type);
      sources.set(t, (sources.get(t) || 0) + 1);
    });

    // Top failure reasons (first line, trimmed)
    const reasons = new Map<string, number>();
    failed.forEach((n) => {
      const r = (n.failureReason || 'No reason reported').split('\n')[0].trim().slice(0, 140);
      reasons.set(r, (reasons.get(r) || 0) + 1);
    });

    return {
      nodes,
      succeeded: succeeded.length,
      failed: failed.length,
      active: active.length,
      queued: queued.length,
      successRate: finished ? succeeded.length / finished : null,
      medianDuration: median(durations),
      avgWarnings: nodes.length ? warnings / nodes.length : 0,
      weekly,
      series,
      orgRows,
      sources: [...sources.entries()].sort((a, b) => b[1] - a[1]),
      reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
    };
  }, [all, range]);

  // Colors resolved from the theme (recomputed when the theme flips).
  const colors = useMemo(
    () => ({
      success: cssRgb('--success'),
      danger: cssRgb('--danger'),
      info: cssRgb('--info'),
      queued: cssRgb('--queued'),
      warning: cssRgb('--warning'),
      muted: cssRgb('--muted'),
      grid: cssRgb('--line', 0.6),
      surface: cssRgb('--surface'),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isDarkMode],
  );

  if (error) {
    return (
      <>
        <PageHeader title="Reports" />
        <Alert title="Couldn't load report data">{error.message}</Alert>
      </>
    );
  }

  if (!loading && all.length === 0) {
    return (
      <>
        <PageHeader title="Reports" description="Throughput, success rate and problem areas across your migrations." />
        <div className="card">
          <EmptyState
            icon={<GraphIcon size={24} />}
            title="Nothing to report yet"
            description="Reports appear once MARS has synced migrations from at least one organization."
            action={<Link to="/settings" className="btn-primary"><GearIcon size={16} /> Go to Settings</Link>}
          />
        </div>
      </>
    );
  }

  const chartFont = { family: 'Inter, ui-sans-serif, system-ui', size: 12 };
  const axis = {
    grid: { color: colors.grid, drawTicks: false },
    border: { display: false },
    ticks: { color: colors.muted, font: chartFont, padding: 6 },
  };

  const labelFor = (k: string) => {
    const d = new Date(`${k}T00:00:00Z`);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  };

  return (
    <>
      <PageHeader
        title="Reports"
        description="Throughput, success rate and problem areas across your migrations."
        actions={
          <div className="inline-flex rounded-lg border border-line bg-surface p-0.5" role="group" aria-label="Time range">
            {RANGES.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setRange(r.key)}
                aria-pressed={range === r.key}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  range === r.key ? 'bg-accent text-accent-fg' : 'text-muted hover:text-fg'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatsCard title="Migrations" value={formatNumber(m.nodes.length)} tone="accent" icon={<GraphIcon size={18} />} loading={loading}
          hint={`${formatNumber(m.active + m.queued)} still running or queued`} />
        <StatsCard title="Success rate" value={m.successRate === null ? '—' : `${Math.round(m.successRate * 100)}%`} tone="success"
          icon={<CheckCircleIcon size={18} />} loading={loading} hint={`${formatNumber(m.succeeded)} succeeded · ${formatNumber(m.failed)} failed`} />
        <StatsCard title="Median duration" value={formatDuration(m.medianDuration)} tone="info" icon={<ClockIcon size={18} />} loading={loading}
          hint="From migration logs where available" />
        <StatsCard title="Avg warnings" value={m.avgWarnings.toFixed(1)} tone="neutral" icon={<AlertIcon size={18} />} loading={loading}
          hint={`${formatNumber(m.orgRows.length)} organization${m.orgRows.length === 1 ? '' : 's'}`} />
      </div>

      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-3 [&>*]:min-w-0">
        <Card
          className="lg:col-span-2"
          title="Migrations started"
          description={m.weekly ? 'Per week (starting Monday), by outcome' : 'Per day, by outcome'}
        >
          {loading ? <Skeleton className="h-64 w-full" /> : (
            <div className="h-64">
              <Bar
                data={{
                  labels: m.series.map(([k]) => labelFor(k)),
                  datasets: [
                    { label: 'Succeeded', data: m.series.map(([, b]) => b.s), backgroundColor: colors.success, borderRadius: 3, maxBarThickness: 36 },
                    { label: 'Failed', data: m.series.map(([, b]) => b.f), backgroundColor: colors.danger, borderRadius: 3, maxBarThickness: 36 },
                    { label: 'Other', data: m.series.map(([, b]) => b.o), backgroundColor: colors.info, borderRadius: 3, maxBarThickness: 36 },
                  ],
                }}
                options={{
                  maintainAspectRatio: false,
                  responsive: true,
                  interaction: { mode: 'index', intersect: false },
                  plugins: {
                    legend: { position: 'bottom', labels: { color: colors.muted, font: chartFont, boxWidth: 10, boxHeight: 10, usePointStyle: true } },
                    tooltip: {
                      titleFont: chartFont,
                      bodyFont: chartFont,
                      callbacks: { title: (items) => (m.weekly ? `Week of ${items[0]?.label}` : items[0]?.label ?? '') },
                    },
                  },
                  scales: {
                    x: { ...axis, stacked: true, grid: { display: false }, ticks: { ...axis.ticks, maxRotation: 0, autoSkip: true, autoSkipPadding: 12 } },
                    y: { ...axis, stacked: true, beginAtZero: true, ticks: { ...axis.ticks, precision: 0 } },
                  },
                }}
              />
            </div>
          )}
        </Card>

        <Card title="Outcome" description="Share of all migrations in range">
          {loading ? <Skeleton className="h-64 w-full" /> : (
            <div className="flex h-64 flex-col items-center justify-center">
              <div className="relative h-44 w-44">
                <Doughnut
                  data={{
                    labels: ['Succeeded', 'Failed', 'In progress', 'Queued'],
                    datasets: [{
                      data: [m.succeeded, m.failed, m.active, m.queued],
                      backgroundColor: [colors.success, colors.danger, colors.info, colors.queued],
                      borderColor: colors.surface,
                      borderWidth: 2,
                    }],
                  }}
                  options={{ cutout: '72%', plugins: { legend: { display: false }, tooltip: { bodyFont: chartFont } } }}
                />
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-2xl font-semibold tabular-nums">{m.successRate === null ? '—' : `${Math.round(m.successRate * 100)}%`}</span>
                  <span className="text-xs text-muted">success</span>
                </div>
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
                {[
                  ['Succeeded', m.succeeded, 'bg-success'],
                  ['Failed', m.failed, 'bg-danger'],
                  ['In progress', m.active, 'bg-info'],
                  ['Queued', m.queued, 'bg-queued'],
                ].map(([label, v, cls]) => (
                  <li key={label as string} className="flex items-center gap-2 text-muted">
                    <span className={`h-2 w-2 rounded-full ${cls}`} />
                    {label} <span className="ml-auto font-medium tabular-nums text-fg">{formatNumber(v as number)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="lg:col-span-2" title="By organization" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <table className="min-w-full">
              <thead className="table-head">
                <tr>
                  <th>Organization</th>
                  <th className="text-right">Migrations</th>
                  <th className="w-40">Outcome</th>
                  <th className="text-right">Success</th>
                  <th className="text-right">Median duration</th>
                  <th className="text-right">Avg warnings</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr className="table-row"><td colSpan={6}><Skeleton className="h-4 w-full" /></td></tr>
                )}
                {m.orgRows.map(([org, o]) => {
                  const fin = o.s + o.f;
                  return (
                    <tr key={org} className="table-row hover:bg-subtle">
                      <td className="whitespace-nowrap font-medium">
                        <span className="inline-flex items-center gap-2"><OrganizationIcon size={14} className="shrink-0 text-muted" />{org}</span>
                      </td>
                      <td className="text-right tabular-nums">{formatNumber(o.total)}</td>
                      <td className="min-w-[8rem]">
                        <SegmentBar className="h-2" segments={[
                          { label: 'Succeeded', value: o.s, className: 'bg-success' },
                          { label: 'Failed', value: o.f, className: 'bg-danger' },
                          { label: 'Other', value: o.total - o.s - o.f, className: 'bg-info' },
                        ]} />
                      </td>
                      <td className="text-right tabular-nums">{formatPercent(o.s, fin)}</td>
                      <td className="text-right tabular-nums text-muted">{formatDuration(median(o.durations))}</td>
                      <td className="text-right tabular-nums text-muted">{(o.warnings / o.total).toFixed(1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-6">
          <Card title="Top failure reasons" description={m.failed ? `${formatNumber(m.failed)} failed migration${m.failed === 1 ? '' : 's'}` : undefined}>
            {m.reasons.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted"><CheckCircleIcon size={16} className="text-success" /> No failures in this range.</p>
            ) : (
              <ol className="space-y-3">
                {m.reasons.map(([r, n]) => (
                  <li key={r} className="text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <span className="line-clamp-2 text-fg" title={r}>{r}</span>
                      <span className="shrink-0 rounded-full bg-danger/10 px-2 py-0.5 text-xs font-medium tabular-nums text-danger">{n}</span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card title="Sources">
            <ul className="space-y-2.5">
              {m.sources.map(([s, n]) => (
                <li key={s} className="text-sm">
                  <div className="mb-1 flex justify-between"><span>{s}</span><span className="tabular-nums text-muted">{formatNumber(n)}</span></div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-line/60">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${(n / Math.max(1, m.nodes.length)) * 100}%` }} />
                  </div>
                </li>
              ))}
              {!m.sources.length && <li className="text-sm text-muted">—</li>}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
};

export default Reporting;
