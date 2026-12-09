import React, { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, gql } from '@apollo/client';
import {
  LinkExternalIcon,
  TrashIcon,
  CopyIcon,
  CheckIcon,
  AlertIcon,
  XCircleIcon,
  RepoIcon,
  OrganizationIcon,
  ArrowRightIcon,
} from '@primer/octicons-react';
import MigrationStatusBadge from '../components/MigrationStatusBadge';
import { PageHeader, Card, Field, Alert, Skeleton, EmptyState } from '../components/ui';
import MigrationLogCard, { GET_MIGRATION_LOG, MigrationLogData, formatSeconds } from '../components/MigrationLogCard';
import { Migration, MigrationState } from '../types';
import { logger } from '../utils/logger';
import { useLiveMigrations } from '../utils/useLiveMigrations';
import { formatDateTime, formatDuration, formatRelative, formatSourceType } from '../utils/format';

const DELETE_MIGRATION = gql`
  mutation DeleteMigration($id: ID!) {
    deleteMigration(id: $id)
  }
`;

const GET_MIGRATION = gql`
  query GetMigration($id: ID!) {
    migration(id: $id) {
      id
      githubId
      databaseId
      repositoryName
      sourceUrl
      state
      warningsCount
      failureReason
      createdAt
      organizationName
      enterpriseName
      targetOrganizationName
      duration
      migrationSource {
        id
        name
        type
        url
      }
    }
  }
`;

const CopyButton: React.FC<{ value: string; label: string }> = ({ value, label }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable over plain HTTP on some browsers */
        }
      }}
      className="-mt-0.5 inline-flex shrink-0 rounded p-1 text-muted hover:bg-subtle hover:text-fg"
      aria-label={`Copy ${label}`}
      title={copied ? 'Copied' : `Copy ${label}`}
    >
      {copied ? <CheckIcon size={14} className="text-success" /> : <CopyIcon size={14} />}
    </button>
  );
};

const ExternalLink: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" title={href}
    className="inline-flex max-w-full items-center gap-1 text-accent hover:underline">
    <span className="min-w-0 truncate">{children}</span>
    <LinkExternalIcon size={12} className="shrink-0" />
  </a>
);

