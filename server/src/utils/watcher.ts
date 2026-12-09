import { CronConfig } from '../models/CronConfig';
import { RepositoryMigration } from '../models/RepositoryMigration';
import { pubsub } from '../pubsub';
import { githubGraphql, MIGRATION_FIELDS } from './github';
import { logger } from './logger';
import { GithubMigration, IN_FLIGHT_STATES, publishMigrationsChanged, storeMigration } from './migrationStore';
import { getRateLimit } from './rateLimit';
import { isFullSyncRunning, trackTick } from './syncLock';
import { getTrackedOrganizations } from './trackedOrgs';

/**
 * The watcher keeps migration states current between full syncs.
 *
 * GitHub has no webhook, audit-log event or GraphQL subscription for GEI
 * migrations, and gh-gei's own `wait-for-migration` polls every 60 s. So each
 * check, MARS:
 *   1. refreshes every migration it knows is still in flight, 100 per call
 *      with `nodes(ids:)` (one GraphQL point per call), and
 *   2. finds new migrations by reading each tracked organization's newest
 *      migrations, 10 organizations per call, stopping at the first known one.
 *
 * While migrations are in flight it checks every `watchIntervalSeconds`
 * (default 60). When nothing is in flight it looks for new migrations every
 * IDLE_INTERVAL_MS. It skips a check while a full sync runs, and pauses when
 * the GraphQL quota drops below MIN_REMAINING.
 */

export const STATUS_BATCH = 100; // GitHub's nodes(ids:) maximum
export const ORGS_PER_QUERY = 10;
export const DISCOVERY_PAGE = 20;
export const IDLE_INTERVAL_MS = 5 * 60_000;
export const MIN_REMAINING = 200;
export const WATCHER_STATUS_UPDATED = 'WATCHER_STATUS_UPDATED';

export interface WatcherStatus {
  enterpriseName: string;
  enabled: boolean;
  running: boolean;
  intervalSeconds: number;
  inFlight: number;
  trackedOrganizations: number;
  lastCheckAt?: string;
  lastChangeAt?: string;
  nextCheckAt?: string;
  lastError?: string;
  /** Why the last check was skipped, if it was. */
  skippedReason?: string;
  lastCheck?: { checked: number; discovered: number; updated: number; apiCalls: number; durationMs: number };
}

interface State extends WatcherStatus {
  timer?: NodeJS.Timeout;
  /** The check in progress, so callers (and tests) can wait for it. */
  current?: Promise<void>;
  token: string;
  idleSince?: number;
  lastDiscoveryAt?: number;
}

const watchers = new Map<string, State>();

const publicStatus = (s: State): WatcherStatus => {
  const { timer: _t, token: _k, idleSince: _i, lastDiscoveryAt: _d, current: _c, ...rest } = s;
  return rest;
};

const publish = (s: State) => void pubsub.publish(WATCHER_STATUS_UPDATED, { watcherStatusUpdated: publicStatus(s) });

export function getWatcherStatus(enterpriseName: string): WatcherStatus {
  const s = watchers.get(enterpriseName);
  return s ? publicStatus(s) : { enterpriseName, enabled: false, running: false, intervalSeconds: 60, inFlight: 0, trackedOrganizations: 0 };
}

