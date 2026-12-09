import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CronConfig } from '../models/CronConfig';
import { MigrationLog, MigrationLogStatus } from '../models/MigrationLog';
import { MigrationState, RepositoryMigration } from '../models/RepositoryMigration';
import { pubsub } from '../pubsub';
import { resolvers } from '../schema/resolvers';
import { runScheduledSync } from '../utils/cronManager';
import { MIGRATIONS_CHANGED } from '../utils/migrationStore';
import { getRateLimit, recordRateLimit, resetRateLimits } from '../utils/rateLimit';
import { beginFullSync, endFullSync, resetSyncLocks } from '../utils/syncLock';
import { getTrackedOrganizations } from '../utils/trackedOrgs';
import {
  checkNow,
  checkOnce,
  getWatcherStatus,
  IDLE_INTERVAL_MS,
  MIN_REMAINING,
  startWatcher,
  stopAllWatchers,
  waitForWatcher,
} from '../utils/watcher';
import { mockGithub as mockSync } from './githubMock';
import { makeMigration } from './factories';
import { mockGithub } from './githubMock';

/**
 * The watcher keeps in-flight migrations current between full syncs:
 * `nodes(ids:)` for migrations MARS knows are queued or running, and each
 * tracked organization's newest migrations to find new ones.
 */

const ENT = 'acme';
const HOUR = 3_600_000;

interface Remote { id: string; repositoryName: string; state: string; createdAt: string; warningsCount?: number; failureReason?: string | null; migrationLogUrl?: string | null }

/** Fakes the two watcher queries. `orgs` lists each org's migrations, newest first. */
function fakeGithubForWatcher(orgs: Record<string, Remote[]>, opts: { missingOrgs?: string[] } = {}) {
  const byId = new Map(Object.values(orgs).flat().map((m) => [m.id, m]));
  const full = (m: Remote) => ({
    databaseId: `db-${m.id}`, sourceUrl: 'https://ghes.example.com/src/repo', warningsCount: 0, failureReason: null,
    migrationLogUrl: null, migrationSource: { id: 'MS_1', name: 'GHES', type: 'GITHUB_ARCHIVE', url: 'https://ghes.example.com' }, ...m,
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body: any) => {
    const q: string = body.query;
    if (q.includes('watchMigrationStatus')) {
      const ids: string[] = body.variables.ids;
      return { data: { data: { nodes: ids.map((id) => (byId.has(id) ? full(byId.get(id)!) : null)) }, errors: ids.filter((id) => !byId.has(id)).map((id, i) => ({ type: 'NOT_FOUND', path: ['nodes', i], message: `no ${id}` })) } };
    }
    if (q.includes('watchNewMigrations')) {
      const data: Record<string, unknown> = {};
      const errors: unknown[] = [];
      for (const m of q.matchAll(/(o\d+): organization\(login: "([^"]+)"\)/g)) {
        if (opts.missingOrgs?.includes(m[2])) { data[m[1]] = null; errors.push({ type: 'NOT_FOUND', path: [m[1]], message: 'no org' }); continue; }
        data[m[1]] = { repositoryMigrations: { nodes: (orgs[m[2]] ?? []).map(full) } };
      }
      return { data: { data, ...(errors.length ? { errors } : {}) } };
    }
    throw new Error(`unexpected query ${q.slice(0, 60)}`);
  });
  const queries = () => post.mock.calls.map(([, b]: any) => /query (\w+)/.exec(b.query)?.[1]);
  return { post, queries };
}

const track = (orgs: string[]) => CronConfig.create({ enterpriseName: ENT, schedule: '0 0 * * *', trackedOrganizations: orgs });

beforeEach(() => {
  resetRateLimits();
  resetSyncLocks();
});

