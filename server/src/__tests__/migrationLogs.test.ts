import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MigrationLog, MigrationLogSource, MigrationLogStatus } from '../models/MigrationLog';
import { IRepositoryMigration, MigrationState, RepositoryMigration } from '../models/RepositoryMigration';
import { resolvers } from '../schema/resolvers';
import { getMigrationLog, signedUrlExpired, UNAVAILABLE_RETRY_MS } from '../utils/migrationLogs';
import { makeMigration } from './factories';
import { FAILED_LOG, issueComment, SUCCEEDED_LOG } from './migrationLogFixtures';

/**
 * Where a migration's log comes from:
 *   1. the signed `migrationLogUrl` from the GitHub API (24h), then
 *   2. the "Migration Log" issue in the destination repository,
 * stored in MongoDB the first time it is found.
 */

const MIGRATION_ID = '0f4e1c2a-1111-4b3b-b66f-82bb342404a4';
const SIGNED_URL = 'https://objects-origin.githubusercontent.com/logs/0f4e1c2a-logs.txt?X-Amz-Signature=abc';
const ISSUE_URL = 'https://github.com/acme-org/widgets/issues/7';

const httpError = (status: number) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status } });

interface FakeGithub {
  logUrl?: string | null;
  download?: string | Error;
  repo?: 'missing' | { hasIssuesEnabled?: boolean; issues?: Array<{ number: number; title: string; createdAt?: string }> };
  searchIssues?: Array<{ number: number; title: string; createdAt?: string; repo?: string }>;
  comments?: Record<number, string[]>;
  postError?: Error;
}

/** Answers the GitHub calls the log lookup makes; records them for assertions. */
function fakeGithub(g: FakeGithub) {
  const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body: any) => {
    if (g.postError) throw g.postError;
    const q: string = body.query;
    const ok = (data: unknown, errors?: unknown[]) => ({ data: { data, ...(errors ? { errors } : {}) } });

    if (q.includes('getMigrationLogUrl')) return ok({ node: { migrationLogUrl: g.logUrl ?? null } });

    if (q.includes('getMigrationLogIssues')) {
      if (g.repo === 'missing') {
        return ok({ repository: null }, [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }]);
      }
      const r = g.repo ?? {};
      return ok({
        repository: {
          hasIssuesEnabled: r.hasIssuesEnabled ?? true,
          issues: {
            nodes: (r.issues ?? []).map((i) => ({
              url: `https://github.com/acme-org/widgets/issues/${i.number}`,
              createdAt: '2026-03-02T10:04:09Z',
              ...i,
            })),
          },
        },
      });
    }

    if (q.includes('getMigrationLogIssueSearch')) {
      return ok({
        search: {
          nodes: (g.searchIssues ?? []).map((i) => ({
            url: `https://github.com/acme-org/widgets/issues/${i.number}`,
            createdAt: '2026-03-02T10:04:09Z',
            repository: { nameWithOwner: i.repo ?? 'acme-org/widgets' },
            ...i,
          })),
        },
      });
    }

    if (q.includes('getMigrationLogIssueComments')) {
      const bodies = g.comments?.[body.variables.number] ?? [];
      return ok({
        repository: { issue: { comments: { nodes: bodies.map((b) => ({ body: b })), pageInfo: { hasNextPage: false, endCursor: null } } } },
      });
    }

    throw new Error(`fakeGithub: unexpected query ${q.slice(0, 60)}`);
  });

  const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
    if (g.download instanceof Error) throw g.download;
    return { data: g.download ?? '' };
  });

  const queries = () => post.mock.calls.map(([, body]: any) => /query (\w+)/.exec(body.query)?.[1]);
  return { post, get, queries };
}

