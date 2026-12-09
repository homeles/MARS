import React, { useState, useEffect } from 'react';
import { useQuery, useMutation, useSubscription } from '@apollo/client';
import { logger } from '../utils/logger';
import { gql } from '@apollo/client';
import SyncProgress from '../components/SyncProgress';
import SyncHistoryTable from '../components/SyncHistoryTable';
import { Card, Alert, Skeleton, EmptyState } from '../components/ui';
import { formatDateTime, formatRelative } from '../utils/format';
import {
  SyncIcon, ShieldCheckIcon, OrganizationIcon, CheckCircleIcon, XCircleIcon, KeyIcon, ClockIcon, LinkExternalIcon, AlertIcon, InfoIcon,
} from '@primer/octicons-react';

const SYNC_MIGRATIONS = gql`
  mutation SyncMigrations($enterpriseName: String!, $token: String!, $selectedOrganizations: [String!]) {
    syncMigrations(enterpriseName: $enterpriseName, token: $token, selectedOrganizations: $selectedOrganizations) {
      success
      message
      progress {
        organizationName
        totalPages
        currentPage
        migrationsCount
        isCompleted
        error
      }
    }
  }
`;

const CHECK_ORG_ACCESS = gql`
  mutation CheckOrgAccess($enterpriseName: String!, $token: String!) {
    checkOrgAccess(enterpriseName: $enterpriseName, token: $token) {
      orgId
      orgLogin
      hasAccess
      errorMessage
      lastChecked
    }
  }
`;

const GET_ENTERPRISE_ORGS = gql`
  query GetEnterpriseOrgs($enterpriseName: String!) {
    enterprise(slug: $enterpriseName) {
      organizations(first: 100) {
        nodes {
          login
        }
      }
    }
  }
`;

const GET_ORG_ACCESS_STATUS = gql`
  query GetOrgAccessStatus($enterpriseName: String!) {
    orgAccessStatus(enterpriseName: $enterpriseName) {
      orgId
      orgLogin
      hasAccess
      errorMessage
      lastChecked
    }
  }
`;

const GET_SYNC_HISTORIES = gql`
  query GetSyncHistories($enterpriseName: String!, $limit: Int, $offset: Int) {
    syncHistories(enterpriseName: $enterpriseName, limit: $limit, offset: $offset) {
      syncId
      enterpriseName
      startTime
      endTime
      status
      completedOrganizations
      totalOrganizations
      organizations {
        login
        totalMigrations
        totalPages
        elapsedTimeMs
        errors
        latestMigrationDate
      }
    }
  }
`;

const SYNC_HISTORY_SUBSCRIPTION = gql`
  subscription OnSyncHistoryUpdated($enterpriseName: String!, $syncId: String) {
    syncHistoryUpdated(enterpriseName: $enterpriseName, syncId: $syncId) {
      syncId
      enterpriseName
      startTime
      endTime
      status
      completedOrganizations
      totalOrganizations
      organizations {
        login
        totalMigrations
        totalPages
        elapsedTimeMs
        errors
        latestMigrationDate
      }
    }
  }
`;

const SYNC_PROGRESS_SUBSCRIPTION = gql`
  subscription OnSyncProgressUpdated($enterpriseName: String!) {
    syncProgressUpdated(enterpriseName: $enterpriseName) {
      organizationName
      totalPages
      currentPage
      migrationsCount
      isCompleted
      error
      estimatedTimeRemainingMs
      elapsedTimeMs
      processingRate
    }
  }
`;

const GET_CRON_CONFIG = gql`
  query GetCronConfig($enterpriseName: String!) {
    cronConfig(enterpriseName: $enterpriseName) {
      schedule
      enabled
      lastRun
      nextRun
      watchEnabled
      watchIntervalSeconds
      trackedOrganizations
    }
  }
`;

const UPDATE_WATCHER = gql`
  mutation UpdateWatcherConfig($enterpriseName: String!, $enabled: Boolean!, $intervalSeconds: Int) {
    updateWatcherConfig(enterpriseName: $enterpriseName, enabled: $enabled, intervalSeconds: $intervalSeconds) {
      enabled
      intervalSeconds
    }
  }
`;

const SET_TRACKED_ORGS = gql`
  mutation SetTrackedOrganizations($enterpriseName: String!, $organizations: [String!]!) {
    setTrackedOrganizations(enterpriseName: $enterpriseName, organizations: $organizations)
  }
`;

