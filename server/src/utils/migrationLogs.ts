import axios, { AxiosError } from 'axios';
import { Types } from 'mongoose';
import { IRepositoryMigration, MigrationState, RepositoryMigration } from '../models/RepositoryMigration';
import { IMigrationLog, MigrationLog, MigrationLogSource, MigrationLogStatus } from '../models/MigrationLog';
import { extractLogFromIssueComments, summarizeMigrationLog } from './migrationLogParser';

/**
 * Fetches and stores GitHub Enterprise Importer migration logs.
 *
 * Order of sources:
 *   1. The signed `migrationLogUrl` from the GraphQL API. GitHub keeps the file
 *      for 24 hours after the migration finishes. The sync grabs it as soon as
 *      it sees a finished migration (`captureLogDuringSync`).
 *   2. The "Migration Log" issue GEI opens in the destination repository. Used
 *      when the link has expired, e.g. for migrations that finished before MARS
 *      synced them. The issue is matched on the `Migration ID:` line, so another
 *      migration's log is never shown.
 *
 * A log is immutable once GEI writes it, so the first successful copy is kept
 * in MongoDB and served from there without calling GitHub again.
 */

const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';
const ISSUE_TITLE = 'Migration Log';

/** Stop storing text beyond this size (MongoDB documents max out at 16 MB). */
export const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** How long a failed lookup is remembered before a page view tries GitHub again. */
export const UNAVAILABLE_RETRY_MS = 15 * 60 * 1000;
/** The sync only downloads logs for migrations created this recently; older links have expired. */
export const SYNC_CAPTURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const TERMINAL_STATES = new Set<string>([
  MigrationState.SUCCEEDED,
  MigrationState.FAILED,
  MigrationState.FAILED_VALIDATION,
]);

export const isFinished = (state: string) => TERMINAL_STATES.has(state);

const authHeader = (token: string) => (token.startsWith('Bearer ') ? token : `Bearer ${token}`);

/**
 * True when a pre-signed S3 URL says it has expired (X-Amz-Date + X-Amz-Expires).
 * GitHub signs the log URL once, when the migration ends, so this saves a
 * request that would only return 401/403. URLs without those params are tried.
 */
export function signedUrlExpired(url: string, now: number = Date.now()): boolean {
  try {
    const params = new URL(url).searchParams;
    const date = params.get('X-Amz-Date');
    const expires = Number(params.get('X-Amz-Expires'));
    const m = date && /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(date);
    if (!m || !Number.isFinite(expires) || expires <= 0) return false;
    const signedAt = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    return signedAt + expires * 1000 < now;
  } catch {
    return false;
  }
}

class GithubError extends Error {
  constructor(message: string, public readonly types: string[] = []) {
    super(message);
  }
}

async function graphql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<{ data: T; errorTypes: string[] }> {
  const response = await axios.post(
    GITHUB_GRAPHQL_URL,
    { query, variables },
    { headers: { Authorization: authHeader(token), 'Content-Type': 'application/json' }, timeout: 20_000 },
  );
  const errors: Array<{ type?: string; message: string }> = response.data?.errors ?? [];
  const errorTypes = errors.map((e) => e.type ?? 'UNKNOWN');
  // NOT_FOUND is an answer ("no such node/repo"), anything else is a failure.
  const fatal = errors.filter((e) => e.type !== 'NOT_FOUND');
  if (fatal.length > 0) {
    throw new GithubError(fatal.map((e) => e.message).join('; '), errorTypes);
  }
  return { data: response.data?.data as T, errorTypes };
}

/** Downloads the signed log file. Never sends the GitHub token to the storage host. */
async function downloadSignedLog(url: string): Promise<{ text: string } | { expired: true }> {
  if (signedUrlExpired(url)) return { expired: true };
  try {
    const response = await axios.get<string>(url, {
      responseType: 'text',
      transformResponse: (d) => d,
      timeout: 20_000,
      maxContentLength: 50 * 1024 * 1024,
    });
    return { text: typeof response.data === 'string' ? response.data : String(response.data ?? '') };
  } catch (err) {
    const status = (err as AxiosError)?.response?.status;
    // S3 answers 400/401/403 for an expired signature, 404 once the object is gone.
    if (status && [400, 401, 403, 404, 410].includes(status)) return { expired: true };
    throw new Error(`Couldn't download the migration log${status ? ` (HTTP ${status})` : ''}`);
  }
}

interface LookupTarget {
  id: Types.ObjectId;
  githubId: string;
  databaseId?: string;
  state: string;
  createdAt: Date;
  owner: string;
  repo: string;
}

function targetOf(m: IRepositoryMigration): LookupTarget {
  return {
    id: m._id,
    githubId: m.githubId,
    databaseId: m.databaseId,
    state: m.state,
    createdAt: m.createdAt,
    owner: m.targetOrganizationName || m.organizationName,
    repo: m.repositoryName,
  };
}