const finishedMigration = async (overrides: Record<string, unknown> = {}) =>
  (await makeMigration({
    githubId: 'RM_widgets',
    databaseId: MIGRATION_ID,
    repositoryName: 'widgets',
    organizationName: 'acme-org',
    state: MigrationState.SUCCEEDED,
    createdAt: new Date('2026-03-02T10:00:00Z'),
    duration: 40 * 24 * 60 * 60 * 1000, // sync-time estimate, way off
    ...overrides,
  })) as unknown as IRepositoryMigration;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('migration log: GitHub API link (source 1)', () => {
  it('downloads the log from migrationLogUrl and stores it', async () => {
    const m = await finishedMigration();
    const gh = fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });

    const log = await getMigrationLog(m, 'test-token');

    expect(log).toMatchObject({ status: MigrationLogStatus.AVAILABLE, source: MigrationLogSource.API, text: SUCCEEDED_LOG });
    expect(gh.queries()).toEqual(['getMigrationLogUrl']);
    expect(await MigrationLog.countDocuments({ migration: m._id, status: MigrationLogStatus.AVAILABLE })).toBe(1);
  });

  it('never sends the GitHub token to the signed storage URL', async () => {
    const m = await finishedMigration();
    const gh = fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });

    await getMigrationLog(m, 'secret-token');

    const [url, config] = gh.get.mock.calls[0] as [string, any];
    expect(url).toBe(SIGNED_URL);
    expect(JSON.stringify(config ?? {})).not.toContain('secret-token');
  });

  it('serves a stored log without calling GitHub again', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });
    await getMigrationLog(m, 'test-token');
    vi.restoreAllMocks();

    const gh = fakeGithub({ postError: new Error('GitHub should not be called') });
    const again = await getMigrationLog(m, 'test-token', { refresh: true });

    expect(again.text).toBe(SUCCEEDED_LOG);
    expect(gh.post).not.toHaveBeenCalled();
    expect(gh.get).not.toHaveBeenCalled();
  });

  it('replaces the sync-time duration estimate with the run time from the log', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });

    await getMigrationLog(m, 'test-token');

    // createdAt 10:00:00 -> "Migration complete" 10:04:08
    const updated = await RepositoryMigration.findById(m._id);
    expect(updated!.duration).toBe(4 * 60_000 + 8_000);
  });
});

describe('signedUrlExpired', () => {
  // GitHub signs the URL when the migration ends: X-Amz-Date + X-Amz-Expires seconds.
  const url = 'https://objects-origin.githubusercontent.com/x-logs.txt?X-Amz-Date=20260821T200933Z&X-Amz-Expires=432000&X-Amz-Signature=abc';
  const signedAt = Date.UTC(2026, 7, 21, 20, 9, 33);

  it('reads the expiry from the signature parameters', () => {
    expect(signedUrlExpired(url, signedAt + 1000)).toBe(false);
    expect(signedUrlExpired(url, signedAt + 432_000_000 - 1)).toBe(false);
    expect(signedUrlExpired(url, signedAt + 432_000_000 + 1)).toBe(true);
  });

  it('treats URLs without signature parameters as not expired', () => {
    expect(signedUrlExpired('https://example.com/log.txt')).toBe(false);
    expect(signedUrlExpired('not a url')).toBe(false);
  });

  it('skips the download and goes to the issue when the link is already expired', async () => {
    const m = await finishedMigration();
    const gh = fakeGithub({
      logUrl: url,
      repo: { issues: [{ number: 7, title: 'Migration Log' }] },
      comments: { 7: [issueComment(1, SUCCEEDED_LOG.trimEnd())] },
    });
    vi.useFakeTimers({ toFake: ['Date'], now: signedAt + 6 * 24 * 60 * 60 * 1000 });

    const log = await getMigrationLog(m, 'test-token');

    vi.useRealTimers();
    expect(log.source).toBe(MigrationLogSource.ISSUE);
    expect(gh.get).not.toHaveBeenCalled();
  });
});