const MigrationDetails: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  useLiveMigrations();

  const { data, loading, error } = useQuery(GET_MIGRATION, {
    variables: { id },
    onError: (e) => logger.error('Failed to fetch migration details', { error: e.message }),
  });

  const [deleteMigration, { loading: deleting }] = useMutation(DELETE_MIGRATION, {
    onCompleted: () => navigate('/'),
    onError: (e) => {
      logger.error('Failed to delete migration', { error: e.message });
      setDeleteError(e.message);
    },
  });

  const migration: Migration | undefined = data?.migration;
  const finished = !!migration && [MigrationState.SUCCEEDED, MigrationState.FAILED, MigrationState.FAILED_VALIDATION].includes(migration.state);
  const { data: logData } = useQuery<{ migrationLog: MigrationLogData | null }>(GET_MIGRATION_LOG, {
    variables: { migrationId: migration?.id },
    skip: !finished,
    fetchPolicy: 'cache-only',
  });
  const logRunTime = logData?.migrationLog?.status === 'AVAILABLE' ? logData.migrationLog.durationMs : undefined;
  const back = { label: 'Migrations', to: '/' };

  if (loading) {
    return (
      <>
        <PageHeader title="Loading…" breadcrumb={back} />
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="card space-y-4 p-5 lg:col-span-2">
            <Skeleton className="h-5 w-1/3" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" />
          </div>
          <div className="card space-y-4 p-5"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
        </div>
      </>
    );
  }

  if (error) {
    return (
      <>
        <PageHeader title="Migration" breadcrumb={back} />
        <Alert title="Couldn't load this migration">{error.message}</Alert>
      </>
    );
  }

  if (!migration) {
    return (
      <>
        <PageHeader title="Migration not found" breadcrumb={back} />
        <div className="card">
          <EmptyState icon={<RepoIcon size={24} />} title="This migration doesn't exist"
            description="It may have been deleted from the local database." />
        </div>
      </>
    );
  }

  const repoUrl = `https://github.com/${migration.organizationName}/${migration.repositoryName}`;
  const failed = migration.state === MigrationState.FAILED || migration.state === MigrationState.FAILED_VALIDATION;
  const succeeded = migration.state === MigrationState.SUCCEEDED;

  return (
    <>
      <PageHeader
        breadcrumb={back}
        title={migration.repositoryName}
        description={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <MigrationStatusBadge status={migration.state} size="md" />
            <span className="inline-flex items-center gap-1"><OrganizationIcon size={14} /> {migration.organizationName}</span>
            <span title={formatDateTime(migration.createdAt)}>Started {formatRelative(migration.createdAt)}</span>
          </span>
        }
        actions={
          <>
            {succeeded && (
              <a href={repoUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary">
                <LinkExternalIcon size={16} /> Open on GitHub
              </a>
            )}
            <button type="button" className="btn-danger" onClick={() => setConfirming(true)}>
              <TrashIcon size={16} /> Delete
            </button>
          </>
        }
      />

      {confirming && (
        <div className="mb-6 rounded-xl border border-danger/40 bg-danger/5 p-4" role="alertdialog" aria-labelledby="del-title">
          <p id="del-title" className="text-sm font-semibold text-fg">Delete this migration from MARS?</p>
          <p className="mt-1 text-sm text-muted">
            This removes it from the local database only. Nothing changes on GitHub, and the next sync of{' '}
            <span className="font-medium text-fg">{migration.organizationName}</span> will add it back.
          </p>
          {deleteError && <div className="mt-3"><Alert>{deleteError}</Alert></div>}
          <div className="mt-3 flex gap-2">
            <button type="button" className="btn bg-danger text-white hover:bg-danger/90" disabled={deleting}
              onClick={() => deleteMigration({ variables: { id: migration.id } })}>
              {deleting ? 'Deleting…' : 'Delete migration'}
            </button>
            <button type="button" className="btn-secondary" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}

      {failed && (
        <div className="mb-6 rounded-xl border border-danger/30 bg-danger/5 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-danger"><XCircleIcon size={16} /> Failure reason</p>
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[13px] text-fg">{migration.failureReason || 'GitHub did not report a reason.'}</pre>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3 [&>*]:min-w-0">
        <div className="space-y-6 lg:col-span-2">
          {/* Source -> destination */}
          <Card title="Route">
            <div className="grid items-center gap-4 sm:grid-cols-[1fr_auto_1fr]">
              <div className="min-w-0 rounded-lg border border-line bg-subtle p-4">
                <p className="label">Source</p>
                <p className="mt-1 truncate text-sm font-medium">{migration.migrationSource?.name || formatSourceType(migration.migrationSource?.type)}</p>
                {migration.sourceUrl && <div className="mt-1 text-xs"><ExternalLink href={migration.sourceUrl}>{migration.sourceUrl.replace(/^https?:\/\//, '')}</ExternalLink></div>}
              </div>
              <div className="hidden justify-center text-muted sm:flex"><ArrowRightIcon size={20} /></div>
              <div className="min-w-0 rounded-lg border border-line bg-subtle p-4">
                <p className="label">Destination</p>
                <p className="mt-1 truncate text-sm font-medium">{migration.targetOrganizationName || migration.organizationName}/{migration.repositoryName}</p>
                <div className="mt-1 text-xs">
                  {succeeded ? <ExternalLink href={repoUrl}>{repoUrl.replace(/^https:\/\//, '')}</ExternalLink>
                    : <span className="text-muted">Available once the migration succeeds</span>}
                </div>
              </div>
            </div>
          </Card>

          <Card title="Details">
            <dl className="grid gap-5 sm:grid-cols-2">
              <Field label="Started">{formatDateTime(migration.createdAt)}</Field>
              {logRunTime !== undefined && logRunTime !== null ? (
                <Field label={<span title="From the migration log's timestamps.">Duration</span>}>{formatSeconds(logRunTime)}</Field>
              ) : (
                <Field label={<span title="GitHub doesn't report a finish time. Until MARS has the migration log, this is the time until MARS first saw the migration finished (checked every minute while it runs).">Duration (estimated)</span>}>
                  {succeeded ? formatDuration(migration.duration) : <span className="text-muted">Not finished</span>}
                </Field>
              )}
              <Field label="Warnings">
                {migration.warningsCount ? (
                  <a href="#migration-log" className="inline-flex items-center gap-1 text-warning hover:underline"
                    onClick={(e) => { e.preventDefault(); document.getElementById('migration-log')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
                    <AlertIcon size={14} />{migration.warningsCount} warning{migration.warningsCount === 1 ? '' : 's'}
                  </a>
                ) : 'None'}
              </Field>
              <Field label="Enterprise">{migration.enterpriseName}</Field>
            </dl>
          </Card>

          <div id="migration-log" className="scroll-mt-20">
            <MigrationLogCard migrationId={migration.id} repositoryName={migration.repositoryName} finished={finished} failed={failed} />
          </div>
        </div>

        <Card title="Identifiers">
          <dl className="space-y-4">
            <Field label="GitHub migration ID" mono>
              <span className="flex items-start gap-1"><span className="min-w-0 break-all">{migration.githubId}</span><CopyButton value={migration.githubId} label="GitHub ID" /></span>
            </Field>
            {migration.databaseId && (
              <Field label="Database ID" mono>
                <span className="flex items-start gap-1"><span className="min-w-0 break-all">{migration.databaseId}</span><CopyButton value={migration.databaseId} label="database ID" /></span>
              </Field>
            )}
            {migration.migrationSource && (
              <>
                <Field label="Source type">{formatSourceType(migration.migrationSource.type)}</Field>
                <Field label="Source ID" mono><span className="break-all">{migration.migrationSource.id}</span></Field>
              </>
            )}
          </dl>
        </Card>
      </div>
    </>
  );
};

export default MigrationDetails;
