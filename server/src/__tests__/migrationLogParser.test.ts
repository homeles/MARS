import { describe, expect, it } from 'vitest';
import { extractLogFromIssueComments, parseLogLine, summarizeMigrationLog } from '../utils/migrationLogParser';
import { FAILED_LOG, issueComment, SUCCEEDED_LOG } from './migrationLogFixtures';

describe('parseLogLine', () => {
  it('splits timestamp, level and message', () => {
    expect(parseLogLine('[2026-03-02T10:00:02Z] WARN -- Something odd')).toEqual({
      timestamp: '2026-03-02T10:00:02Z',
      level: 'WARN',
      message: 'Something odd',
    });
  });

  it('ignores lines that are not log entries', () => {
    expect(parseLogLine('')).toBeNull();
    expect(parseLogLine('just text')).toBeNull();
  });
});

describe('summarizeMigrationLog', () => {
  it('reads the migration id, who started it, warnings and phases from a successful log', () => {
    const s = summarizeMigrationLog(SUCCEEDED_LOG);

    expect(s.migrationId).toBe('0f4e1c2a-1111-4b3b-b66f-82bb342404a4');
    expect(s.startedBy).toBe('octocat');
    expect(s.warnings).toHaveLength(2);
    expect(s.warnings[1].message).toContain('default-branch-protection');
    expect(s.errors).toHaveLength(0);
    expect(s.lineCount).toBe(17);

    expect(s.phases.map((p) => [p.name, p.durationMs])).toEqual([
      ['Git source migration', 154_000],
      ['Extraction', 7_000],
      ['Transformation', 53_000],
      ['Import', 12_000],
    ]);
  });

  it('measures the real run time from the first line to "Migration complete"', () => {
    const s = summarizeMigrationLog(SUCCEEDED_LOG);
    expect(s.startedAt).toBe('2026-03-02T10:00:02Z');
    expect(s.completedAt).toBe('2026-03-02T10:04:08Z');
    expect(s.durationMs).toBe(4 * 60_000 + 6_000);
  });

  it('does not treat "Migration started by …" as a phase', () => {
    const s = summarizeMigrationLog(SUCCEEDED_LOG);
    expect(s.phases.find((p) => p.name.startsWith('Migration'))).toBeUndefined();
  });

  it('collects errors and leaves an unfinished phase open for a failed migration', () => {
    const s = summarizeMigrationLog(FAILED_LOG);
    expect(s.errors.map((e) => e.message)).toEqual([
      'Git source migration failed. Error message: The archive could not be downloaded.',
      'Migration failed',
    ]);
    expect(s.completedAt).toBeUndefined();
    expect(s.endedAt).toBe('2026-03-03T08:01:30Z');
    expect(s.durationMs).toBe(90_000);
    expect(s.phases).toEqual([{ name: 'Git source migration', startedAt: '2026-03-03T08:00:01Z' }]);
  });

  it('handles empty input', () => {
    const s = summarizeMigrationLog('');
    expect(s).toMatchObject({ lineCount: 0, warnings: [], errors: [], phases: [] });
    expect(s.durationMs).toBeUndefined();
  });
});

describe('extractLogFromIssueComments', () => {
  it('rebuilds the log from a single chunk', () => {
    const text = extractLogFromIssueComments([issueComment(1, SUCCEEDED_LOG.trimEnd())]);
    expect(text).toBe(SUCCEEDED_LOG.trimEnd());
  });

  it('joins chunks in order and skips comments people added to the issue', () => {
    const lines = SUCCEEDED_LOG.trimEnd().split('\n');
    const comments = [
      issueComment(2, lines.slice(9).join('\n')),
      'Looked at the ruleset warnings, they are fine. @octocat',
      issueComment(1, lines.slice(0, 9).join('\n')),
    ];
    expect(extractLogFromIssueComments(comments)).toBe(lines.join('\n'));
  });

  it('finds several chunks in one comment', () => {
    const body = `${issueComment(1, 'line one')}\n${issueComment(2, 'line two')}`;
    expect(extractLogFromIssueComments([body])).toBe('line one\nline two');
  });

  it('returns null when no comment holds a log chunk', () => {
    expect(extractLogFromIssueComments(['This is an auto-generated issue.', ''])).toBeNull();
    expect(extractLogFromIssueComments([])).toBeNull();
  });
});