describe('migration log: "Migration Log" issue (source 2)', () => {
  it('falls back to the issue when the 24-hour link has expired', async () => {
    const m = await finishedMigration();
    const gh = fakeGithub({
      logUrl: SIGNED_URL,
      download: httpError(401),
      repo: { issues: [{ number: 3, title: 'Fix the build' }, { number: 7, title: 'Migration Log' }] },
      comments: { 7: ['This is an auto-generated issue.', issueComment(1, SUCCEEDED_LOG.trimEnd())] },
    });

    const log = await getMigrationLog(m, 'test-token');

    expect(log).toMatchObject({ status: MigrationLogStatus.AVAILABLE, source: MigrationLogSource.ISSUE, issueUrl: ISSUE_URL });
    expect(log.text).toBe(SUCCEEDED_LOG.trimEnd());
    expect(gh.queries()).toEqual(['getMigrationLogUrl', 'getMigrationLogIssues', 'getMigrationLogIssueComments']);
  });

  it('falls back to the issue when GitHub returns no link at all', async () => {
    const m = await finishedMigration();
    fakeGithub({
      logUrl: null,
      repo: { issues: [{ number: 7, title: 'Migration Log' }] },
      comments: { 7: [issueComment(1, SUCCEEDED_LOG.trimEnd())] },
    });

    const log = await getMigrationLog(m, 'test-token');
    expect(log.source).toBe(MigrationLogSource.ISSUE);
  });

  it('reads the issue in the target organization when it differs from the synced one', async () => {
    const m = await finishedMigration({ targetOrganizationName: 'other-org' });
    const gh = fakeGithub({ logUrl: null, repo: { issues: [] } });

    await getMigrationLog(m, 'test-token');

    const issuesCall = gh.post.mock.calls.find(([, b]: any) => b.query.includes('getMigrationLogIssues')) as any;
    expect(issuesCall[1].variables).toEqual({ owner: 'other-org', name: 'widgets' });
  });

  it('picks the issue whose Migration ID matches, not just the newest one', async () => {
    const m = await finishedMigration();
    const otherRun = SUCCEEDED_LOG.replace(MIGRATION_ID, 'ffffffff-9999-4b3b-b66f-82bb342404a4');
    fakeGithub({
      logUrl: null,
      repo: {
        issues: [
          { number: 9, title: 'Migration Log', createdAt: '2026-03-05T00:00:00Z' },
          { number: 7, title: 'Migration Log', createdAt: '2026-03-02T10:04:09Z' },
        ],
      },
      comments: { 9: [issueComment(1, otherRun)], 7: [issueComment(1, SUCCEEDED_LOG.trimEnd())] },
    });

    const log = await getMigrationLog(m, 'test-token');
    expect(log.issueUrl).toBe(ISSUE_URL);
  });

  it('refuses an issue that belongs to a different migration', async () => {
    const m = await finishedMigration();
    fakeGithub({
      logUrl: null,
      repo: { issues: [{ number: 7, title: 'Migration Log' }] },
      comments: { 7: [issueComment(1, SUCCEEDED_LOG.replace(MIGRATION_ID, 'ffffffff-9999-4b3b-b66f-82bb342404a4'))] },
    });

    const log = await getMigrationLog(m, 'test-token');
    expect(log.status).toBe(MigrationLogStatus.UNAVAILABLE);
    expect(log.reason).toContain('belongs to a different migration');
  });

  it('searches for the issue when newer issues pushed it off the first page', async () => {
    const m = await finishedMigration();
    const gh = fakeGithub({
      logUrl: null,
      repo: { issues: [{ number: 150, title: 'Unrelated' }] },
      searchIssues: [
        { number: 1, title: 'Migration Log', repo: 'someone-else/widgets' },
        { number: 7, title: 'Migration Log' },
      ],
      comments: { 7: [issueComment(1, SUCCEEDED_LOG.trimEnd())] },
    });

    const log = await getMigrationLog(m, 'test-token');

    expect(log.issueUrl).toBe(ISSUE_URL);
    expect(gh.queries()).toContain('getMigrationLogIssueSearch');
  });

  it('explains when Issues are turned off in the destination repository', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: SIGNED_URL, download: httpError(403), repo: { hasIssuesEnabled: false } });

    const log = await getMigrationLog(m, 'test-token');
    expect(log.status).toBe(MigrationLogStatus.UNAVAILABLE);
    expect(log.reason).toBe(
      'The 24-hour log link has expired. Issues are turned off in acme-org/widgets, so GitHub didn\'t create a "Migration Log" issue there.',
    );
  });

  it('explains when the destination repository no longer exists', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: null, repo: 'missing' });

    const log = await getMigrationLog(m, 'test-token');
    expect(log.reason).toContain("acme-org/widgets wasn't found");
  });

  it('explains when the issue was deleted', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: null, repo: { issues: [] }, searchIssues: [] });

    const log = await getMigrationLog(m, 'test-token');
    expect(log.reason).toContain('has no "Migration Log" issue');
  });
});

