import { gql, useApolloClient, useSubscription } from '@apollo/client';
import { useRef } from 'react';

/**
 * Refetches the active migration queries when the server reports that
 * migrations changed (watcher check or sync). One subscription per page.
 */

export const MIGRATIONS_CHANGED = gql`
  subscription OnMigrationsChanged($enterpriseName: String!) {
    migrationsChanged(enterpriseName: $enterpriseName) {
      enterpriseName
      created
      updated
      at
      changed { id repositoryName organizationName from to }
    }
  }
`;

export interface MigrationChange { id: string; repositoryName: string; organizationName: string; from?: string | null; to: string }
export interface MigrationsChangedEvent { created: number; updated: number; at: string; changed: MigrationChange[] }

const REFETCH = ['GetMigrations', 'GetMigration', 'GetMigrationLog', 'GetMigrationMetrics', 'GetWatcherStatus'];

export function useLiveMigrations(onChange?: (e: MigrationsChangedEvent) => void): void {
  const client = useApolloClient();
  const enterpriseName = import.meta.env.VITE_GITHUB_ENTERPRISE_NAME || '';
  const cb = useRef(onChange);
  cb.current = onChange;

  useSubscription<{ migrationsChanged: MigrationsChangedEvent }>(MIGRATIONS_CHANGED, {
    variables: { enterpriseName },
    skip: !enterpriseName,
    onData: ({ data }) => {
      const e = data.data?.migrationsChanged;
      if (!e) return;
      void client.refetchQueries({ include: REFETCH });
      cb.current?.(e);
    },
  });
}
