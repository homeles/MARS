/** GEI migration log fixtures, shaped like real logs (GitHub source) with made-up names. */

export const SUCCEEDED_LOG = `[2026-03-02T10:00:02Z] WARN -- Unbypassed rulesets detected; to avoid Git migration failures, ensure that all organization and enterprise rulesets have a repository migrations bypass set to "exempt."
[2026-03-02T10:00:02Z] WARN -- Enterprise ruleset "default-branch-protection" needs a repository migrations bypass set to "exempt."
[2026-03-02T10:00:20Z] INFO -- Migration started by octocat from https://ghes.example.com/source-org/widgets to acme-org/widgets
[2026-03-02T10:00:20Z] INFO -- Migration ID: 0f4e1c2a-1111-4b3b-b66f-82bb342404a4
[2026-03-02T10:00:20Z] INFO -- -----------------------------
[2026-03-02T10:00:21Z] INFO -- Git source migration started
[2026-03-02T10:02:55Z] INFO -- Git source migration completed
[2026-03-02T10:02:55Z] INFO -- -----------------------------
[2026-03-02T10:02:55Z] INFO -- Extraction started
[2026-03-02T10:03:02Z] INFO -- Extraction complete
[2026-03-02T10:03:02Z] INFO -- Transformation started
[2026-03-02T10:03:55Z] INFO -- Transformation complete
[2026-03-02T10:03:56Z] INFO -- Import started
[2026-03-02T10:04:08Z] INFO -- Import complete
[2026-03-02T10:04:08Z] INFO -- -----------------------------
[2026-03-02T10:04:08Z] INFO -- Migration complete
[2026-03-02T10:04:08Z] INFO -- -----------------------------
`;

export const FAILED_LOG = `[2026-03-03T08:00:00Z] INFO -- Migration started by octocat from https://ghes.example.com/source-org/broken to acme-org/broken
[2026-03-03T08:00:00Z] INFO -- Migration ID: aaaaaaaa-2222-4b3b-b66f-82bb342404a4
[2026-03-03T08:00:01Z] INFO -- Git source migration started
[2026-03-03T08:01:30Z] ERROR -- Git source migration failed. Error message: The archive could not be downloaded.
[2026-03-03T08:01:30Z] ERROR -- Migration failed
`;

/** GEI posts the log as `Log Chunk N` <details> blocks in issue comments. */
export const issueComment = (n: number, text: string) =>
  `<details><summary>Log Chunk ${n}</summary>\n\n\`\`\`\n${text}\n\`\`\`\n</details>`;
