/**
 * Parsing for GitHub Enterprise Importer (GEI) migration logs.
 *
 * GEI writes one line per event:
 *
 *   [2026-12-09T20:20:43Z] WARN -- Enterprise ruleset "x" needs a repository migrations bypass ...
 *   [2026-12-09T20:21:38Z] INFO -- Migration started by octocat from https://ghes/org/repo to org/repo
 *   [2026-12-09T20:21:38Z] INFO -- Migration ID: c41ccee4-1adc-4b3b-b66f-82bb342404a4
 *   [2026-12-09T20:21:39Z] INFO -- Git source migration started
 *   [2026-12-09T20:24:13Z] INFO -- Git source migration completed
 *   ...
 *   [2026-12-09T20:25:26Z] INFO -- Migration complete
 *
 * The same text is available from two places:
 *   - the signed `migrationLogUrl` on the RepositoryMigration GraphQL object
 *     (GitHub keeps it for 24 hours after the migration finishes), and
 *   - the "Migration Log" issue GEI opens in the destination repository, where
 *     it is split across comments as `<details><summary>Log Chunk N</summary>`
 *     blocks wrapping a fenced code block.
 */

export interface MigrationLogEntry {
  timestamp: string;
  level: string;
  message: string;
}

export interface MigrationLogPhase {
  name: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
}

export interface MigrationLogSummary {
  /** GEI's migration UUID (`RepositoryMigration.databaseId`). */
  migrationId?: string;
  startedBy?: string;
  /** First timestamp in the log. */
  startedAt?: string;
  /** Timestamp of "Migration complete", when present. */
  completedAt?: string;
  /** Last timestamp in the log (the failure point for failed migrations). */
  endedAt?: string;
  /** startedAt -> completedAt, or -> endedAt when the migration never completed. */
  durationMs?: number;
  warnings: MigrationLogEntry[];
  errors: MigrationLogEntry[];
  phases: MigrationLogPhase[];
  lineCount: number;
}

const LINE = /^\[([^\]]+)\]\s+([A-Z]+)\s+--\s?(.*)$/;
const ERROR_LEVELS = new Set(['ERROR', 'FATAL']);

function toMs(ts?: string): number | undefined {
  if (!ts) return undefined;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? undefined : t;
}

export function parseLogLine(line: string): MigrationLogEntry | null {
  const m = LINE.exec(line.trimEnd());
  if (!m) return null;
  return { timestamp: m[1], level: m[2], message: m[3] };
}

export function summarizeMigrationLog(text: string): MigrationLogSummary {
  const lines = text.split(/\r?\n/);
  const entries = lines.map(parseLogLine).filter((e): e is MigrationLogEntry => e !== null);

  const summary: MigrationLogSummary = {
    warnings: [],
    errors: [],
    phases: [],
    lineCount: lines.filter((l) => l.trim() !== '').length,
  };

  const open = new Map<string, MigrationLogPhase>();

  for (const e of entries) {
    if (!summary.startedAt && toMs(e.timestamp) !== undefined) summary.startedAt = e.timestamp;
    if (toMs(e.timestamp) !== undefined) summary.endedAt = e.timestamp;

    if (e.level === 'WARN' || e.level === 'WARNING') summary.warnings.push(e);
    if (ERROR_LEVELS.has(e.level)) summary.errors.push(e);

    const msg = e.message.trim();

    const id = /^Migration ID:\s*(\S+)/.exec(msg);
    if (id) summary.migrationId = id[1];

    const by = /^Migration started by (\S+)/.exec(msg);
    if (by) summary.startedBy = by[1];

    if (/^Migration complete(d)?$/i.test(msg)) {
      summary.completedAt = e.timestamp;
      continue;
    }

    // "<Phase> started" / "<Phase> complete[d]". Anchored at the end so
    // "Migration started by ..." is not mistaken for a phase.
    const start = /^(.+?)\s+started$/i.exec(msg);
    if (start) {
      const phase: MigrationLogPhase = { name: start[1], startedAt: e.timestamp };
      summary.phases.push(phase);
      open.set(start[1].toLowerCase(), phase);
      continue;
    }
    const done = /^(.+?)\s+complete(d)?$/i.exec(msg);
    if (done) {
      const phase = open.get(done[1].toLowerCase());
      if (phase) {
        phase.completedAt = e.timestamp;
        const a = toMs(phase.startedAt);
        const b = toMs(e.timestamp);
        if (a !== undefined && b !== undefined) phase.durationMs = b - a;
        open.delete(done[1].toLowerCase());
      }
    }
  }

  const start = toMs(summary.startedAt);
  const end = toMs(summary.completedAt ?? summary.endedAt);
  if (start !== undefined && end !== undefined && end >= start) summary.durationMs = end - start;

  return summary;
}

/**
 * Rebuilds the log text from the "Migration Log" issue's comments.
 *
 * Only GEI's `Log Chunk N` blocks are read, so people discussing warnings in
 * the same issue don't end up in the log. Chunks are ordered by N.
 */
export function extractLogFromIssueComments(comments: string[]): string | null {
  const chunks: Array<{ n: number; text: string }> = [];
  const re = /<summary>\s*Log Chunk\s+(\d+)\s*<\/summary>\s*```[^\n]*\n([\s\S]*?)```/gi;
  for (const body of comments) {
    if (!body) continue;
    for (const m of body.matchAll(re)) {
      chunks.push({ n: Number(m[1]), text: m[2].replace(/\s+$/, '') });
    }
  }
  if (chunks.length === 0) return null;
  chunks.sort((a, b) => a.n - b.n);
  return chunks.map((c) => c.text).join('\n');
}