describe('migration log: when nothing is found', () => {
  it('remembers the miss for a while instead of calling GitHub on every view', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: null, repo: { issues: [] }, searchIssues: [] });
    await getMigrationLog(m, 'test-token');
    vi.restoreAllMocks();

    const gh = fakeGithub({ postError: new Error('GitHub should not be called') });
    const again = await getMigrationLog(m, 'test-token');

    expect(again.status).toBe(MigrationLogStatus.UNAVAILABLE);
    expect(gh.post).not.toHaveBeenCalled();
  });

  it('tries GitHub again on refresh, or once the retry window has passed', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: null, repo: { issues: [] }, searchIssues: [] });
    await getMigrationLog(m, 'test-token');
    vi.restoreAllMocks();

    fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });
    expect((await getMigrationLog(m, 'test-token', { refresh: true })).status).toBe(MigrationLogStatus.AVAILABLE);

    const m2 = await finishedMigration({ githubId: 'RM_other' });
    await MigrationLog.create({
      migration: m2._id, githubId: 'RM_other', status: MigrationLogStatus.UNAVAILABLE, reason: 'old',
      fetchedAt: new Date(Date.now() - UNAVAILABLE_RETRY_MS - 1000),
    });
    expect((await getMigrationLog(m2, 'test-token')).status).toBe(MigrationLogStatus.AVAILABLE);
  });

  it("doesn't store a miss caused by GitHub being unreachable", async () => {
    const m = await finishedMigration();
    fakeGithub({ postError: new Error('connect ETIMEDOUT') });

    const log = await getMigrationLog(m, 'test-token');

    expect(log.status).toBe(MigrationLogStatus.UNAVAILABLE);
    expect(log.reason).toContain("Couldn't reach GitHub");
    expect(await MigrationLog.countDocuments()).toBe(0);
  });

  it("doesn't call GitHub for a migration that hasn't finished", async () => {
    const m = await finishedMigration({ state: MigrationState.IN_PROGRESS });
    const gh = fakeGithub({});

    const log = await getMigrationLog(m, 'test-token');

    expect(log.reason).toBe('GitHub writes the log when the migration finishes.');
    expect(gh.post).not.toHaveBeenCalled();
  });
});

describe('Query.migrationLog', () => {
  const query = (args: { migrationId: string; refresh?: boolean }) =>
    (resolvers.Query as any).migrationLog(undefined, args, { token: 'Bearer test-token' });

  it('returns the log with warnings, errors, phases and run time', async () => {
    const m = await finishedMigration({ state: MigrationState.FAILED });
    fakeGithub({ logUrl: SIGNED_URL, download: FAILED_LOG });

    const log = await query({ migrationId: m._id.toString() });

    expect(log).toMatchObject({
      status: 'AVAILABLE',
      source: 'API',
      startedBy: 'octocat',
      durationMs: 90_000,
      lineCount: 5,
      warnings: [],
      phases: [{ name: 'Git source migration', startedAt: '2026-03-03T08:00:01Z' }],
    });
    expect(log.errors).toHaveLength(2);
    expect(typeof log.fetchedAt).toBe('string');
  });

  it('accepts the GitHub migration id too, and returns null for unknown ids', async () => {
    await finishedMigration();
    fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });

    expect((await query({ migrationId: 'RM_widgets' })).status).toBe('AVAILABLE');
    expect(await query({ migrationId: 'RM_nope' })).toBeNull();
  });

  it('deleting a migration deletes its stored log', async () => {
    const m = await finishedMigration();
    fakeGithub({ logUrl: SIGNED_URL, download: SUCCEEDED_LOG });
    await query({ migrationId: m._id.toString() });
    expect(await MigrationLog.countDocuments()).toBe(1);

    await (resolvers.Mutation as any).deleteMigration(undefined, { id: m._id.toString() });
    expect(await MigrationLog.countDocuments()).toBe(0);
  });
});