function capText(text: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= MAX_LOG_BYTES) return { text, truncated: false };
  return { text: Buffer.from(text, 'utf8').subarray(0, MAX_LOG_BYTES).toString('utf8'), truncated: true };
}

async function storeAvailable(t: LookupTarget, source: MigrationLogSource, raw: string, issueUrl?: string): Promise<IMigrationLog> {
  const { text, truncated } = capText(raw);
  const doc = await MigrationLog.findOneAndUpdate(
    { migration: t.id },
    {
      $set: { githubId: t.githubId, status: MigrationLogStatus.AVAILABLE, source, text, truncated, issueUrl, fetchedAt: new Date() },
      $unset: { reason: 1 },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );

  // The log says when the migration really finished, which the API doesn't.
  // Replace the sync-time estimate so reports average real run times.
  const { completedAt } = summarizeMigrationLog(text);
  const finished = completedAt ? Date.parse(completedAt) : NaN;
  if (Number.isFinite(finished) && finished >= t.createdAt.getTime()) {
    await RepositoryMigration.updateOne({ _id: t.id }, { $set: { duration: finished - t.createdAt.getTime() } });
  }
  return doc!;
}

async function storeUnavailable(t: LookupTarget, reason: string): Promise<IMigrationLog> {
  const doc = await MigrationLog.findOneAndUpdate(
    { migration: t.id },
    {
      $set: { githubId: t.githubId, status: MigrationLogStatus.UNAVAILABLE, reason, fetchedAt: new Date() },
      $unset: { text: 1, source: 1, truncated: 1, issueUrl: 1 },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  return doc!;
}

/** Source 1: the signed URL on the RepositoryMigration object. */
async function fromApi(t: LookupTarget, token: string): Promise<{ text: string } | { missing: true } | { expired: true }> {
  const { data } = await graphql<{ node: { migrationLogUrl?: string | null } | null }>(
    token,
    `query getMigrationLogUrl($id: ID!) {
      node(id: $id) { ... on RepositoryMigration { migrationLogUrl } }
    }`,
    { id: t.githubId },
  );
  const url = data?.node?.migrationLogUrl;
  if (!url) return { missing: true };
  return downloadSignedLog(url);
}

interface IssueRef { number: number; url: string; createdAt: string }

type IssueResult =
  | { text: string; issueUrl: string }
  | { reason: string };

/** Source 2: the "Migration Log" issue in the destination repository. */
async function fromIssue(t: LookupTarget, token: string): Promise<IssueResult> {
  const nameWithOwner = `${t.owner}/${t.repo}`;
  const { data, errorTypes } = await graphql<{
    repository: { hasIssuesEnabled: boolean; issues: { nodes: Array<IssueRef & { title: string }> } } | null;
  }>(
    token,
    `query getMigrationLogIssues($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        hasIssuesEnabled
        issues(first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
          nodes { number title url createdAt }
        }
      }
    }`,
    { owner: t.owner, name: t.repo },
  );

  if (!data?.repository) {
    return {
      reason: errorTypes.includes('NOT_FOUND')
        ? `${nameWithOwner} wasn't found, so its "Migration Log" issue can't be read. The repository may have been renamed or deleted.`
        : `Couldn't read ${nameWithOwner}.`,
    };
  }
  if (!data.repository.hasIssuesEnabled) {
    return { reason: `Issues are turned off in ${nameWithOwner}, so GitHub didn't create a "Migration Log" issue there.` };
  }

  let candidates: IssueRef[] = data.repository.issues.nodes.filter((i) => i.title.trim() === ISSUE_TITLE);

  // Repos with lots of new issues since the migration push it off the first page.
  if (candidates.length === 0) {
    const search = await graphql<{ search: { nodes: Array<(IssueRef & { title: string; repository: { nameWithOwner: string } }) | Record<string, never>> } }>(
      token,
      `query getMigrationLogIssueSearch($q: String!) {
        search(query: $q, type: ISSUE, first: 10) {
          nodes { ... on Issue { number title url createdAt repository { nameWithOwner } } }
        }
      }`,
      { q: `repo:${nameWithOwner} is:issue in:title "${ISSUE_TITLE}"` },
    );
    candidates = (search.data?.search?.nodes ?? []).filter(
      (n): n is IssueRef & { title: string; repository: { nameWithOwner: string } } =>
        'number' in n && n.title.trim() === ISSUE_TITLE && n.repository.nameWithOwner.toLowerCase() === nameWithOwner.toLowerCase(),
    );
  }

  // Newest first: a re-migrated repo's latest issue belongs to the latest migration.
  candidates.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  for (const issue of candidates.slice(0, 5)) {
    const bodies: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 10; page++) {
      const res: { data: { repository: { issue: { comments: { nodes: Array<{ body: string }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } | null } } =
        await graphql(
          token,
          `query getMigrationLogIssueComments($owner: String!, $name: String!, $number: Int!, $after: String) {
            repository(owner: $owner, name: $name) {
              issue(number: $number) {
                comments(first: 100, after: $after) { nodes { body } pageInfo { hasNextPage endCursor } }
              }
            }
          }`,
          { owner: t.owner, name: t.repo, number: issue.number, after },
        );
      const comments = res.data?.repository?.issue?.comments;
      if (!comments) break;
      bodies.push(...comments.nodes.map((c) => c.body));
      if (!comments.pageInfo.hasNextPage) break;
      after = comments.pageInfo.endCursor;
    }

    const text = extractLogFromIssueComments(bodies);
    if (!text) continue;

    const { migrationId } = summarizeMigrationLog(text);
    const matches = t.databaseId
      ? migrationId?.toLowerCase() === t.databaseId.toLowerCase()
      : Date.parse(issue.createdAt) >= t.createdAt.getTime();
    if (matches) return { text, issueUrl: issue.url };
  }

  return {
    reason: candidates.length > 0
      ? `${nameWithOwner} has a "Migration Log" issue, but it belongs to a different migration.`
      : `${nameWithOwner} has no "Migration Log" issue. It may have been deleted.`,
  };
}

export interface MigrationLogResult {
  status: MigrationLogStatus;
  source?: MigrationLogSource;
  text?: string;
  truncated?: boolean;
  issueUrl?: string;
  reason?: string;
  fetchedAt: Date;
}

const toResult = (d: IMigrationLog): MigrationLogResult => ({
  status: d.status,
  source: d.source ?? undefined,
  text: d.text ?? undefined,
  truncated: d.truncated ?? undefined,
  issueUrl: d.issueUrl ?? undefined,
  reason: d.reason ?? undefined,
  fetchedAt: d.fetchedAt,
});

/**
 * Returns the log for a migration, fetching it from GitHub when it isn't
 * stored yet. Lookup failures caused by GitHub being unreachable are returned
 * but not stored, so the next view tries again.
 */
export async function getMigrationLog(
  migration: IRepositoryMigration,
  token: string,
  { refresh = false }: { refresh?: boolean } = {},
): Promise<MigrationLogResult> {
  const t = targetOf(migration);
  const stored = await MigrationLog.findOne({ migration: t.id });

  if (stored?.status === MigrationLogStatus.AVAILABLE) return toResult(stored);

  if (!isFinished(t.state)) {
    return { status: MigrationLogStatus.UNAVAILABLE, reason: 'GitHub writes the log when the migration finishes.', fetchedAt: new Date() };
  }

  if (stored && !refresh && Date.now() - stored.fetchedAt.getTime() < UNAVAILABLE_RETRY_MS) {
    return toResult(stored);
  }

  if (!token) {
    return { status: MigrationLogStatus.UNAVAILABLE, reason: 'A GitHub token is required to fetch the log.', fetchedAt: new Date() };
  }

  try {
    const api = await fromApi(t, token);
    if ('text' in api && api.text.trim()) {
      return toResult(await storeAvailable(t, MigrationLogSource.API, api.text));
    }

    const issue = await fromIssue(t, token);
    if ('text' in issue) {
      return toResult(await storeAvailable(t, MigrationLogSource.ISSUE, issue.text, issue.issueUrl));
    }

    const linkState = 'expired' in api
      ? 'The 24-hour log link has expired'
      : "GitHub didn't return a log link";
    return toResult(await storeUnavailable(t, `${linkState}. ${issue.reason}`));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[MigrationLog] Lookup failed', { githubId: t.githubId, error: message });
    return { status: MigrationLogStatus.UNAVAILABLE, reason: `Couldn't reach GitHub: ${message}`, fetchedAt: new Date() };
  }
}

/**
 * Called by the sync for every migration it processes. Downloads the log right
 * away for recently finished migrations, while GitHub's link still works.
 * Never throws: a missing log must not fail the sync.
 */
export async function captureLogDuringSync(migration: IRepositoryMigration, migrationLogUrl?: string | null): Promise<boolean> {
  try {
    if (!migrationLogUrl || !isFinished(migration.state)) return false;
    if (Date.now() - migration.createdAt.getTime() > SYNC_CAPTURE_WINDOW_MS) return false;

    const existing = await MigrationLog.findOne({ migration: migration._id }, { status: 1 }).lean();
    if (existing?.status === MigrationLogStatus.AVAILABLE) return false;

    const res = await downloadSignedLog(migrationLogUrl);
    if (!('text' in res) || !res.text.trim()) return false;

    await storeAvailable(targetOf(migration), MigrationLogSource.API, res.text);
    return true;
  } catch (err) {
    console.error('[MigrationLog] Capture during sync failed', {
      githubId: migration.githubId,
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return false;
  }
}
