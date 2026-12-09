import gql from 'graphql-tag';

export const typeDefs = gql`
  enum MigrationState {
    FAILED
    FAILED_VALIDATION
    IN_PROGRESS
    NOT_STARTED
    PENDING_VALIDATION
    QUEUED
    SUCCEEDED
  }

  enum OrderDirection {
    ASC
    DESC
  }

  enum MigrationOrderField {
    CREATED_AT
    REPOSITORY_NAME
    ORGANIZATION_NAME
    STATE
    WARNINGS_COUNT
    DURATION
  }

  input MigrationOrder {
    field: MigrationOrderField!
    direction: OrderDirection!
  }

  type PageInfo {
    hasNextPage: Boolean!
    hasPreviousPage: Boolean!
    totalPages: Int!
    currentPage: Int!
  }

  type MigrationConnection {
    nodes: [RepositoryMigration!]!
    pageInfo: PageInfo!
    totalCount: Int!
    """Rows matching every filter, including \`states\` (what the pages page through)."""
    matchedCount: Int!
    completedCount: Int!
    failedCount: Int!
    inProgressCount: Int!
    queuedMigrations: Int!
  }

  type OrganizationConnection {
    nodes: [Organization!]!
    pageInfo: PageInfo!
    totalCount: Int!
  }

  type Organization {
    id: ID!
    login: String!
    name: String
  }

  type Enterprise {
    organizations(first: Int!, after: String): OrganizationConnection!
  }

  type MigrationSource {
    id: ID!
    name: String!
    type: String!
    url: String!
  }

  type RepositoryMigration {
    id: ID!
    githubId: String!
    databaseId: String
    sourceUrl: String
    state: MigrationState!
    warningsCount: Int!
    failureReason: String
    createdAt: String!
    repositoryName: String!
    enterpriseName: String!
    organizationName: String!
    targetOrganizationName: String
    duration: Float
    migrationSource: MigrationSource
    migrationLogUrl: String @deprecated(reason: "Never populated, and GitHub's link expires after 24 hours. Use Query.migrationLog.")
  }

  enum MigrationLogStatus {
    AVAILABLE
    UNAVAILABLE
  }

  """Where MARS got the log text from."""
  enum MigrationLogSource {
    """The signed migrationLogUrl from the GitHub API (kept for 24 hours after the migration)."""
    API
    """The "Migration Log" issue in the destination repository."""
    ISSUE
  }

  type MigrationLogEntry {
    timestamp: String!
    level: String!
    message: String!
  }

  type MigrationLogPhase {
    name: String!
    startedAt: String
    completedAt: String
    durationMs: Float
  }

  type MigrationLog {
    status: MigrationLogStatus!
    source: MigrationLogSource
    """Why the log isn't available (status UNAVAILABLE)."""
    reason: String
    text: String
    """True when the log exceeded the storage limit and was cut."""
    truncated: Boolean
    """The "Migration Log" issue, when the log came from it."""
    issueUrl: String
    fetchedAt: String!
    """GEI's migration UUID, read from the log."""
    migrationId: String
    startedBy: String
    startedAt: String
    completedAt: String
    endedAt: String
    """Run time from the log's first line to "Migration complete" (or its last line)."""
    durationMs: Float
    lineCount: Int!
    warnings: [MigrationLogEntry!]!
    errors: [MigrationLogEntry!]!
    phases: [MigrationLogPhase!]!
  }

  """GitHub API quota for the server's token, read from GitHub's x-ratelimit-* response headers."""
  type RateLimit {
    """graphql or core (REST)."""
    resource: String!
    limit: Int!
    remaining: Int!
    used: Int!
    resetAt: String!
    """When MARS last saw these numbers from GitHub."""
    observedAt: String!
  }

  type WatcherCheck {
    checked: Int!
    discovered: Int!
    updated: Int!
    apiCalls: Int!
    durationMs: Int!
  }

  """The watcher keeps in-flight migrations current between full syncs."""
  type WatcherStatus {
    enterpriseName: String!
    enabled: Boolean!
    running: Boolean!
    intervalSeconds: Int!
    """Migrations still queued or running in MARS."""
    inFlight: Int!
    trackedOrganizations: Int!
    fullSyncRunning: Boolean
    lastCheckAt: String
    lastChangeAt: String
    nextCheckAt: String
    lastError: String
    skippedReason: String
    lastCheck: WatcherCheck
  }

  type MigrationChange {
    id: ID!
    repositoryName: String!
    organizationName: String!
    from: MigrationState
    to: MigrationState!
  }

  type MigrationsChanged {
    enterpriseName: String!
    created: Int!
    updated: Int!
    changed: [MigrationChange!]!
    at: String!
  }

  type OrgAccessStatus {
    orgId: ID!
    orgLogin: String!
    hasAccess: Boolean!
    errorMessage: String
    lastChecked: String!
    enterpriseName: String!
  }

  type SyncProgress {
    organizationName: String!
    totalPages: Int!
    currentPage: Int!
    migrationsCount: Int!
    isCompleted: Boolean!
    error: String
    estimatedTimeRemainingMs: Int
    elapsedTimeMs: Int
    processingRate: Float
  }

  type UserPreference {
    key: String!
    value: String!
  }

  type OrgSyncHistory {
    login: String!
    totalMigrations: Int!
    totalPages: Int!
    latestMigrationDate: String
    errors: [String]
    elapsedTimeMs: Int!
  }

  type SyncHistory {
    syncId: String!
    enterpriseName: String!
    startTime: String!
    endTime: String
    organizations: [OrgSyncHistory!]!
    status: String!
    completedOrganizations: Int!
    totalOrganizations: Int!
  }

  type CronConfig {
    enterpriseName: String!
    schedule: String!
    enabled: Boolean!
    watchEnabled: Boolean!
    watchIntervalSeconds: Int!
    trackedOrganizations: [String!]!
    lastRun: String
    nextRun: String
    createdAt: String!
    updatedAt: String!
  }

  type Query {
    enterprise(slug: String!): Enterprise
    allMigrations(
      state: MigrationState
      """Match any of these states. Combined with \`state\` if both are given."""
      states: [MigrationState!]
      before: String
      after: String
      first: Int
      last: Int
      page: Int
      pageSize: Int
      orderBy: MigrationOrder
      enterpriseName: String
      organizationName: String
      search: String
    ): MigrationConnection!
    migration(id: ID!): RepositoryMigration
    enterpriseStats(enterpriseName: String!): EnterpriseStats!
    orgAccessStatus(enterpriseName: String!): [OrgAccessStatus!]!
    syncHistory(syncId: String): SyncHistory
    syncHistories(enterpriseName: String!, limit: Int, offset: Int): [SyncHistory!]!
    userPreferences(keys: [String!]): [UserPreference!]!
    cronConfig(enterpriseName: String!): CronConfig
    """
    The GEI log for a migration (MARS id or GitHub id). Served from MARS once
    stored; otherwise fetched from the API link, then the "Migration Log" issue.
    """
    migrationLog(migrationId: ID!, refresh: Boolean): MigrationLog
    """GitHub API quota per resource (GraphQL first)."""
    rateLimit: [RateLimit!]!
    watcherStatus(enterpriseName: String!): WatcherStatus!
    """Organizations the scheduled sync and the watcher track."""
    trackedOrganizations(enterpriseName: String!): [String!]!
  }

  type EnterpriseStats {
    totalMigrations: Int!
    completedMigrations: Int!
    failedMigrations: Int!
    inProgressMigrations: Int!
    queuedMigrations: Int!
    averageDuration: Float
  }

  type MigrationResponse {
    success: Boolean!
    message: String
    progress: [SyncProgress!]
  }

  type Mutation {
    syncMigrations(enterpriseName: String!, token: String!, selectedOrganizations: [String!]): MigrationResponse!
    updateMigrationState(githubId: ID!, state: MigrationState!): RepositoryMigration
    checkOrgAccess(enterpriseName: String!, token: String!): [OrgAccessStatus!]!
    saveUserPreference(key: String!, value: String!): UserPreference!
    saveUserPreferences(preferences: [UserPreferenceInput!]!): [UserPreference!]!
    deleteUserPreference(key: String!): Boolean!
    updateCronConfig(enterpriseName: String!, schedule: String!, enabled: Boolean!): CronConfig
    deleteMigration(id: ID!): Boolean!
    setTrackedOrganizations(enterpriseName: String!, organizations: [String!]!): [String!]!
    updateWatcherConfig(enterpriseName: String!, enabled: Boolean!, intervalSeconds: Int): WatcherStatus!
    """Runs a watcher check now: refreshes in-flight migrations and looks for new ones."""
    checkMigrationsNow(enterpriseName: String!): WatcherStatus!
  }

  input UserPreferenceInput {
    key: String!
    value: String!
  }

  type Subscription {
    migrationsChanged(enterpriseName: String!): MigrationsChanged!
    rateLimitUpdated: [RateLimit!]!
    watcherStatusUpdated(enterpriseName: String!): WatcherStatus!
    syncProgressUpdated(enterpriseName: String!): [SyncProgress!]!
    syncHistoryUpdated(enterpriseName: String!, syncId: String): SyncHistory!
  }
`;