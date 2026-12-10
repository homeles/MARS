import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, gql } from '@apollo/client';
import axios from 'axios';
import debounce from 'lodash.debounce';
import {
  CheckCircleIcon,
  XCircleIcon,
  SyncIcon,
  ClockIcon,
  RepoIcon,
  DownloadIcon,
  SearchIcon,
  XIcon,
  AlertIcon,
  LinkExternalIcon,
  TriangleUpIcon,
  TriangleDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GearIcon,
} from '@primer/octicons-react';
import StatsCard from '../components/StatsCard';
import MigrationStatusBadge from '../components/MigrationStatusBadge';
import { PageHeader, EmptyState, Alert, Skeleton, SegmentBar } from '../components/ui';
import { Migration, MigrationState } from '../types';
import { logger } from '../utils/logger';
import { API_BASE_URL } from '../utils/apiConfig';
import { formatDuration, formatRelative, formatDateTime, formatPercent, formatNumber } from '../utils/format';
import { STATUS_GROUPS } from '../utils/status';
import LiveStatus from '../components/LiveStatus';
import { MigrationChange, useLiveMigrations } from '../utils/useLiveMigrations';

const GET_ORGANIZATIONS = gql`
  query GetOrganizations($enterprise: String!) {
    enterprise(slug: $enterprise) {
      organizations(first: 100) {
        nodes {
          login
        }
      }
    }
  }
`;

const GET_MIGRATIONS = gql`
  query GetMigrations(
    $states: [MigrationState!]
    $pageSize: Int
    $page: Int
    $orderBy: MigrationOrder
    $search: String
    $organizationName: String
  ) {
    allMigrations(
      states: $states
      pageSize: $pageSize
      page: $page
      orderBy: $orderBy
      search: $search
      organizationName: $organizationName
    ) {
      nodes {
        id
        githubId
        repositoryName
        createdAt
        state
        warningsCount
        failureReason
        organizationName
        enterpriseName
        duration
        migrationSource {
          id
          name
          type
          url
        }
      }
      pageInfo {
        hasPreviousPage
        hasNextPage
        totalPages
        currentPage
      }
      totalCount
      matchedCount
      completedCount
      failedCount
      inProgressCount
      queuedMigrations
    }
  }
`;

type SortField = 'CREATED_AT' | 'REPOSITORY_NAME' | 'ORGANIZATION_NAME' | 'STATE' | 'WARNINGS_COUNT' | 'DURATION';
type SortDir = 'ASC' | 'DESC';

interface StoredFilters {
  searchQuery?: string;
  statusGroup?: string;
  selectedOrg?: string;
  pageSize?: number;
  currentPage?: number;
  sortField?: SortField;
  sortDirection?: SortDir;
}

const STORAGE_KEY = 'dashboard_filters';

const readFilters = (): StoredFilters => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
};

const writeFilters = (f: StoredFilters) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(f));
  } catch (error) {
    logger.error('Error saving filters to localStorage', { error });
  }
};

const DURATION_HINT =
  'From the migration log when MARS has it. Otherwise estimated: the time between the migration being created and MARS first seeing it finished (checked every minute while it runs).';

