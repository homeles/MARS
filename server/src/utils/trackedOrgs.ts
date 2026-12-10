import { CronConfig } from '../models/CronConfig';
import { SyncHistory } from '../models/SyncHistory';

/**
 * Organizations the scheduled sync and the watcher track: the list saved from
 * Settings (or the last manual sync), falling back to the organizations of the
 * last completed sync for installs that predate the saved list.
 */
export async function getTrackedOrganizations(enterpriseName: string): Promise<string[]> {
  const config = await CronConfig.findOne({ enterpriseName }, { trackedOrganizations: 1 }).lean();
  if (config?.trackedOrganizations?.length) return [...config.trackedOrganizations];

  const lastSync = await SyncHistory.findOne({ enterpriseName, status: 'completed' }).sort({ startTime: -1 }).lean();
  return lastSync?.organizations?.map((o) => o.login).filter(Boolean) ?? [];
}

export async function setTrackedOrganizations(enterpriseName: string, organizations: string[]): Promise<string[]> {
  const unique = [...new Set(organizations.map((o) => o.trim()).filter(Boolean))];
  await CronConfig.updateOne(
    { enterpriseName },
    { $set: { trackedOrganizations: unique }, $setOnInsert: { enterpriseName } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  return unique;
}