const chunk = <T>(arr: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export interface CheckResult { checked: number; discovered: number; updated: number; apiCalls: number; changed: Array<{ id: string; repositoryName: string; organizationName: string; from?: string; to: string }> }

/** Refreshes known in-flight migrations by id. */
async function refreshInFlight(enterpriseName: string, token: string, out: CheckResult): Promise<void> {
  const inFlight = await RepositoryMigration.find(
    { enterpriseName, state: { $in: IN_FLIGHT_STATES } },
    { githubId: 1, organizationName: 1 },
  ).lean();
  out.checked = inFlight.length;
  const orgOf = new Map(inFlight.map((m) => [m.githubId, m.organizationName]));

  for (const ids of chunk(inFlight.map((m) => m.githubId), STATUS_BATCH)) {
    const { data } = await githubGraphql<{ nodes: Array<GithubMigration | null> }>(
      token,
      `query watchMigrationStatus($ids: [ID!]!) { nodes(ids: $ids) { ... on RepositoryMigration { ${MIGRATION_FIELDS} } } }`,
      { ids },
    );
    out.apiCalls++;
    for (const node of data.nodes ?? []) {
      if (!node?.id) continue; // deleted on GitHub: left for the full sync
      const { doc, result, previousState } = await storeMigration(node, enterpriseName, orgOf.get(node.id) ?? '');
      if (result === 'updated') {
        out.updated++;
        if (previousState !== doc.state) {
          out.changed.push({ id: doc._id.toString(), repositoryName: doc.repositoryName, organizationName: doc.organizationName, from: previousState, to: doc.state });
        }
      }
    }
  }
}

/** Finds migrations started since the last check: newest first, stops at the first one already stored. */
async function discoverNew(enterpriseName: string, token: string, orgs: string[], out: CheckResult): Promise<void> {
  for (const group of chunk(orgs, ORGS_PER_QUERY)) {
    const aliases = group.map((login, i) =>
      `o${i}: organization(login: ${JSON.stringify(login)}) { repositoryMigrations(first: ${DISCOVERY_PAGE}, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ${MIGRATION_FIELDS} } } }`,
    );
    const { data } = await githubGraphql<Record<string, { repositoryMigrations: { nodes: GithubMigration[] } } | null>>(
      token,
      `query watchNewMigrations { ${aliases.join('\n')} }`,
    );
    out.apiCalls++;

    for (let i = 0; i < group.length; i++) {
      const nodes = data[`o${i}`]?.repositoryMigrations?.nodes ?? [];
      if (nodes.length === 0) continue;
      const known = new Set(
        (await RepositoryMigration.find({ githubId: { $in: nodes.map((n) => n.id) } }, { githubId: 1 }).lean()).map((m) => m.githubId),
      );
      for (const node of nodes) {
        if (known.has(node.id)) break; // newest-first: everything after this is already stored
        const { doc } = await storeMigration(node, enterpriseName, group[i]);
        out.discovered++;
        out.changed.push({ id: doc._id.toString(), repositoryName: doc.repositoryName, organizationName: doc.organizationName, to: doc.state });
      }
    }
  }
}

/** One watcher check. Exported for tests and for the "Check now" button. */
export async function checkOnce(enterpriseName: string, token: string, { discover = true }: { discover?: boolean } = {}): Promise<CheckResult> {
  const out: CheckResult = { checked: 0, discovered: 0, updated: 0, apiCalls: 0, changed: [] };
  await refreshInFlight(enterpriseName, token, out);
  if (discover) {
    const orgs = await getTrackedOrganizations(enterpriseName);
    if (orgs.length) await discoverNew(enterpriseName, token, orgs, out);
  }
  publishMigrationsChanged({ enterpriseName, created: out.discovered, updated: out.updated, changed: out.changed });
  return out;
}

async function tick(s: State): Promise<void> {
  s.timer = undefined;
  const started = Date.now();
  s.skippedReason = undefined;

  const quota = getRateLimit('graphql');
  if (isFullSyncRunning(s.enterpriseName)) {
    s.skippedReason = 'A full sync is running';
  } else if (quota && quota.remaining < MIN_REMAINING) {
    s.skippedReason = `GitHub API quota low (${quota.remaining} left)`;
  }

  if (!s.skippedReason) {
    s.running = true;
    publish(s);
    try {
      const inFlightBefore = await RepositoryMigration.countDocuments({ enterpriseName: s.enterpriseName, state: { $in: IN_FLIGHT_STATES } });
      // Look for new migrations on every check while busy; every IDLE_INTERVAL_MS when idle.
      const discover = inFlightBefore > 0 || !s.lastDiscoveryAt || started - s.lastDiscoveryAt >= IDLE_INTERVAL_MS - 1000;
      const res = await trackTick(s.enterpriseName, checkOnce(s.enterpriseName, s.token, { discover }));
      if (discover) s.lastDiscoveryAt = started;
      s.lastCheck = { checked: res.checked, discovered: res.discovered, updated: res.updated, apiCalls: res.apiCalls, durationMs: Date.now() - started };
      s.lastCheckAt = new Date().toISOString();
      if (res.changed.length) s.lastChangeAt = s.lastCheckAt;
      s.lastError = undefined;
    } catch (err) {
      s.lastError = err instanceof Error ? err.message : 'Unknown error';
      logger.error('Watcher', `Check failed for ${s.enterpriseName}`, { error: s.lastError });
    } finally {
      s.running = false;
    }
  }

  s.inFlight = await RepositoryMigration.countDocuments({ enterpriseName: s.enterpriseName, state: { $in: IN_FLIGHT_STATES } }).catch(() => s.inFlight);
  s.trackedOrganizations = (await getTrackedOrganizations(s.enterpriseName).catch(() => [])).length;
  scheduleNext(s);
  publish(s);
}

function delayFor(s: State): number {
  if (s.skippedReason?.startsWith('GitHub API quota')) {
    const reset = getRateLimit('graphql')?.resetAt;
    const untilReset = reset ? Date.parse(reset) - Date.now() + 5_000 : IDLE_INTERVAL_MS;
    return Math.min(Math.max(untilReset, s.intervalSeconds * 1000), 60 * 60_000);
  }
  return s.inFlight > 0 ? s.intervalSeconds * 1000 : Math.max(s.intervalSeconds * 1000, IDLE_INTERVAL_MS);
}

function run(s: State): Promise<void> {
  s.current = tick(s).finally(() => {
    if (s.current === p) s.current = undefined;
  });
  const p = s.current;
  return p;
}

/** Resolves when the check in progress (if any) has finished. */
export async function waitForWatcher(enterpriseName: string): Promise<void> {
  await watchers.get(enterpriseName)?.current;
}

function scheduleNext(s: State): void {
  if (!s.enabled || watchers.get(s.enterpriseName) !== s) return;
  const delay = delayFor(s);
  s.nextCheckAt = new Date(Date.now() + delay).toISOString();
  s.timer = setTimeout(() => void run(s), delay);
  s.timer.unref?.();
}

export async function startWatcher(enterpriseName: string, token: string, intervalSeconds = 60, { immediate = true } = {}): Promise<WatcherStatus> {
  stopWatcher(enterpriseName);
  if (!token) {
    logger.warn('Watcher', `Not started for ${enterpriseName}: no GITHUB_TOKEN`);
    return getWatcherStatus(enterpriseName);
  }
  const s: State = {
    enterpriseName,
    enabled: true,
    running: false,
    intervalSeconds: Math.min(Math.max(intervalSeconds, 15), 3600),
    inFlight: 0,
    trackedOrganizations: 0,
    token,
  };
  watchers.set(enterpriseName, s);
  logger.info('Watcher', `Watching ${enterpriseName} every ${s.intervalSeconds}s while migrations are in flight`);
  if (immediate) {
    s.timer = setTimeout(() => void run(s), 2_000);
    s.timer.unref?.();
    s.nextCheckAt = new Date(Date.now() + 2_000).toISOString();
  } else {
    scheduleNext(s);
  }
  publish(s);
  return publicStatus(s);
}

export function stopWatcher(enterpriseName: string): void {
  const s = watchers.get(enterpriseName);
  if (!s) return;
  if (s.timer) clearTimeout(s.timer);
  s.enabled = false;
  s.nextCheckAt = undefined;
  watchers.delete(enterpriseName);
  publish(s);
}

/**
 * Called after a full sync: recounts in-flight migrations and, if some are
 * now in flight while the watcher was idle, moves the next check up to the
 * fast interval instead of waiting for the idle one.
 */
export async function nudgeWatcher(enterpriseName: string): Promise<void> {
  const s = watchers.get(enterpriseName);
  if (!s || !s.enabled) return;
  s.inFlight = await RepositoryMigration.countDocuments({ enterpriseName, state: { $in: IN_FLIGHT_STATES } });
  if (!s.current && s.inFlight > 0) {
    const due = s.nextCheckAt ? Date.parse(s.nextCheckAt) - Date.now() : Infinity;
    if (due > s.intervalSeconds * 1000) {
      if (s.timer) clearTimeout(s.timer);
      scheduleNext(s);
    }
  }
  publish(s);
}

/** Runs a check now (the "Check now" button), then resumes the normal schedule. */
export async function checkNow(enterpriseName: string): Promise<WatcherStatus> {
  const s = watchers.get(enterpriseName);
  if (!s) return getWatcherStatus(enterpriseName);
  if (s.current) {
    await s.current;
    return publicStatus(s);
  }
  if (s.timer) clearTimeout(s.timer);
  s.lastDiscoveryAt = undefined; // a manual check always looks for new migrations
  await run(s);
  return publicStatus(s);
}

/** Starts the watcher for every enterprise configured with it on. Called at server start. */
export async function initializeWatchers(): Promise<void> {
  const token = process.env.GITHUB_TOKEN || '';
  const configs = await CronConfig.find({ watchEnabled: { $ne: false } }).lean();
  const enterprises = new Set(configs.map((c) => c.enterpriseName));
  const fromEnv = process.env.GITHUB_ENTERPRISE_NAME;
  if (fromEnv && !configs.some((c) => c.enterpriseName === fromEnv)) {
    const explicitlyOff = await CronConfig.exists({ enterpriseName: fromEnv, watchEnabled: false });
    if (!explicitlyOff) enterprises.add(fromEnv);
  }
  for (const enterpriseName of enterprises) {
    const cfg = configs.find((c) => c.enterpriseName === enterpriseName);
    await startWatcher(enterpriseName, token, cfg?.watchIntervalSeconds ?? 60);
  }
}

/** For tests. */
export function stopAllWatchers(): void {
  for (const name of [...watchers.keys()]) stopWatcher(name);
}