afterEach(() => {
  stopAllWatchers();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('watcher: in-flight migrations', () => {
  it('updates a queued migration that finished on GitHub, and only asks about in-flight ones', async () => {
    await track(['org-a']);
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, organizationName: 'org-a', state: MigrationState.QUEUED, createdAt: new Date(Date.now() - HOUR) });
    await makeMigration({ githubId: 'RM_done', enterpriseName: ENT, organizationName: 'org-a', state: MigrationState.SUCCEEDED });
    const gh = fakeGithubForWatcher({ 'org-a': [{ id: 'RM_q', repositoryName: 'q', state: 'SUCCEEDED', createdAt: new Date(Date.now() - HOUR).toISOString(), warningsCount: 3 }] });

    const res = await checkOnce(ENT, 'token', { discover: false });

    expect(res).toMatchObject({ checked: 1, updated: 1, discovered: 0, apiCalls: 1 });
    expect(gh.post.mock.calls[0][1]).toMatchObject({ variables: { ids: ['RM_q'] } });
    expect(await RepositoryMigration.findOne({ githubId: 'RM_q' })).toMatchObject({ state: 'SUCCEEDED', warningsCount: 3 });
  });

  it('checks up to 100 migrations per call (GitHub\'s nodes() limit)', async () => {
    const created = new Date(Date.now() - HOUR);
    await RepositoryMigration.insertMany(Array.from({ length: 230 }, (_, i) => ({
      githubId: `RM_${i}`, repositoryName: `r${i}`, enterpriseName: ENT, organizationName: 'org-a', state: MigrationState.IN_PROGRESS, createdAt: created,
    })));
    const gh = fakeGithubForWatcher({ 'org-a': [] });

    const res = await checkOnce(ENT, 'token', { discover: false });

    expect(res.apiCalls).toBe(3);
    expect(gh.post.mock.calls.map(([, b]: any) => b.variables.ids.length)).toEqual([100, 100, 30]);
  });

  it('leaves a migration deleted on GitHub alone instead of failing the check', async () => {
    await makeMigration({ githubId: 'RM_gone', enterpriseName: ENT, state: MigrationState.QUEUED });
    fakeGithubForWatcher({});

    const res = await checkOnce(ENT, 'token', { discover: false });

    expect(res).toMatchObject({ checked: 1, updated: 0 });
    expect((await RepositoryMigration.findOne({ githubId: 'RM_gone' }))!.state).toBe(MigrationState.QUEUED);
  });

  it('downloads the log when a migration finishes', async () => {
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, state: MigrationState.IN_PROGRESS, createdAt: new Date(Date.now() - HOUR) });
    fakeGithubForWatcher({ 'org-a': [{ id: 'RM_q', repositoryName: 'q', state: 'SUCCEEDED', createdAt: new Date(Date.now() - HOUR).toISOString(), migrationLogUrl: 'https://objects-origin.githubusercontent.com/x?X-Amz-Signature=1' }] });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: '[2026-03-02T10:00:02Z] INFO -- Migration complete' });

    await checkOnce(ENT, 'token', { discover: false });

    expect(get).toHaveBeenCalledTimes(1);
    expect(await MigrationLog.countDocuments({ status: MigrationLogStatus.AVAILABLE })).toBe(1);
  });
});

