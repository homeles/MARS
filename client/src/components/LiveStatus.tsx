import React, { useEffect, useState } from 'react';
import { gql, useMutation, useQuery, useSubscription } from '@apollo/client';
import { SyncIcon } from '@primer/octicons-react';
import { formatDateTime, formatRelative } from '../utils/format';

/**
 * Shows when the watcher last checked GitHub, and a "Check now" button.
 * The watcher (server) refreshes in-flight migrations every 60 s and looks for
 * new ones; this component only reports on it.
 */

const WATCHER_FIELDS = gql`
  fragment WatcherFields on WatcherStatus {
    enterpriseName
    enabled
    running
    intervalSeconds
    inFlight
    trackedOrganizations
    lastCheckAt
    lastChangeAt
    nextCheckAt
    lastError
    skippedReason
    lastCheck { checked discovered updated apiCalls durationMs }
  }
`;

const GET_WATCHER = gql`
  query GetWatcherStatus($enterpriseName: String!) {
    watcherStatus(enterpriseName: $enterpriseName) { ...WatcherFields fullSyncRunning }
  }
  ${WATCHER_FIELDS}
`;

const WATCHER_SUB = gql`
  subscription OnWatcherStatus($enterpriseName: String!) {
    watcherStatusUpdated(enterpriseName: $enterpriseName) { ...WatcherFields }
  }
  ${WATCHER_FIELDS}
`;

const CHECK_NOW = gql`
  mutation CheckMigrationsNow($enterpriseName: String!) {
    checkMigrationsNow(enterpriseName: $enterpriseName) { ...WatcherFields }
  }
  ${WATCHER_FIELDS}
`;

interface WatcherStatus {
  enabled: boolean;
  running: boolean;
  intervalSeconds: number;
  inFlight: number;
  trackedOrganizations: number;
  lastCheckAt?: string | null;
  nextCheckAt?: string | null;
  lastError?: string | null;
  skippedReason?: string | null;
  fullSyncRunning?: boolean | null;
}

const LiveStatus: React.FC<{ enterpriseName: string; inFlightHint?: number }> = ({ enterpriseName, inFlightHint }) => {
  const { data } = useQuery<{ watcherStatus: WatcherStatus }>(GET_WATCHER, { variables: { enterpriseName }, skip: !enterpriseName });
  const { data: live } = useSubscription<{ watcherStatusUpdated: WatcherStatus }>(WATCHER_SUB, { variables: { enterpriseName }, skip: !enterpriseName });
  const [checkNow, { loading }] = useMutation(CHECK_NOW, { variables: { enterpriseName } });
  const [, setTick] = useState(0);

  // Keep "checked 20 s ago" current.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  const latest = [live?.watcherStatusUpdated, data?.watcherStatus]
    .filter(Boolean)
    .sort((a, b) => Date.parse(b!.lastCheckAt || '0') - Date.parse(a!.lastCheckAt || '0'))[0];
  if (!latest) return null;
  // The page knows the current count from its own query; prefer it over the watcher's last count.
  const s = inFlightHint !== undefined ? { ...latest, inFlight: inFlightHint } : latest;

  if (!s.enabled) {
    return (
      <span className="text-xs text-muted" title="Turn on live updates in Settings">
        Live updates off
      </span>
    );
  }

  const busy = loading || s.running;
  const dot = s.lastError ? 'bg-danger' : s.skippedReason ? 'bg-warning' : 'bg-success';
  const label = busy
    ? 'Checking GitHub…'
    : s.lastCheckAt
      ? `Checked ${formatRelative(s.lastCheckAt)}`
      : 'Waiting for first check';
  const detail = s.lastError
    ? `Last check failed: ${s.lastError}`
    : s.skippedReason
      ? `Paused: ${s.skippedReason}`
      : s.inFlight > 0
        ? `${s.inFlight} in flight · checking every ${s.intervalSeconds < 60 ? `${s.intervalSeconds} s` : `${Math.round(s.intervalSeconds / 60)} min`}`
        : 'Nothing in flight · checks for new ones every 5 min';

  return (
    <div className="flex min-w-0 items-center gap-3" data-testid="live-status" data-grow>
      <span className="min-w-0 text-left text-xs leading-tight sm:text-right" title={s.lastCheckAt ? `Last check ${formatDateTime(s.lastCheckAt)}${s.nextCheckAt ? ` · next ${formatDateTime(s.nextCheckAt)}` : ''}` : undefined}>
        <span className="inline-flex items-center gap-1.5 font-medium text-fg">
          <span className={`relative flex h-2 w-2`}>
            {!s.lastError && !s.skippedReason && <span className={`absolute inline-flex h-full w-full rounded-full ${dot} opacity-60 ${s.inFlight > 0 ? 'animate-ping' : ''}`} />}
            <span className={`relative inline-flex h-2 w-2 rounded-full ${dot}`} />
          </span>
          {label}
        </span>
        <span className={`block truncate ${s.lastError ? 'text-danger' : s.skippedReason ? 'text-warning' : 'text-muted'}`} title={detail}>{detail}</span>
      </span>
      <button type="button" className="btn-secondary shrink-0" disabled={busy} onClick={() => checkNow()} title="Check GitHub for changes now">
        <SyncIcon size={16} className={busy ? 'animate-spin' : ''} /> <span className="hidden sm:inline">Check now</span>
      </button>
    </div>
  );
};

export default LiveStatus;
