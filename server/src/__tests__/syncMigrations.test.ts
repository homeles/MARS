import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { MigrationLog } from '../models/MigrationLog';
import { MigrationState, RepositoryMigration } from '../models/RepositoryMigration';
import { SyncHistory } from '../models/SyncHistory';
import { pubsub, SYNC_PROGRESS_UPDATED } from '../pubsub';
import { resolvers } from '../schema/resolvers';
import { syncHistoryResolvers } from '../utils/resolverUtils';
import { mockGithub } from './githubMock';
import { SUCCEEDED_LOG } from './migrationLogFixtures';

/**
 * CHARACTERIZATION TESTS: `syncMigrations`, the GitHub -> MongoDB write path.
 *
 * The other suites seed MongoDB directly. This one drives the real resolver
 * against a mocked GitHub GraphQL API (see githubMock.ts), so it pins what a
 * sync actually writes: how `duration` is computed, which fields are refreshed
 * on re-sync, and what the sync history records. These are the behaviours V2
 * plans to change.
 */

const sync = (args: { enterpriseName: string; selectedOrganizations?: string[] }) =>
  (resolvers.Mutation.syncMigrations as any)(undefined, { token: 'test-token', ...args });

const HOUR = 60 * 60 * 1000;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('syncMigrations: first sync', () => {
  it('stores every migration GitHub returns, tagged with enterprise and org', async () => {
    mockGithub({
      'org-a': [
        { id: 'RM_1', repositoryName: 'one', state: 'SUCCEEDED', createdAt: new Date(Date.now() - HOUR).toISOString() },
        { id: 'RM_2', repositoryName: 'two', state: 'QUEUED', createdAt: new Date().toISOString() },
      ],
      'org-b': [
        { id: 'RM_3', repositoryName: 'three', state: 'FAILED', createdAt: new Date().toISOString(), failureReason: 'boom' },
      ],
    });

    const result = await sync({ enterpriseName: 'acme' });

    expect(result.success).toBe(true);
    expect(await RepositoryMigration.countDocuments()).toBe(3);
    const three = await RepositoryMigration.findOne({ githubId: 'RM_3' });
    expect(three).toMatchObject({
      enterpriseName: 'acme',
      organizationName: 'org-b',
      state: MigrationState.FAILED,
      failureReason: 'boom',
    });
  });

  it('only syncs selectedOrganizations when given', async () => {
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'QUEUED', createdAt: new Date().toISOString() }],
      'org-b': [{ id: 'RM_2', repositoryName: 'two', state: 'QUEUED', createdAt: new Date().toISOString() }],
    });

    await sync({ enterpriseName: 'acme', selectedOrganizations: ['org-b'] });

    const stored = await RepositoryMigration.find().lean();
    expect(stored.map((m) => m.organizationName)).toEqual(['org-b']);
  });

  it('CHARACTERIZATION: sets duration = (sync time - createdAt) for a migration first seen as SUCCEEDED', async () => {
    // The migration was created 6h ago. GitHub doesn't say when it finished,
    // so MARS records the whole 6h, even if the migration ran for 4 minutes.
    const createdAt = new Date(Date.now() - 6 * HOUR);
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'SUCCEEDED', createdAt: createdAt.toISOString() }],
    });

    const before = Date.now();
    await sync({ enterpriseName: 'acme' });
    const after = Date.now();

    const doc = await RepositoryMigration.findOne({ githubId: 'RM_1' });
    expect(doc!.duration).toBeGreaterThanOrEqual(before - createdAt.getTime());
    expect(doc!.duration).toBeLessThanOrEqual(after - createdAt.getTime());
  });

  it('leaves duration unset for migrations that have not succeeded', async () => {
    mockGithub({
      'org-a': [
        { id: 'RM_1', repositoryName: 'q', state: 'QUEUED', createdAt: new Date().toISOString() },
        { id: 'RM_2', repositoryName: 'f', state: 'FAILED', createdAt: new Date().toISOString() },
      ],
    });

    await sync({ enterpriseName: 'acme' });

    for (const doc of await RepositoryMigration.find()) {
      expect(doc.duration).toBeUndefined();
    }
  });
});