describe('watcher: new migrations', () => {
  it('stores migrations newer than the newest known one, and stops there', async () => {
    await track(['org-a']);
    await makeMigration({ githubId: 'RM_old', enterpriseName: ENT, organizationName: 'org-a', state: MigrationState.SUCCEEDED });
    const now = Date.now();
    fakeGithubForWatcher({
      'org-a': [
        { id: 'RM_new2', repositoryName: 'n2', state: 'QUEUED', createdAt: new Date(now).toISOString() },
        { id: 'RM_new1', repositoryName: 'n1', state: 'IN_PROGRESS', createdAt: new Date(now - 1000).toISOString() },
        { id: 'RM_old', repositoryName: 'old', state: 'SUCCEEDED', createdAt: new Date(now - HOUR).toISOString() },
        { id: 'RM_older_unknown', repositoryName: 'x', state: 'SUCCEEDED', createdAt: new Date(now - 2 * HOUR).toISOString() },
      ],
    });

    const res = await checkOnce(ENT, 'token');

    expect(res.discovered).toBe(2);
    expect((await RepositoryMigration.find({}, { githubId: 1 }).lean()).map((m) => m.githubId).sort()).toEqual(['RM_new1', 'RM_new2', 'RM_old']);
    expect(await RepositoryMigration.findOne({ githubId: 'RM_new2' })).toMatchObject({ enterpriseName: ENT, organizationName: 'org-a', state: 'QUEUED' });
  });

  it('asks about 10 organizations per call and skips one that no longer exists', async () => {
    const orgs = Array.from({ length: 12 }, (_, i) => `org-${i}`);
    await track(orgs);
    const gh = fakeGithubForWatcher(
      { 'org-0': [{ id: 'RM_a', repositoryName: 'a', state: 'QUEUED', createdAt: new Date().toISOString() }] },
      { missingOrgs: ['org-5'] },
    );

    const res = await checkOnce(ENT, 'token');

    expect(gh.queries()).toEqual(['watchNewMigrations', 'watchNewMigrations']);
    expect(res).toMatchObject({ discovered: 1, apiCalls: 2 });
  });

  it('only watches the tracked organizations', async () => {
    await track(['org-a']);
    const gh = fakeGithubForWatcher({ 'org-a': [], 'org-b': [] });

    await checkOnce(ENT, 'token');

    const q: string = (gh.post.mock.calls[0][1] as any).query;
    expect(q).toContain('"org-a"');
    expect(q).not.toContain('"org-b"');
  });

  it('tells connected UIs what changed, and stays quiet when nothing did', async () => {
    await track(['org-a']);
    await makeMigration({ githubId: 'RM_q', repositoryName: 'q', enterpriseName: ENT, organizationName: 'org-a', state: MigrationState.QUEUED, createdAt: new Date(Date.now() - HOUR) });
    const published = vi.spyOn(pubsub, 'publish');
    fakeGithubForWatcher({ 'org-a': [{ id: 'RM_q', repositoryName: 'q', state: 'FAILED', createdAt: new Date(Date.now() - HOUR).toISOString(), failureReason: 'boom' }] });

    await checkOnce(ENT, 'token');
    await checkOnce(ENT, 'token');

    const changes = published.mock.calls.filter(([ch]) => ch === MIGRATIONS_CHANGED);
    expect(changes).toHaveLength(1);
    expect((changes[0][1] as any).migrationsChanged).toMatchObject({
      enterpriseName: ENT, created: 0, updated: 1, changed: [{ repositoryName: 'q', from: 'QUEUED', to: 'FAILED' }],
    });
  });
});

