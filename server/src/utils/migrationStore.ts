import { IRepositoryMigration, MigrationState, RepositoryMigration } from '../models/RepositoryMigration';
import { pubsub } from '../pubsub';
import { captureLogDuringSync } from './migrationLogs';

/**
 * Writes one migration from the GitHub API into MongoDB. Used by both the
 * full sync and the watcher, so they store migrations the same way.
 */

export const MIGRATIONS_CHANGED = 'MIGRATIONS_CHANGED';

export interface GithubMigration {
  id: string;
  databaseId?: string;
  sourceUrl?: string;
  state: string;
  warningsCount?: number;
  failureReason?: string | null;
  createdAt: string;
  repositoryName: string;
  migrationLogUrl?: string | null;
  migrationSource?: { id: string; name: string; type: string; url: string } | null;
}

export type UpsertResult = 'created' | 'updated' | 'unchanged';

export const IN_FLIGHT_STATES: MigrationState[] = [
  MigrationState.QUEUED,
  MigrationState.NOT_STARTED,
  MigrationState.PENDING_VALIDATION,
  MigrationState.IN_PROGRESS,
];

const sameSource = (a?: IRepositoryMigration['migrationSource'] | null, b?: GithubMigration['migrationSource']) =>
  (a?.id ?? null) === (b?.id ?? null) && (a?.name ?? null) === (b?.name ?? null) && (a?.url ?? null) === (b?.url ?? null);

/**
 * Creates or updates the migration.
 *
 * Updates also refresh warningsCount, failureReason and the source when only
 * they change. Before, they were refreshed only together with a state change,
 * so a warning count GitHub corrected after the migration finished never
 * reached MARS.
 *
 * `duration` is set when MARS first sees the migration finished: the time
 * since createdAt, an upper bound. Once the migration log is downloaded, it
 * is replaced with the real run time from the log.
 */
export async function upsertMigration(
  m: GithubMigration,
  enterpriseName: string,
  orgLogin: string,
  now: Date = new Date(),
): Promise<{ doc: IRepositoryMigration; result: UpsertResult; previousState?: string }> {
  const createdAt = new Date(m.createdAt);
  if (Number.isNaN(createdAt.getTime())) {
    throw new Error(`Invalid createdAt date: ${m.createdAt}`);
  }
  const failureReason = m.failureReason || undefined;
  const warningsCount = m.warningsCount ?? 0;

  const existing = await RepositoryMigration.findOne({ githubId: m.id });
  if (!existing) {
    const doc = await RepositoryMigration.create({
      githubId: m.id,
      databaseId: m.databaseId,
      sourceUrl: m.sourceUrl,
      state: m.state,
      warningsCount,
      failureReason,
      createdAt,
      repositoryName: m.repositoryName,
      enterpriseName,
      organizationName: orgLogin,
      migrationSource: m.migrationSource ?? undefined,
      duration: m.state === MigrationState.SUCCEEDED ? now.getTime() - createdAt.getTime() : undefined,
    } as never);
    return { doc: doc as unknown as IRepositoryMigration, result: 'created' };
  }

  const previousState = existing.state;
  const stateChanged = existing.state !== m.state;
  const fieldsChanged =
    (existing.warningsCount ?? 0) !== warningsCount ||
    (existing.failureReason || undefined) !== failureReason ||
    (m.migrationSource !== undefined && !sameSource(existing.migrationSource, m.migrationSource));

  if (!stateChanged && !fieldsChanged) return { doc: existing, result: 'unchanged', previousState };

  existing.state = m.state as MigrationState;
  existing.warningsCount = warningsCount;
  existing.failureReason = failureReason;
  if (m.migrationSource) existing.migrationSource = m.migrationSource;
  if (stateChanged && m.state === MigrationState.SUCCEEDED && existing.duration === undefined) {
    existing.duration = now.getTime() - createdAt.getTime();
  }
  await existing.save();
  return { doc: existing, result: 'updated', previousState };
}

/** Upserts the migration, then downloads its log if it just finished. */
export async function storeMigration(m: GithubMigration, enterpriseName: string, orgLogin: string) {
  const out = await upsertMigration(m, enterpriseName, orgLogin);
  // GitHub's log link lasts 24h after the migration ends: grab it now.
  await captureLogDuringSync(out.doc, m.migrationLogUrl);
  return out;
}

export interface MigrationsChangedPayload {
  enterpriseName: string;
  created: number;
  updated: number;
  /** Repository names whose state changed, newest first, for UI notices. */
  changed: Array<{ id: string; repositoryName: string; organizationName: string; from?: string; to: string }>;
  at: string;
}

/** Tells connected UIs to refetch. Published only when something changed. */
export function publishMigrationsChanged(payload: Omit<MigrationsChangedPayload, 'at'>): void {
  if (payload.created === 0 && payload.updated === 0) return;
  void pubsub.publish(MIGRATIONS_CHANGED, { migrationsChanged: { ...payload, at: new Date().toISOString() } });
}
