import mongoose, { Document, Schema, Types } from 'mongoose';

export enum MigrationLogStatus {
  AVAILABLE = 'AVAILABLE',
  UNAVAILABLE = 'UNAVAILABLE',
}

export enum MigrationLogSource {
  /** Downloaded from the signed `migrationLogUrl` (kept by GitHub for 24h). */
  API = 'API',
  /** Rebuilt from the "Migration Log" issue in the destination repository. */
  ISSUE = 'ISSUE',
}

/**
 * A stored copy of a migration's GEI log.
 *
 * Kept out of RepositoryMigration so list queries never load log text. Once a
 * log is AVAILABLE it never changes (GEI writes it when the migration ends),
 * so it is served from here without calling GitHub again. UNAVAILABLE records
 * remember a failed lookup so page views don't hit GitHub every time.
 */
export interface IMigrationLog extends Document {
  migration: Types.ObjectId;
  githubId: string;
  status: MigrationLogStatus;
  source?: MigrationLogSource;
  text?: string;
  truncated?: boolean;
  issueUrl?: string;
  reason?: string;
  fetchedAt: Date;
}

const migrationLogSchema = new Schema<IMigrationLog>(
  {
    migration: { type: Schema.Types.ObjectId, required: true, unique: true, index: true },
    githubId: { type: String, required: true, index: true },
    status: { type: String, required: true, enum: Object.values(MigrationLogStatus) },
    source: { type: String, enum: Object.values(MigrationLogSource) },
    text: { type: String },
    truncated: { type: Boolean },
    issueUrl: { type: String },
    reason: { type: String },
    fetchedAt: { type: Date, required: true },
  },
  { timestamps: true },
);

export const MigrationLog = mongoose.model<IMigrationLog>('MigrationLog', migrationLogSchema);