describe('syncMigrations: re-sync', () => {
  it('CHARACTERIZATION: duration is measured at the sync that first sees SUCCEEDED, so it grows with the polling interval', async () => {
    const createdAt = new Date(Date.now() - 2 * HOUR);
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'IN_PROGRESS', createdAt: createdAt.toISOString() }],
    });
    await sync({ enterpriseName: 'acme' });
    expect((await RepositoryMigration.findOne({ githubId: 'RM_1' }))!.duration).toBeUndefined();

    // Next sync: GitHub now reports SUCCEEDED. MARS stamps "now - createdAt".
    vi.restoreAllMocks();
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'SUCCEEDED', createdAt: createdAt.toISOString() }],
    });
    await sync({ enterpriseName: 'acme' });

    const duration = (await RepositoryMigration.findOne({ githubId: 'RM_1' }))!.duration!;
    expect(duration).toBeGreaterThanOrEqual(2 * HOUR);
  });

  it('refreshes warningsCount and failureReason even when the state is unchanged', async () => {
    // Was pinned as a bug in #14: corrections GitHub made after a migration
    // finished never reached MARS because only state changes were written.
    const createdAt = new Date().toISOString();
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'FAILED', createdAt, warningsCount: 0, failureReason: 'first' }],
    });
    await sync({ enterpriseName: 'acme' });

    vi.restoreAllMocks();
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'FAILED', createdAt, warningsCount: 7, failureReason: 'second' }],
    });
    await sync({ enterpriseName: 'acme' });

    const doc = await RepositoryMigration.findOne({ githubId: 'RM_1' });
    expect(doc).toMatchObject({ warningsCount: 7, failureReason: 'second' });
    expect(await RepositoryMigration.countDocuments()).toBe(1);
  });
});

describe('syncMigrations: sync history and progress', () => {
  it('records a completed SyncHistory with per-org totals', async () => {
    mockGithub({
      'org-a': [
        { id: 'RM_1', repositoryName: 'one', state: 'QUEUED', createdAt: new Date().toISOString() },
        { id: 'RM_2', repositoryName: 'two', state: 'QUEUED', createdAt: new Date().toISOString() },
      ],
    });

    await sync({ enterpriseName: 'acme' });

    const history = await SyncHistory.findOne({ enterpriseName: 'acme' }).lean();
    expect(history).toMatchObject({ status: 'completed', totalOrganizations: 1, completedOrganizations: 1 });
    expect(history!.organizations[0]).toMatchObject({ login: 'org-a', totalMigrations: 2 });
  });

  it('CHARACTERIZATION: an org that errors is still recorded as a completed sync', async () => {
    mockGithub({ 'org-a': [] });
    // Make the per-org migrations query fail while the org list still succeeds.
    const axios = (await import('axios')).default;
    const realPost = (axios.post as any).getMockImplementation();
    vi.spyOn(axios, 'post').mockImplementation(async (url: any, body: any) => {
      if (body?.query?.includes('getOrgMigrations')) {
        return { data: { errors: [{ message: 'Resource not accessible' }] } };
      }
      return realPost(url, body);
    });

    const result = await sync({ enterpriseName: 'acme' });

    expect(result.success).toBe(true);
    expect(result.progress[0]).toMatchObject({ organizationName: 'org-a', isCompleted: true });
    expect(result.progress[0].error).toMatch(/Resource not accessible/);
    const history = await SyncHistory.findOne({ enterpriseName: 'acme' }).lean();
    expect(history!.status).toBe('completed');
    // The error is reported in progress but not persisted on the history record.
    expect(history!.organizations[0].errors ?? []).toEqual([]);
  });

  it('delivers progress events through the syncProgressUpdated subscription resolver', async () => {
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'QUEUED', createdAt: new Date().toISOString() }],
    });
    // Regression guard for #16: the resolver called pubsub.asyncIterator(),
    // which graphql-subscriptions v3 removed (hidden by @ts-ignore). Going
    // through the real `subscribe` resolver catches that class of break.
    const subscribe = (resolvers.Subscription.syncProgressUpdated as any).subscribe;
    const iterator: AsyncIterator<any> = await subscribe(undefined, { enterpriseName: 'acme' }, {}, {});
    const first = iterator.next();

    await sync({ enterpriseName: 'acme' });

    const { value } = await first;
    expect(value.enterpriseName).toBe('acme');
    expect(value.syncProgressUpdated[0].organizationName).toBe('org-a');
    await iterator.return?.();
  });

  it('filters progress events by enterpriseName', async () => {
    const subscribe = (resolvers.Subscription.syncProgressUpdated as any).subscribe;
    const iterator: AsyncIterator<any> = await subscribe(undefined, { enterpriseName: 'acme' }, {}, {});
    const next = iterator.next();

    await pubsub.publish(SYNC_PROGRESS_UPDATED, { enterpriseName: 'globex', syncProgressUpdated: [] });
    await pubsub.publish(SYNC_PROGRESS_UPDATED, { enterpriseName: 'acme', syncProgressUpdated: [] });

    expect((await next).value.enterpriseName).toBe('acme');
    await iterator.return?.();
  });

  it('delivers sync history events through the syncHistoryUpdated subscription resolver', async () => {
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'QUEUED', createdAt: new Date().toISOString() }],
    });
    const subscribe = (syncHistoryResolvers.Subscription.syncHistoryUpdated as any).subscribe;
    const iterator: AsyncIterator<any> = await subscribe(undefined, { enterpriseName: 'acme' }, {}, {});
    const first = iterator.next();

    await sync({ enterpriseName: 'acme' });

    const { value } = await first;
    expect(value.syncHistoryUpdated).toMatchObject({ enterpriseName: 'acme', status: 'in-progress' });
    await iterator.return?.();
  });
});

