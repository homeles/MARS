import mongoose, { Schema, Document } from 'mongoose';

export interface ICronConfig extends Document {
  enterpriseName: string;
  /** Cron expression for the full sync. */
  schedule: string;
  /** Whether the scheduled full sync runs. */
  enabled: boolean;
  lastRun?: Date;
  nextRun?: Date;
  /** Organizations the full sync and the watcher track. Set by the last manual sync or the Settings selection. */
  trackedOrganizations: string[];
  /** Whether the watcher checks in-flight and new migrations between full syncs. */
  watchEnabled: boolean;
  /** Seconds between watcher checks while migrations are in flight. */
  watchIntervalSeconds: number;
  createdAt: Date;
  updatedAt: Date;
}

const CronConfigSchema: Schema = new Schema({
  enterpriseName: { type: String, required: true, unique: true },
  schedule: { type: String, required: true, default: '0 0 * * *' },
  enabled: { type: Boolean, default: false },
  lastRun: { type: Date },
  nextRun: { type: Date },
  trackedOrganizations: { type: [String], default: [] },
  watchEnabled: { type: Boolean, default: true },
  watchIntervalSeconds: { type: Number, default: 60, min: 15, max: 3600 },
}, {
  timestamps: true
});

export const CronConfig = mongoose.model<ICronConfig>('CronConfig', CronConfigSchema);