const WATCH_INTERVALS: Array<{ label: string; seconds: number }> = [
  { label: '30 s', seconds: 30 },
  { label: '1 min', seconds: 60 },
  { label: '5 min', seconds: 300 },
];

const UPDATE_CRON_CONFIG = gql`
  mutation UpdateCronConfig($enterpriseName: String!, $schedule: String!, $enabled: Boolean!) {
    updateCronConfig(enterpriseName: $enterpriseName, schedule: $schedule, enabled: $enabled) {
      schedule
      enabled
      lastRun
      nextRun
    }
  }
`;

interface AccessStatus {
  orgLogin: string;
  hasAccess: boolean;
  errorMessage?: string | null;
  lastChecked?: string | null;
}

const CRON_PRESETS: Array<{ label: string; expr: string }> = [
  { label: 'Daily at midnight', expr: '0 0 * * *' },
  { label: 'Every 6 hours', expr: '0 */6 * * *' },
  { label: 'Weekdays at 8:00', expr: '0 8 * * 1-5' },
  { label: 'Every hour', expr: '0 * * * *' },
];

interface LogData {
  error: string;
}

export const Settings: React.FC = () => {
  const [selectedEnterprise] = useState<string>(import.meta.env.VITE_GITHUB_ENTERPRISE_NAME || '');
  const [accessToken] = useState<string>(import.meta.env.VITE_GITHUB_TOKEN || '');
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<Error | null>(null);
  // Initialize selectedOrgs from localStorage or empty array
  const [selectedOrgs, setSelectedOrgs] = useState<string[]>(() => {
    try {
      const storedOrgs = localStorage.getItem('selectedOrganizations');
      return storedOrgs ? JSON.parse(storedOrgs) : [];
    } catch (error) {
      console.error('Error loading stored organizations:', error);
      return [];
    }
  });
  const [syncHistoryLimit] = useState<number>(10); // Number of records to fetch
  const [syncProgress, setSyncProgress] = useState<Array<{
    organizationName: string;
    totalPages: number;
    currentPage: number;
    migrationsCount: number;
    isCompleted: boolean;
    error?: string;
  }>>([]);
  const [cronSchedule, setCronSchedule] = useState<string>('0 0 * * *'); // Default to daily at midnight
  const [cronEnabled, setCronEnabled] = useState<boolean>(false);

  const [watchEnabled, setWatchEnabled] = useState<boolean>(true);
  const [watchInterval, setWatchInterval] = useState<number>(60);
  const [updateWatcher, { loading: updatingWatcher }] = useMutation(UPDATE_WATCHER, { onCompleted: () => refetchCronConfig() });
  const [setTrackedOrgs] = useMutation(SET_TRACKED_ORGS);
  const [syncMigrations] = useMutation(SYNC_MIGRATIONS);
  const [checkOrgAccessMutation] = useMutation(CHECK_ORG_ACCESS);
  const [updateCronConfig, { loading: updatingCron }] = useMutation(UPDATE_CRON_CONFIG, {
    onCompleted: () => {
      // Refetch cron config after update
      refetchCronConfig();
    }
  });

  const { data: organizationsData, loading: orgsLoading, error: orgsError } = useQuery(GET_ENTERPRISE_ORGS, {
    variables: { enterpriseName: selectedEnterprise },
    skip: !selectedEnterprise || !accessToken
  });

  // Add CronConfig query
  const { data: cronConfigData, refetch: refetchCronConfig } = useQuery(GET_CRON_CONFIG, {
    variables: { enterpriseName: selectedEnterprise },
    skip: !selectedEnterprise,
    onCompleted: (data) => {
      if (data?.cronConfig) {
        setCronSchedule(data.cronConfig.schedule);
        setCronEnabled(data.cronConfig.enabled);
        setWatchEnabled(data.cronConfig.watchEnabled !== false);
        setWatchInterval(data.cronConfig.watchIntervalSeconds || 60);
      }
    }
  });

  // Query for sync histories
  const { 
    data: syncHistoriesData, 
    loading: syncHistoriesLoading, 
    error: syncHistoriesError,
    refetch: refetchSyncHistories 
  } = useQuery(GET_SYNC_HISTORIES, {
    variables: { 
      enterpriseName: selectedEnterprise,
      limit: syncHistoryLimit,
      offset: 0
    },
    skip: !selectedEnterprise,
    fetchPolicy: 'network-only'
  });

  // Subscribe to sync history updates
  useSubscription(SYNC_HISTORY_SUBSCRIPTION, {
    variables: { 
      enterpriseName: selectedEnterprise
    },
    skip: !selectedEnterprise,
    onData: () => {
      // Refetch sync histories when a new sync history is updated
      refetchSyncHistories();
    }
  });

  // Effect to load organizations from the last sync if there are no stored selections
  useEffect(() => {
    if (selectedOrgs.length === 0 && 
        syncHistoriesData?.syncHistories && 
        syncHistoriesData.syncHistories.length > 0) {
      
      // Get the most recent sync history
      const latestSync = syncHistoriesData.syncHistories[0];
      
      // Extract organization logins from the successful sync
      if (latestSync && latestSync.status === 'completed' && latestSync.organizations) {
        const syncedOrgs = latestSync.organizations
          .filter((org: { login?: string }) => org && org.login)
          .map((org: { login: string }) => org.login);
        
        if (syncedOrgs.length > 0) {
          console.log('Pre-selecting organizations from the most recent sync:', syncedOrgs);
          setSelectedOrgs(syncedOrgs);
          
          // Save to localStorage
          try {
            localStorage.setItem('selectedOrganizations', JSON.stringify(syncedOrgs));
          } catch (error) {
            console.error('Error saving organization selection to localStorage:', error);
          }
        }
      }
    }
  }, [syncHistoriesData, selectedOrgs.length]);

  // The server's tracked list drives the scheduled sync and the watcher, so keep it in step with the checkboxes.
  const trackedFromServer: string[] | undefined = cronConfigData?.cronConfig?.trackedOrganizations;
  const selectionTouched = React.useRef(false);
  useEffect(() => {
    if (!selectionTouched.current || !selectedEnterprise) return;
    const t = setTimeout(() => {
      setTrackedOrgs({ variables: { enterpriseName: selectedEnterprise, organizations: selectedOrgs } }).catch((e) =>
        logger.error('Failed to save tracked organizations', { error: e instanceof Error ? e.message : String(e) }));
    }, 600);
    return () => clearTimeout(t);
  }, [selectedOrgs, selectedEnterprise, setTrackedOrgs]);
  // First visit on this browser: start from the server's list.
  useEffect(() => {
    if (!selectionTouched.current && trackedFromServer?.length && selectedOrgs.length === 0) {
      setSelectedOrgs(trackedFromServer);
    }
  }, [trackedFromServer, selectedOrgs.length]);

  const listedOrgs: string[] = organizationsData?.enterprise?.organizations?.nodes?.map((node: { login: string }) => node.login) || [];

  const { data: accessData, refetch: refetchAccess } = useQuery(GET_ORG_ACCESS_STATUS, {
    variables: { enterpriseName: selectedEnterprise },
    skip: !selectedEnterprise
  });

  const accessStatuses: AccessStatus[] = accessData?.orgAccessStatus || [];
  // If the enterprise org list can't be loaded, fall back to the orgs from the last access check.
  const organizations: string[] = listedOrgs.length ? listedOrgs : accessStatuses.map((a) => a.orgLogin);

  // Add subscription with improved error handling and logging
  useSubscription(
    SYNC_PROGRESS_SUBSCRIPTION,
    {
      variables: { enterpriseName: selectedEnterprise },
      skip: !selectedEnterprise || !syncing, // Only subscribe when enterprise is selected and sync is in progress
      onData: ({ data }) => {
        if (data?.data?.syncProgressUpdated) {
          const progressUpdate = data.data.syncProgressUpdated;
          console.log('Received sync progress update:', progressUpdate);
          
          // Update the progress state
          setSyncProgress(progressUpdate);
          
          // Check if all organizations are completed or have errors
          const allCompleted = progressUpdate.every((org: { isCompleted: boolean }) => org.isCompleted === true);
          if (allCompleted && syncing) {
            console.log('All organizations completed syncing');
            // Add a small delay to ensure the final progress state is displayed
            setTimeout(() => setSyncing(false), 1000);
          }
        }
      },
      onError: (error) => {
        console.error('Subscription error:', error);
        logger.error('Sync progress subscription error', { error: error.message });
        // Set syncing to false on error to allow restarting
        setSyncing(false);
      }
    }
  );

  const handleOrgSelection = (orgLogin: string, checked: boolean) => {
    selectionTouched.current = true;
    let newSelectedOrgs: string[];
    if (checked) {
      newSelectedOrgs = [...selectedOrgs, orgLogin];
    } else {
      newSelectedOrgs = selectedOrgs.filter((org: string) => org !== orgLogin);
    }
    // Update state
    setSelectedOrgs(newSelectedOrgs);
    // Save to localStorage
    try {
      localStorage.setItem('selectedOrganizations', JSON.stringify(newSelectedOrgs));
    } catch (error) {
      console.error('Error saving organization selection to localStorage:', error);
    }
  };

  const toggleAllOrgs = (checked: boolean) => {
    selectionTouched.current = true;
    let newSelectedOrgs: string[];
    if (checked) {
      newSelectedOrgs = accessStatuses
        .filter(status => status.hasAccess)
        .map(status => status.orgLogin);
    } else {
      newSelectedOrgs = [];
    }
    // Update state
    setSelectedOrgs(newSelectedOrgs);
    // Save to localStorage
    try {
      localStorage.setItem('selectedOrganizations', JSON.stringify(newSelectedOrgs));
    } catch (error) {
      console.error('Error saving organization selection to localStorage:', error);
    }
  };

  const checkOrgAccess = async () => {
    setCheckingAccess(true);
    
    try {
      await checkOrgAccessMutation({
        variables: {
          enterpriseName: selectedEnterprise,
          token: accessToken
        }
      });
      
      await refetchAccess();
    } catch (error) {
      const errorData: LogData = {
        error: error instanceof Error ? error.message : 'Unknown error'
      };
      logger.error('Failed to check organization access', errorData);
    } finally {
      setCheckingAccess(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setSyncError(null);
    
    try {
      // Save enterprise name to localStorage
      localStorage.setItem('selectedEnterprise', selectedEnterprise);
      
      // Initialize progress for selected organizations
      // ...existing code...
      // Skip organizations the last access check marked as inaccessible.
      const checkedAccess: AccessStatus[] = accessData?.orgAccessStatus || [];
      const orgsToSync = checkedAccess.length
        ? selectedOrgs.filter((o) => checkedAccess.some((a) => a.orgLogin === o && a.hasAccess))
        : selectedOrgs;
      const initialProgress = orgsToSync.length > 0 
        ? orgsToSync.map(org => ({
            organizationName: org,
            totalPages: 0,
            currentPage: 0,
            migrationsCount: 0,
            isCompleted: false,
            error: undefined,
            estimatedTimeRemainingMs: undefined,
            elapsedTimeMs: undefined,
            processingRate: undefined
          }))
        : [];
      
      setSyncProgress(initialProgress);
      console.log('Starting sync with initial progress:', initialProgress);

      const result = await syncMigrations({
        variables: {
          enterpriseName: selectedEnterprise,
          token: accessToken,
          selectedOrganizations: orgsToSync.length > 0 ? orgsToSync : null
        }
      });

      if (result.data.syncMigrations.success) {
        // Initial progress update from the mutation result
        if (result.data.syncMigrations.progress?.length > 0) {
          console.log('Initial progress from mutation:', result.data.syncMigrations.progress);
          setSyncProgress(result.data.syncMigrations.progress);
        }
        
        // Keep syncing flag true to maintain subscription
        // We'll set it to false when all orgs are completed or on error
      } else {
        setSyncError(new Error(result.data.syncMigrations.message));
        setSyncing(false); // Stop syncing flag on error
      }
    } catch (error) {
      setSyncError(error instanceof Error ? error : new Error('Unknown error occurred'));
      setSyncing(false); // Stop syncing flag on error
      
      const logData: LogData = {
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      };
      logger.error('Error syncing migrations:', logData);
    }
  };

  const handleCronUpdate = async () => {
    try {
      await Promise.all([
        updateCronConfig({
          variables: {
            enterpriseName: selectedEnterprise,
            schedule: cronSchedule,
            enabled: cronEnabled
          }
        }),
        updateWatcher({ variables: { enterpriseName: selectedEnterprise, enabled: watchEnabled, intervalSeconds: watchInterval } }),
      ]);
    } catch (error) {
      console.error('Error updating sync settings:', error);
    }
  };

  const accessible = accessStatuses.filter((s) => s.hasAccess).map((s) => s.orgLogin);
  const accessChecked = accessStatuses.length > 0;
  /** Selected orgs minus any the last access check marked inaccessible. */
  const syncableOrgs = accessChecked ? selectedOrgs.filter((o) => accessible.includes(o)) : selectedOrgs;
  const lastChecked = accessStatuses.map((s) => s.lastChecked).filter(Boolean).sort().pop();
  const allSelected = accessible.length > 0 && accessible.every((o) => selectedOrgs.includes(o));
  const histories = syncHistoriesData?.syncHistories || [];
  const lastSync = histories[0];
  const cron = cronConfigData?.cronConfig;

  const Step: React.FC<{ n: number; done?: boolean; title: string; children?: React.ReactNode }> = ({ n, done, title, children }) => (
    <li className="flex gap-3">
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
        done ? 'bg-success/15 text-success' : 'bg-subtle text-muted ring-1 ring-line'}`}>
        {done ? <CheckCircleIcon size={14} /> : n}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        {children && <div className="mt-0.5 text-xs text-muted">{children}</div>}
      </div>
    </li>
  );

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="mt-1 text-sm text-muted">Choose which organizations MARS tracks, sync them, and schedule automatic syncs.</p>
        </div>
        <a
          href="https://docs.github.com/en/migrations/using-github-enterprise-importer/understanding-github-enterprise-importer/about-github-enterprise-importer"
          target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-sm text-muted hover:text-accent"
        >
          About GitHub Enterprise Importer <LinkExternalIcon size={12} />
        </a>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3 [&>*]:min-w-0">
        {/* Left: connection + checklist */}
        <div className="space-y-6">
          <Card title="Connection">
            <dl className="space-y-4">
              <div>
                <dt className="label">Enterprise</dt>
                <dd className="mt-1 text-sm font-medium">{selectedEnterprise || <span className="text-danger">Not configured</span>}</dd>
              </div>
              <div>
                <dt className="label">GitHub token</dt>
                <dd className={`mt-1 inline-flex items-center gap-1.5 text-sm ${accessToken ? 'text-success' : 'text-danger'}`}>
                  {accessToken ? <><KeyIcon size={14} /> Configured</> : <><XCircleIcon size={14} /> Missing</>}
                </dd>
              </div>
              <div>
                <dt className="label">Last sync</dt>
                <dd className="mt-1 text-sm">
                  {lastSync ? <span title={formatDateTime(lastSync.startTime)}>{formatRelative(lastSync.startTime)} · <span className="capitalize">{lastSync.status.replace('-', ' ')}</span></span>
                    : <span className="text-muted">Never</span>}
                </dd>
              </div>
            </dl>
            {!accessToken && (
              <div className="mt-4">
                <Alert tone="warning" title="No token">Set <code className="font-mono">GITHUB_TOKEN</code> in the server's <code className="font-mono">.env</code> and restart. It needs the <code className="font-mono">repo</code>, <code className="font-mono">admin:org</code>, <code className="font-mono">workflow</code> and <code className="font-mono">read:enterprise</code> scopes.</Alert>
              </div>
            )}
          </Card>

          <Card title="Getting started">
            <ol className="space-y-4">
              <Step n={1} done={!!accessToken && !!selectedEnterprise} title="Connect to your enterprise">Token and enterprise come from the server configuration.</Step>
              <Step n={2} done={accessChecked} title="Check organization access">Finds the organizations whose migrations this token can read.</Step>
              <Step n={3} done={syncableOrgs.length > 0} title="Select organizations">Only selected organizations are synced.</Step>
              <Step n={4} done={histories.some((h: { status: string }) => h.status === 'completed')} title="Run a sync">Imports migration history from GitHub.</Step>
            </ol>
          </Card>
        </div>

        {/* Right: organizations + sync */}
        <div className="space-y-6 lg:col-span-2">
          <Card
            title="Organizations"
            description={accessChecked
              ? `${accessible.length} of ${organizations.length || accessStatuses.length} accessible${lastChecked ? ` · checked ${formatRelative(lastChecked)}` : ''}`
              : 'Check access to see which organizations this token can read.'}
            actions={
              <>
                <button type="button" onClick={checkOrgAccess} disabled={checkingAccess || !accessToken} className="btn-secondary">
                  <ShieldCheckIcon size={16} className={checkingAccess ? 'animate-pulse' : ''} />
                  {checkingAccess ? 'Checking…' : 'Check access'}
                </button>
                <button type="button" onClick={handleSync} disabled={!accessToken || syncing || syncableOrgs.length === 0} className="btn-primary"
                  title={syncableOrgs.length === 0 ? 'Select at least one accessible organization' : undefined}>
                  <SyncIcon size={16} className={syncing ? 'animate-spin' : ''} />
                  {syncing ? 'Syncing…' : `Sync ${syncableOrgs.length || ''} selected`.trim()}
                </button>
              </>
            }
            bodyClassName="p-0"
          >
            {syncError && <div className="border-b border-line p-4"><Alert title="Sync failed">{syncError.message}</Alert></div>}

            {(syncing || syncProgress.length > 0) && (
              <div className="border-b border-line bg-subtle/50 px-5 py-2">
                <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted">{syncing ? 'Sync in progress' : 'Last sync'}</p>
                <div className="divide-y divide-line">
                  {syncProgress.map((p) => <SyncProgress key={p.organizationName} {...p} />)}
                </div>
              </div>
            )}

            {orgsError && (
              <div className="border-b border-line p-4">
                <Alert tone="warning" title="Couldn't load the enterprise's organization list">
                  {orgsError.message}.{organizations.length ? ' Showing organizations from the last access check.' : ''}
                </Alert>
              </div>
            )}
            {orgsLoading && organizations.length === 0 ? (
              <div className="grid gap-3 p-5 sm:grid-cols-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            ) : organizations.length === 0 ? (
              orgsError ? (
                <EmptyState icon={<OrganizationIcon size={24} />} title="Organizations unavailable"
                  description="Fix the token problem above, then use Check access to load this enterprise's organizations." />
              ) : (
                <EmptyState icon={<OrganizationIcon size={24} />} title="No organizations found" description="The token can't see any organizations in this enterprise." />
              )
            ) : (
              <>
                <div className="flex items-center justify-between border-b border-line px-5 py-2.5">
                  <label className="inline-flex items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4 rounded border-line text-accent focus:ring-accent/40"
                      checked={allSelected} disabled={accessible.length === 0}
                      onChange={(e) => toggleAllOrgs(e.target.checked)} />
                    Select all accessible
                  </label>
                  <span className="text-xs text-muted">{syncableOrgs.length} selected</span>
                </div>
                <ul className="grid sm:grid-cols-2">
                  {organizations.map((org: string, i: number) => {
                    const status = accessStatuses.find((s) => s.orgLogin === org);
                    const hasAccess = status?.hasAccess ?? false;
                    const checked = selectedOrgs.includes(org) && (hasAccess || !accessChecked);
                    return (
                      <li key={org} className={`border-line ${i > 0 ? 'border-t' : ''} ${i === 1 ? 'sm:border-t-0' : ''} ${i % 2 === 1 ? 'sm:border-l' : ''}`}>
                        <label className={`flex items-center gap-3 px-5 py-3 ${hasAccess ? 'cursor-pointer hover:bg-subtle' : 'cursor-not-allowed'}`}
                          title={!hasAccess ? (status?.errorMessage || (accessChecked ? 'This token cannot read migrations here.' : 'Check access first.')) : undefined}>
                          <input type="checkbox" className="h-4 w-4 rounded border-line text-accent focus:ring-accent/40"
                            checked={checked} disabled={!hasAccess}
                            onChange={(e) => handleOrgSelection(org, e.target.checked)} />
                          <span className={`min-w-0 flex-1 truncate text-sm ${hasAccess ? 'font-medium' : 'text-muted'}`}>{org}</span>
                          {status ? (
                            hasAccess ? <CheckCircleIcon size={14} className="text-success" aria-label="Accessible" />
                              : <span className="inline-flex items-center gap-1 text-xs text-muted"><XCircleIcon size={14} className="text-danger" />No access</span>
                          ) : (
                            <span className="text-xs text-muted">Unchecked</span>
                          )}
                        </label>
                      </li>
                    );
                  })}
                </ul>
                {accessChecked && accessible.length < organizations.length && (
                  <p className="flex items-start gap-2 border-t border-line px-5 py-3 text-xs text-muted">
                    <InfoIcon size={14} className="mt-px shrink-0" />
                    No access usually means the token's user isn't an owner (or migrator) of that organization, or the organization uses SAML SSO and the token isn't authorized for it.
                  </p>
                )}
              </>
            )}
          </Card>

          <Card
            title="Keeping data current"
            description="Two jobs keep MARS in step with GitHub. GitHub has no webhook for migrations, so both poll."
            actions={
              <button type="button" onClick={handleCronUpdate} disabled={!selectedEnterprise || updatingCron || updatingWatcher} className="btn-primary">
                {updatingCron || updatingWatcher ? 'Saving…' : 'Save'}
              </button>
            }
          >
            <div className="space-y-6">
              <div className="space-y-3">
                <label className="flex items-start gap-3">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-line text-accent focus:ring-accent/40"
                    checked={watchEnabled} onChange={(e) => setWatchEnabled(e.target.checked)} />
                  <span>
                    <span className="text-sm font-medium">Live updates</span>
                    <span className="block text-xs text-muted">
                      While migrations are queued or running, checks them on GitHub and looks for new ones in the tracked organizations.
                      When nothing is running, looks for new migrations every 5 minutes. Each check costs 1 API point per 100 migrations.
                    </span>
                  </span>
                </label>
                <div className={`pl-7 ${watchEnabled ? '' : 'pointer-events-none opacity-50'}`}>
                  <p className="label mb-2">Check every</p>
                  <div className="flex flex-wrap gap-2">
                    {WATCH_INTERVALS.map((w) => (
                      <button key={w.seconds} type="button" onClick={() => setWatchInterval(w.seconds)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          watchInterval === w.seconds ? 'border-accent bg-accent/10 text-accent' : 'border-line text-muted hover:text-fg'}`}>
                        {w.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-3 border-t border-line pt-5">
                <label className="flex items-start gap-3">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-line text-accent focus:ring-accent/40"
                    checked={cronEnabled} onChange={(e) => setCronEnabled(e.target.checked)} />
                  <span>
                    <span className="text-sm font-medium">Full sync on a schedule</span>
                    <span className="block text-xs text-muted">
                      Re-reads the whole migration history of the tracked organizations, to catch anything live updates can't see (deleted migrations, corrections). Daily is enough when live updates are on.
                    </span>
                  </span>
                </label>
                <div className={`pl-7 ${cronEnabled ? '' : 'pointer-events-none opacity-50'}`}>
                  <p className="label mb-2">Frequency</p>
                  <div className="flex flex-wrap gap-2">
                    {CRON_PRESETS.map((p) => (
                      <button key={p.expr} type="button" onClick={() => setCronSchedule(p.expr)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          cronSchedule === p.expr ? 'border-accent bg-accent/10 text-accent' : 'border-line text-muted hover:text-fg'}`}>
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <ClockIcon size={14} className="text-muted" />
                    <input type="text" value={cronSchedule} onChange={(e) => setCronSchedule(e.target.value)}
                      className="input w-44 font-mono" aria-label="Cron expression" placeholder="0 0 * * *" />
                    <span className="text-xs text-muted">cron: minute hour day month weekday (server time)</span>
                  </div>
                  {cron?.enabled && (
                    <p className="mt-2 text-xs text-muted">
                      Next run {cron.nextRun ? <span title={formatDateTime(cron.nextRun)}>{formatRelative(cron.nextRun)}</span> : 'not scheduled'}
                      {cron.lastRun && <> · last run {formatRelative(cron.lastRun)}</>}
                    </p>
                  )}
                </div>
              </div>

              <p className="border-t border-line pt-4 text-xs text-muted">
                Both jobs track the organizations selected above
                {cron?.trackedOrganizations?.length ? <> ({cron.trackedOrganizations.length} saved)</> : null}.
              </p>
            </div>
          </Card>

          <Card
            title="Sync history"
            actions={<button type="button" onClick={() => refetchSyncHistories()} className="btn-ghost h-8"><SyncIcon size={14} /> Refresh</button>}
            bodyClassName="p-0"
          >
            <SyncHistoryTable
              syncHistories={histories}
              loading={syncHistoriesLoading}
              error={syncHistoriesError}
            />
          </Card>

          {!accessToken && (
            <p className="flex items-center gap-2 text-xs text-muted"><AlertIcon size={14} /> Actions are disabled until a token is configured.</p>
          )}
        </div>
      </div>
    </>
  );
};

export default Settings;