describe('watcher: schedule', () => {
  it('checks every interval while migrations are in flight, and slows down when idle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await track(['org-a']);
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, organizationName: 'org-a', state: MigrationState.QUEUED, createdAt: new Date(Date.now() - HOUR) });
    let remoteState = 'IN_PROGRESS';
    vi.spyOn(axios, 'post').mockImplementation(async (_u, body: any) => {
      if (body.query.includes('watchMigrationStatus')) {
        return { data: { data: { nodes: [{ id: 'RM_q', repositoryName: 'q', state: remoteState, createdAt: new Date(Date.now() - HOUR).toISOString(), warningsCount: 0 }] } } };
      }
      return { data: { data: { o0: { repositoryMigrations: { nodes: [] } } } } };
    });

    await startWatcher(ENT, 'token', 60);
    await vi.advanceTimersByTimeAsync(2_100); // first check
    await waitForWatcher(ENT);
    expect(getWatcherStatus(ENT)).toMatchObject({ inFlight: 1, lastCheck: { checked: 1 } });
    const next1 = Date.parse(getWatcherStatus(ENT).nextCheckAt!) - Date.now();
    expect(next1).toBeLessThanOrEqual(60_000);

    remoteState = 'SUCCEEDED';
    await vi.advanceTimersByTimeAsync(60_000);
    await waitForWatcher(ENT);
    expect(getWatcherStatus(ENT).inFlight).toBe(0);
    const next2 = Date.parse(getWatcherStatus(ENT).nextCheckAt!) - Date.now();
    expect(next2).toBeGreaterThan(60_000);
    expect(next2).toBeLessThanOrEqual(IDLE_INTERVAL_MS);
  });

  it('skips a check while a full sync runs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, state: MigrationState.QUEUED });
    const post = vi.spyOn(axios, 'post');
    beginFullSync(ENT);

    await startWatcher(ENT, 'token', 60);
    await vi.advanceTimersByTimeAsync(2_100);
    await waitForWatcher(ENT);

    expect(post).not.toHaveBeenCalled();
    expect(getWatcherStatus(ENT).skippedReason).toBe('A full sync is running');
    endFullSync(ENT);
  });

  it('pauses when the GitHub API quota is low, until the quota resets', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, state: MigrationState.QUEUED });
    const resetAt = Math.floor(Date.now() / 1000) + 30 * 60;
    recordRateLimit({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(MIN_REMAINING - 1), 'x-ratelimit-reset': String(resetAt), 'x-ratelimit-resource': 'graphql' });
    const post = vi.spyOn(axios, 'post');

    await startWatcher(ENT, 'token', 60);
    await vi.advanceTimersByTimeAsync(2_100);
    await waitForWatcher(ENT);

    expect(post).not.toHaveBeenCalled();
    expect(getWatcherStatus(ENT).skippedReason).toMatch(/quota low/);
    expect(Date.parse(getWatcherStatus(ENT).nextCheckAt!)).toBeGreaterThanOrEqual(resetAt * 1000);
  });

  it('switches to the fast interval right after a full sync finds a running migration', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await track(['org-a']);
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { data: { o0: { repositoryMigrations: { nodes: [] } } } } });
    await startWatcher(ENT, 'token', 60);
    await vi.advanceTimersByTimeAsync(2_100);
    await waitForWatcher(ENT);
    const idleDue = Date.parse(getWatcherStatus(ENT).nextCheckAt!) - Date.now();
    expect(idleDue).toBeGreaterThan(60_000);

    vi.restoreAllMocks();
    mockSync({ 'org-a': [{ id: 'RM_run', repositoryName: 'run', state: 'IN_PROGRESS', createdAt: new Date().toISOString() }] });
    await (resolvers.Mutation.syncMigrations as any)(undefined, { enterpriseName: ENT, token: 't', selectedOrganizations: ['org-a'] });

    expect(getWatcherStatus(ENT).inFlight).toBe(1);
    expect(Date.parse(getWatcherStatus(ENT).nextCheckAt!) - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it('Query.watcherStatus counts in-flight migrations live', async () => {
    await startWatcher(ENT, 'token', 60, { immediate: false });
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, state: MigrationState.QUEUED });

    const res = await (resolvers.Query as any).watcherStatus(undefined, { enterpriseName: ENT });

    expect(res).toMatchObject({ enabled: true, inFlight: 1, fullSyncRunning: false });
  });

  it('"Check now" runs a check right away', async () => {
    await track(['org-a']);
    const gh = fakeGithubForWatcher({ 'org-a': [{ id: 'RM_n', repositoryName: 'n', state: 'QUEUED', createdAt: new Date().toISOString() }] });
    await startWatcher(ENT, 'token', 60);

    const status = await checkNow(ENT);

    expect(status.lastCheck).toMatchObject({ discovered: 1 });
    expect(gh.queries()).toContain('watchNewMigrations');
  });

  it('records a failed check without stopping the watcher', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await makeMigration({ githubId: 'RM_q', enterpriseName: ENT, state: MigrationState.QUEUED });
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('socket hang up'));

    await startWatcher(ENT, 'token', 60);
    await vi.advanceTimersByTimeAsync(2_100);
    await waitForWatcher(ENT);

    expect(getWatcherStatus(ENT)).toMatchObject({ enabled: true, lastError: 'socket hang up' });
    expect(getWatcherStatus(ENT).nextCheckAt).toBeDefined();
  });
});

describe('full sync: lock and tracked organizations', () => {
  const sync = (args: { enterpriseName: string; selectedOrganizations?: string[] }, ctx?: unknown) =>
    (resolvers.Mutation.syncMigrations as any)(undefined, { token: 't', ...args }, ctx);

  it('refuses a second full sync while one is running', async () => {
    beginFullSync(ENT);
    const post = vi.spyOn(axios, 'post');

    const res = await sync({ enterpriseName: ENT });

    expect(res).toMatchObject({ success: false, message: 'A sync is already running for this enterprise.' });
    expect(post).not.toHaveBeenCalled();
    endFullSync(ENT);
  });

  it('releases the lock when the sync fails', async () => {
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('down'));
    await sync({ enterpriseName: ENT });
    mockGithub({ 'org-a': [] });

    expect((await sync({ enterpriseName: ENT })).success).toBe(true);
  });

  it('a manual sync with selected organizations becomes the tracked list', async () => {
    mockGithub({ 'org-a': [], 'org-b': [], 'org-c': [] });

    await sync({ enterpriseName: ENT, selectedOrganizations: ['org-b', 'org-c'] });

    expect(await getTrackedOrganizations(ENT)).toEqual(['org-b', 'org-c']);
  });

  it('the scheduled sync uses the tracked list, not the organizations of the last sync', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'env-token');
    mockGithub({ 'org-a': [], 'org-b': [] });
    await sync({ enterpriseName: ENT, selectedOrganizations: ['org-a'] });
    await (resolvers.Mutation as any).setTrackedOrganizations(undefined, { enterpriseName: ENT, organizations: ['org-b'] });
    vi.restoreAllMocks();
    const gh = mockGithub({ 'org-a': [], 'org-b': [] });

    await runScheduledSync(ENT, '0 0 * * *');

    const orgQueries = gh.mock.calls.map(([, b]: any) => b.variables?.org).filter(Boolean);
    expect([...new Set(orgQueries)]).toEqual(['org-b']);
    vi.unstubAllEnvs();
  });

  it('the scheduled sync says why when GITHUB_TOKEN is missing', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    const post = vi.spyOn(axios, 'post');

    const res = await runScheduledSync(ENT, '0 0 * * *');

    expect(res).toMatchObject({ success: false, message: expect.stringContaining('GITHUB_TOKEN is not set') });
    expect(post).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('falls back to the organizations of the last completed sync on existing installs', async () => {
    mockGithub({ 'org-a': [] });
    await sync({ enterpriseName: ENT });
    await CronConfig.deleteMany({});

    expect(await getTrackedOrganizations(ENT)).toEqual(['org-a']);
  });
});