describe('syncMigrations: migration logs', () => {
  const LOG_URL = 'https://objects-origin.githubusercontent.com/logs/x-logs.txt?X-Amz-Signature=abc';

  it('downloads the log while GitHub still has it, and uses it for the real duration', async () => {
    const createdAt = new Date(Date.now() - 3 * HOUR);
    // The log's own timestamps are what count: rewrite the fixture around createdAt.
    const start = createdAt.getTime();
    const log = SUCCEEDED_LOG.replace(/\[2026-03-02T10:0(\d):(\d\d)Z\]/g, (_m, min, sec) =>
      `[${new Date(start + Number(min) * 60_000 + Number(sec) * 1000).toISOString().replace('.000', '')}]`);
    mockGithub({
      'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'SUCCEEDED', createdAt: createdAt.toISOString(), migrationLogUrl: LOG_URL }],
    });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: log });

    await sync({ enterpriseName: 'acme' });

    expect(get).toHaveBeenCalledWith(LOG_URL, expect.anything());
    const doc = await RepositoryMigration.findOne({ githubId: 'RM_1' });
    expect(await MigrationLog.findOne({ migration: doc!._id }).lean()).toMatchObject({ status: 'AVAILABLE', source: 'API', text: log });
    // 4m08s from the log, not the 3h since createdAt.
    expect(doc!.duration).toBe(4 * 60_000 + 8_000);
  });

  it('downloads each log once, not on every sync', async () => {
    const createdAt = new Date().toISOString();
    mockGithub({ 'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'FAILED', createdAt, migrationLogUrl: LOG_URL }] });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: SUCCEEDED_LOG });

    await sync({ enterpriseName: 'acme' });
    await sync({ enterpriseName: 'acme' });

    expect(get).toHaveBeenCalledTimes(1);
  });

  it("skips migrations that haven't finished or are too old for the link to work", async () => {
    mockGithub({
      'org-a': [
        { id: 'RM_1', repositoryName: 'one', state: 'IN_PROGRESS', createdAt: new Date().toISOString(), migrationLogUrl: LOG_URL },
        { id: 'RM_2', repositoryName: 'two', state: 'SUCCEEDED', createdAt: new Date(Date.now() - 30 * 24 * HOUR).toISOString(), migrationLogUrl: LOG_URL },
      ],
    });
    const get = vi.spyOn(axios, 'get');

    await sync({ enterpriseName: 'acme' });

    expect(get).not.toHaveBeenCalled();
    expect(await MigrationLog.countDocuments()).toBe(0);
  });

  it('a log download failure does not fail the sync', async () => {
    mockGithub({ 'org-a': [{ id: 'RM_1', repositoryName: 'one', state: 'SUCCEEDED', createdAt: new Date().toISOString(), migrationLogUrl: LOG_URL }] });
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('socket hang up'));

    const result = await sync({ enterpriseName: 'acme' });

    expect(result.success).toBe(true);
    expect(result.progress[0].error).toBeUndefined();
    expect(await RepositoryMigration.countDocuments()).toBe(1);
    expect(await MigrationLog.countDocuments()).toBe(0);
  });
});
