import axios from 'axios';

export const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';

export interface GraphqlError { type?: string; message: string; path?: Array<string | number> }

/**
 * POSTs one GraphQL query to GitHub. Errors of type NOT_FOUND come back in
 * `errors` with the rest of the data (a deleted org or migration must not
 * fail the whole batch). Any other error throws.
 */
export async function githubGraphql<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<{ data: T; errors: GraphqlError[] }> {
  const response = await axios.post(
    GITHUB_GRAPHQL_URL,
    { query, variables },
    {
      headers: { Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 30_000,
    },
  );
  const errors: GraphqlError[] = response.data?.errors ?? [];
  const fatal = errors.filter((e) => e.type !== 'NOT_FOUND');
  if (fatal.length > 0 || !response.data?.data) {
    throw new Error(`GitHub GraphQL error: ${(fatal.length ? fatal : errors).map((e) => e.message).join('; ') || 'no data'}`);
  }
  return { data: response.data.data as T, errors };
}

/** Every RepositoryMigration field MARS stores. */
export const MIGRATION_FIELDS = `
  id
  databaseId
  sourceUrl
  state
  warningsCount
  failureReason
  createdAt
  repositoryName
  migrationLogUrl
  migrationSource { id name type url }
`;