describe('API quota', () => {
  it('records the quota from GitHub response headers', () => {
    recordRateLimit({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4321', 'x-ratelimit-used': '679', 'x-ratelimit-reset': '4102444800', 'x-ratelimit-resource': 'graphql' });

    expect(getRateLimit('graphql')).toMatchObject({ limit: 5000, remaining: 4321, used: 679, resetAt: '2100-01-01T00:00:00.000Z' });
  });

  it('keeps the lowest remaining count when responses arrive out of order', () => {
    const h = (remaining: number) => ({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '4102444800', 'x-ratelimit-resource': 'graphql' });
    recordRateLimit(h(4000));
    recordRateLimit(h(4100));

    expect(getRateLimit('graphql')!.remaining).toBe(4000);
  });

  it('keeps the lower reading when GitHub reports two windows a few seconds apart', () => {
    // Real responses for one token: 4,975 left resetting at :04, then 4,994 left resetting at :52 (12 s earlier).
    const now = new Date('2100-01-01T00:00:00Z');
    const h = (remaining: number, reset: string) => ({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': String(Date.parse(reset) / 1000), 'x-ratelimit-resource': 'graphql' });
    recordRateLimit(h(4975, '2100-01-01T00:39:04Z'), now);
    recordRateLimit(h(4994, '2100-01-01T00:38:52Z'), now);

    expect(getRateLimit('graphql', now)!.remaining).toBe(4975);

    // Once that window has reset, a fresh reading replaces it.
    const later = new Date('2100-01-01T00:39:10Z');
    recordRateLimit(h(4999, '2100-01-01T01:39:09Z'), later);
    expect(getRateLimit('graphql', later)!.remaining).toBe(4999);
  });

  it('reports a window that has already reset as full', () => {
    recordRateLimit({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '10', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) - 5), 'x-ratelimit-resource': 'graphql' });

    expect(getRateLimit('graphql')!.remaining).toBe(5000);
  });

  it('ignores responses without quota headers', () => {
    expect(recordRateLimit({ 'content-type': 'application/json' })).toBeNull();
    expect(getRateLimit('graphql')).toBeUndefined();
  });

  it('reads the headers of real axios responses from api.github.com only', async () => {
    const { installRateLimitTracking } = await import('../utils/rateLimit');
    installRateLimitTracking();
    const adapter = async (config: any) => ({
      data: {}, status: 200, statusText: 'OK', config,
      headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': config.url.includes('api.github.com') ? '4999' : '1', 'x-ratelimit-reset': '4102444800', 'x-ratelimit-resource': 'graphql' },
    });

    await axios.post('https://example.com/graphql', {}, { adapter });
    expect(getRateLimit('graphql')).toBeUndefined();
    await axios.post('https://api.github.com/graphql', {}, { adapter });
    expect(getRateLimit('graphql')!.remaining).toBe(4999);
  });

  it('Query.rateLimit returns what was recorded', async () => {
    recordRateLimit({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4900', 'x-ratelimit-reset': '4102444800', 'x-ratelimit-resource': 'graphql' });

    const res = await (resolvers.Query as any).rateLimit(undefined, {}, { token: '' });

    expect(res).toEqual([expect.objectContaining({ resource: 'graphql', remaining: 4900 })]);
  });
});