export const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const stored = useMemo(readFilters, []);

  const [searchInput, setSearchInput] = useState(stored.searchQuery || '');
  const [searchQuery, setSearchQuery] = useState(stored.searchQuery || '');
  const [statusGroup, setStatusGroup] = useState<string>(stored.statusGroup || '');
  const [selectedOrg, setSelectedOrg] = useState(stored.selectedOrg || '');
  const [pageSize, setPageSize] = useState<number>(stored.pageSize || 30);
  const [currentPage, setCurrentPage] = useState<number>(stored.currentPage || 1);
  const [sortField, setSortField] = useState<SortField>(stored.sortField || 'CREATED_AT');
  const [sortDirection, setSortDirection] = useState<SortDir>(stored.sortDirection || 'DESC');
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [recent, setRecent] = useState<{ changes: MigrationChange[]; created: number; at: string } | null>(null);

  // Refetch when the watcher or a sync changes migrations, and say what changed.
  useLiveMigrations((e) => {
    if (e.changed.length || e.created) setRecent({ changes: e.changed, created: e.created, at: e.at });
  });
  useEffect(() => {
    if (!recent) return;
    const t = setTimeout(() => setRecent(null), 15_000);
    return () => clearTimeout(t);
  }, [recent]);

  // Persist every filter change.
  useEffect(() => {
    writeFilters({ searchQuery, statusGroup, selectedOrg, pageSize, currentPage, sortField, sortDirection });
  }, [searchQuery, statusGroup, selectedOrg, pageSize, currentPage, sortField, sortDirection]);

  // "/" focuses search, like GitHub.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const applySearch = useMemo(
    () =>
      debounce((q: string) => {
        setSearchQuery(q);
        setCurrentPage(1);
      }, 300),
    [],
  );
  useEffect(() => () => applySearch.cancel(), [applySearch]);

  const { data: orgData } = useQuery(GET_ORGANIZATIONS, {
    variables: { enterprise: import.meta.env.VITE_GITHUB_ENTERPRISE_NAME || '' },
    skip: !import.meta.env.VITE_GITHUB_ENTERPRISE_NAME,
  });
  const organizations: string[] = orgData?.enterprise?.organizations?.nodes?.map((n: { login: string }) => n.login) || [];

  const states = STATUS_GROUPS.find((g) => g.key === statusGroup)?.states;

  const { data, loading, error, previousData } = useQuery(GET_MIGRATIONS, {
    variables: {
      states: states && states.length ? states : undefined,
      organizationName: selectedOrg || undefined,
      pageSize,
      page: currentPage,
      orderBy: { field: sortField, direction: sortDirection },
      search: searchQuery || undefined,
    },
    fetchPolicy: 'cache-and-network',
    nextFetchPolicy: 'cache-first',
  });

  const result = (data ?? previousData)?.allMigrations;
  const migrations: Migration[] = result?.nodes || [];
  const pageInfo = result?.pageInfo;
  const matched: number = result?.matchedCount ?? 0;
  const totalPages = Math.max(1, pageInfo?.totalPages || 1);
  const pageNow = Math.min(pageInfo?.currentPage || currentPage, totalPages);
  const initialLoading = loading && !result;

  const stats = {
    total: result?.totalCount ?? 0,
    succeeded: result?.completedCount ?? 0,
    failed: result?.failedCount ?? 0,
    inProgress: result?.inProgressCount ?? 0,
    queued: result?.queuedMigrations ?? 0,
  };
  const anyFilter = !!(searchQuery || statusGroup || selectedOrg);

  const toggleStatus = (key: string) => {
    setStatusGroup((cur) => (cur === key ? '' : key));
    setCurrentPage(1);
  };

  const clearAll = () => {
    applySearch.cancel();
    setSearchInput('');
    setSearchQuery('');
    setStatusGroup('');
    setSelectedOrg('');
    setCurrentPage(1);
  };

  const handleSort = (field: SortField) => {
    if (field === sortField) {
      setSortDirection((d) => (d === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortField(field);
      setSortDirection(field === 'REPOSITORY_NAME' || field === 'ORGANIZATION_NAME' ? 'ASC' : 'DESC');
    }
    setCurrentPage(1);
  };

  const exportToCSV = useCallback(async () => {
    setIsExporting(true);
    setExportError(null);
    try {
      const response = await axios.get(`${API_BASE_URL}/api/migrations/export/csv`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'text/csv' }));
      const match = /filename="(.+)"/.exec(response.headers['content-disposition'] || '');
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', match?.[1] || 'migrations-export.csv');
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      logger.error('Error exporting CSV', { error: e instanceof Error ? e.message : 'Unknown error' });
      setExportError('Export failed. Check that the API is reachable and try again.');
    } finally {
      setIsExporting(false);
    }
  }, []);

  const SortHeader: React.FC<{ field: SortField; children: React.ReactNode; className?: string; title?: string; numeric?: boolean }> = ({
    field,
    children,
    className = '',
    title,
    numeric = false,
  }) => {
    const active = sortField === field;
    return (
      <th className={`${className} ${numeric ? 'text-right' : ''}`} aria-sort={active ? (sortDirection === 'ASC' ? 'ascending' : 'descending') : 'none'} title={title}>
        {/* Numeric columns put the sort arrow before the label, so the label ends flush with the numbers below it. */}
        <button type="button" onClick={() => handleSort(field)}
          className={`group inline-flex items-center gap-1 uppercase tracking-wide ${numeric ? 'flex-row-reverse' : ''} ${active ? 'text-fg' : 'hover:text-fg'}`}>
          {children}
          <span className={active ? 'text-accent' : 'opacity-0 group-hover:opacity-60'}>
            {active && sortDirection === 'ASC' ? <TriangleUpIcon size={14} /> : <TriangleDownIcon size={14} />}
          </span>
        </button>
      </th>
    );
  };

  const statusCards = [
    { key: 'SUCCEEDED', title: 'Succeeded', value: stats.succeeded, tone: 'success' as const, icon: <CheckCircleIcon size={18} />,
      hint: stats.total ? `${formatPercent(stats.succeeded, stats.total)} of total` : undefined },
    { key: 'FAILED', title: 'Failed', value: stats.failed, tone: 'danger' as const, icon: <XCircleIcon size={18} />,
      hint: stats.total ? `${formatPercent(stats.failed, stats.total)} of total` : undefined },
    { key: 'IN_PROGRESS', title: 'In progress', value: stats.inProgress, tone: 'info' as const, icon: <SyncIcon size={18} />,
      hint: 'Running or validating' },
    { key: 'QUEUED', title: 'Queued', value: stats.queued, tone: 'queued' as const, icon: <ClockIcon size={18} />,
      hint: 'Waiting to start' },
  ];

  // Empty database: guide the user to the first sync instead of an empty table.
  if (!initialLoading && !error && stats.total === 0 && !anyFilter) {
    return (
      <>
        <PageHeader title="Migrations" description="Track GitHub Enterprise Importer migrations across your enterprise." />
        <div className="card">
          <EmptyState
            icon={<RepoIcon size={24} />}
            title="No migrations yet"
            description="MARS hasn't synced any migrations. Choose the organizations to track in Settings and run your first sync."
            action={
              <Link to="/settings" className="btn-primary">
                <GearIcon size={16} /> Go to Settings
              </Link>
            }
          />
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Migrations"
        description={
          initialLoading ? 'Loading…' : (
            <>
              {formatNumber(stats.total)} migration{stats.total === 1 ? '' : 's'} tracked
              {import.meta.env.VITE_GITHUB_ENTERPRISE_NAME && <> in <span className="font-medium text-fg">{import.meta.env.VITE_GITHUB_ENTERPRISE_NAME}</span></>}
            </>
          )
        }
        actions={
          <>
            {import.meta.env.VITE_GITHUB_ENTERPRISE_NAME && <LiveStatus enterpriseName={import.meta.env.VITE_GITHUB_ENTERPRISE_NAME} inFlightHint={initialLoading || anyFilter ? undefined : stats.inProgress + stats.queued} />}
            <button type="button" onClick={exportToCSV} disabled={isExporting || stats.total === 0} className="btn-secondary shrink-0" title="Download every migration as CSV" aria-label="Export CSV">
              {isExporting ? <SyncIcon size={16} className="animate-spin" /> : <DownloadIcon size={16} />}
              <span className="hidden sm:inline">{isExporting ? 'Exporting…' : 'Export CSV'}</span>
            </button>
          </>
        }
      />

      {recent && (
        <div className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-info/30 bg-info/5 px-4 py-2.5 text-sm" role="status" data-testid="live-changes">
          <p className="min-w-0 text-fg">
            <span className="font-medium">Updated from GitHub: </span>
            {recent.changes.slice(0, 3).map((c, i) => (
              <React.Fragment key={c.id}>
                {i > 0 && ', '}
                <Link to={`/migrations/${c.id}`} className="font-medium text-accent hover:underline">{c.repositoryName}</Link>
                {' '}{c.from ? <>{c.from.toLowerCase().replace(/_/g, ' ')} → </> : 'new, '}<span className="font-medium">{c.to.toLowerCase().replace(/_/g, ' ')}</span>
              </React.Fragment>
            ))}
            {recent.changes.length > 3 && <> and {recent.changes.length - 3} more</>}
          </p>
          <button type="button" className="shrink-0 text-xs text-muted hover:text-fg" onClick={() => setRecent(null)} aria-label="Dismiss">Dismiss</button>
        </div>
      )}

      {exportError && <div className="mb-4"><Alert>{exportError}</Alert></div>}

      {/* Overview: total + status cards that double as filters */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="card col-span-2 flex flex-col justify-between p-4 lg:col-span-1">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-medium text-muted">Total migrations</p>
              {initialLoading ? <Skeleton className="mt-2 h-7 w-16" /> :
                <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{formatNumber(stats.total)}</p>}
            </div>
            <div className="rounded-lg bg-accent/10 p-2 text-accent"><RepoIcon size={18} /></div>
          </div>
          <SegmentBar
            className="mt-3 h-1.5"
            segments={[
              { label: 'Succeeded', value: stats.succeeded, className: 'bg-success' },
              { label: 'Failed', value: stats.failed, className: 'bg-danger' },
              { label: 'In progress', value: stats.inProgress, className: 'bg-info' },
              { label: 'Queued', value: stats.queued, className: 'bg-queued' },
            ]}
          />
        </div>
        {statusCards.map((c) => (
          <StatsCard
            key={c.key}
            title={c.title}
            value={formatNumber(c.value)}
            hint={c.hint}
            icon={c.icon}
            tone={c.tone}
            loading={initialLoading}
            onClick={() => toggleStatus(c.key)}
            active={statusGroup === c.key}
          />
        ))}
      </div>

      {/* Table */}
      <section className="card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted"><SearchIcon size={16} /></span>
            <input
              ref={searchRef}
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                applySearch(e.target.value);
              }}
              placeholder="Search repositories, organizations or failure reasons"
              aria-label="Search migrations"
              className="input pl-9 pr-10"
            />
            {!searchInput && <span className="pointer-events-none absolute inset-y-0 right-3 hidden items-center sm:flex"><kbd className="kbd">/</kbd></span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusGroup}
              onChange={(e) => { setStatusGroup(e.target.value); setCurrentPage(1); }}
              className="input w-auto"
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              {STATUS_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
            </select>
            <select
              value={selectedOrg}
              onChange={(e) => { setSelectedOrg(e.target.value); setCurrentPage(1); }}
              className="input w-auto max-w-[14rem]"
              aria-label="Filter by organization"
            >
              <option value="">All organizations</option>
              {organizations.map((org) => <option key={org} value={org}>{org}</option>)}
            </select>
            {anyFilter && (
              <button type="button" onClick={clearAll} className="btn-ghost">
                <XIcon size={16} /> Clear
              </button>
            )}
          </div>
        </div>

        {error && <div className="p-4"><Alert title="Couldn't load migrations">{error.message}</Alert></div>}

        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead className="table-head">
              <tr>
                <SortHeader field="REPOSITORY_NAME">Repository</SortHeader>
                <SortHeader field="STATE" className="hidden sm:table-cell">Status</SortHeader>
                <SortHeader field="CREATED_AT">Started</SortHeader>
                <SortHeader field="DURATION" numeric className="hidden md:table-cell" title={DURATION_HINT}>Duration*</SortHeader>
                <SortHeader field="WARNINGS_COUNT" numeric className="hidden md:table-cell">Warnings</SortHeader>
                <th className="hidden lg:table-cell">Details</th>
              </tr>
            </thead>
            <tbody className={loading && result ? 'opacity-60 transition-opacity' : ''}>
              {initialLoading &&
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="table-row">
                    <td><Skeleton className="h-4 w-48" /><Skeleton className="mt-2 h-3 w-24" /></td>
                    <td className="hidden sm:table-cell"><Skeleton className="h-5 w-20 rounded-full" /></td>
                    <td><Skeleton className="h-4 w-24" /></td>
                    <td className="hidden md:table-cell"><Skeleton className="ml-auto h-4 w-12" /></td>
                    <td className="hidden md:table-cell"><Skeleton className="ml-auto h-4 w-6" /></td>
                    <td className="hidden lg:table-cell"><Skeleton className="h-4 w-40" /></td>
                  </tr>
                ))}

              {!initialLoading && migrations.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      icon={<SearchIcon size={24} />}
                      title="No migrations match these filters"
                      description="Try a different search term, status or organization."
                      action={<button type="button" onClick={clearAll} className="btn-secondary">Clear filters</button>}
                    />
                  </td>
                </tr>
              )}

              {migrations.map((m) => {
                const failed = m.state === MigrationState.FAILED || m.state === MigrationState.FAILED_VALIDATION;
                return (
                  <tr
                    key={m.id}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('a,button')) return;
                      navigate(`/migrations/${m.id}`);
                    }}
                    className="table-row cursor-pointer transition-colors hover:bg-subtle"
                  >
                    <td className="max-w-[22rem]">
                      <Link to={`/migrations/${m.id}`} className="block truncate font-medium text-fg hover:text-accent" title={m.repositoryName}>
                        {m.repositoryName}
                      </Link>
                      <span className="mt-0.5 block truncate text-xs text-muted">{m.organizationName}</span>
                      <span className="mt-1.5 block sm:hidden"><MigrationStatusBadge status={m.state} /></span>
                    </td>
                    <td className="hidden sm:table-cell"><MigrationStatusBadge status={m.state} /></td>
                    <td className="whitespace-nowrap">
                      <span title={formatDateTime(m.createdAt)}>{formatRelative(m.createdAt)}</span>
                    </td>
                    <td className="hidden whitespace-nowrap text-right tabular-nums text-muted md:table-cell" title={DURATION_HINT}>{formatDuration(m.duration)}</td>
                    <td className="hidden text-right tabular-nums md:table-cell">
                      {m.warningsCount ? (
                        <span className="inline-flex items-center gap-1 text-warning"><AlertIcon size={14} />{m.warningsCount}</span>
                      ) : (
                        <span className="text-muted">0</span>
                      )}
                    </td>
                    <td className="hidden max-w-[24rem] lg:table-cell">
                      {failed && m.failureReason ? (
                        <span className="line-clamp-2 text-xs text-danger" title={m.failureReason}>{m.failureReason}</span>
                      ) : m.state === MigrationState.SUCCEEDED ? (
                        <a
                          href={`https://github.com/${m.organizationName}/${m.repositoryName}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-muted hover:text-accent"
                        >
                          <LinkExternalIcon size={12} /> View on GitHub
                        </a>
                      ) : (
                        <span className="text-xs text-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Footer: counts, page size, pager */}
        {matched > 0 && (
          <div className="flex flex-col items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-muted sm:flex-row">
            <div className="flex items-center gap-3">
              <span>
                {formatNumber((pageNow - 1) * pageSize + 1)}–{formatNumber(Math.min(pageNow * pageSize, matched))} of{' '}
                <span className="font-medium text-fg">{formatNumber(matched)}</span>
              </span>
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setCurrentPage(1); }}
                className="input h-8 w-auto py-0 text-xs"
                aria-label="Rows per page"
              >
                {[10, 30, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
              </select>
            </div>
            <div className="flex items-center gap-1">
              <button type="button" className="btn-ghost h-8 px-2" disabled={pageNow <= 1} onClick={() => setCurrentPage(pageNow - 1)} aria-label="Previous page">
                <ChevronLeftIcon size={16} />
              </button>
              <span className="px-2 tabular-nums">Page {pageNow} of {totalPages}</span>
              <button type="button" className="btn-ghost h-8 px-2" disabled={pageNow >= totalPages} onClick={() => setCurrentPage(pageNow + 1)} aria-label="Next page">
                <ChevronRightIcon size={16} />
              </button>
            </div>
          </div>
        )}
      </section>
      <p className="mt-3 text-xs text-muted">* {DURATION_HINT}</p>
    </>
  );
};

export default Dashboard;
