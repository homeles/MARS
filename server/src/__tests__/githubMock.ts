import axios from 'axios';
import { vi } from 'vitest';

/**
 * Minimal stand-in for the GitHub GraphQL API as MARS calls it.
 *
 * MARS sends every GitHub request through `axios.post(GITHUB_GRAPHQL_URL, ...)`.
 * This spies on that call and answers the two queries a sync makes:
 *   - getOrganizations  -> enterprise(slug).organizations
 *   - getOrgMigrations  -> organization(login).repositoryMigrations
 *
 * Responses follow the public GEI schema shape (see factories.ts). Only one
 * page is returned (hasPreviousPage: false), so the sync loop's 1s inter-page
 * delay is never reached.
 */
export interface FakeGithubMigration {
  id: string;
  repositoryName: string;
  state: string;
  createdAt: string;
  warningsCount?: number;
  failureReason?: string | null;
  databaseId?: string;
  sourceUrl?: string;
  migrationLogUrl?: string | null;
}

export function mockGithub(orgs: Record<string, FakeGithubMigration[]>) {
  const spy = vi.spyOn(axios, 'post').mockImplementation(async (_url, body: any) => {
    const query: string = body?.query ?? '';

    if (query.includes('getOrganizations')) {
      return {
        data: {
          data: {
            enterprise: {
              organizations: {
                nodes: Object.keys(orgs).map((login) => ({ id: `O_${login}`, login, name: login })),
              },
            },
          },
        },
      };
    }

    if (query.includes('getOrgMigrations')) {
      const nodes = (orgs[body.variables.org] ?? []).map((m) => ({
        databaseId: '1',
        sourceUrl: 'https://github.com/source-org/repo',
        warningsCount: 0,
        failureReason: null,
        migrationSource: { id: 'MS_1', name: 'GitHub.com source', type: 'GITHUB_ARCHIVE', url: 'https://github.com' },
        ...m,
      }));
      return {
        data: {
          data: {
            organization: {
              repositoryMigrations: {
                nodes,
                pageInfo: { hasPreviousPage: false, startCursor: null },
                totalCount: nodes.length,
              },
            },
          },
        },
      };
    }

    throw new Error(`mockGithub: unexpected query ${query.slice(0, 60)}`);
  });

  return spy;
}
