import { CronJob } from 'cron';
import { CronConfig } from '../models/CronConfig';
import { logger } from './logger';
import { resolvers } from '../schema/resolvers';
import { getTrackedOrganizations } from './trackedOrgs';

/**
 * Schedules the full sync. Between full syncs, the watcher (./watcher.ts)
 * keeps in-flight migrations current, so this can run daily.
 */

const activeCronJobs = new Map<string, CronJob>();

function calculateNextRun(schedule: string): Date {
  const job = new CronJob(schedule, () => {});
  return job.nextDate().toJSDate();
}

export async function initializeCronJobs() {
  try {
    const configs = await CronConfig.find({ enabled: true });
    for (const config of configs) {
      scheduleCronJob(config.enterpriseName, config.schedule);
    }
  } catch (error) {
    logger.error('CronManager', 'Error initializing cron jobs', { error });
  }
}

/** One scheduled full sync. Exported for tests. */
export async function runScheduledSync(enterpriseName: string, schedule: string) {
  try {
    logger.info('CronManager', `Starting scheduled sync for ${enterpriseName}`);

    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error('GITHUB_TOKEN is not set, so the scheduled sync cannot call GitHub.');
    }

    const selectedOrgs = await getTrackedOrganizations(enterpriseName);
    if (selectedOrgs.length === 0) {
      throw new Error('No organizations to sync. Select organizations in Settings and run a sync first.');
    }

    const result = await resolvers.Mutation.syncMigrations(
      undefined,
      { enterpriseName, token, selectedOrganizations: selectedOrgs },
      { scheduled: true },
    );
    if (!result.success) {
      logger.warn('CronManager', `Scheduled sync for ${enterpriseName} did not run: ${result.message}`);
    }

    await CronConfig.findOneAndUpdate(
      { enterpriseName },
      { lastRun: new Date(), nextRun: calculateNextRun(schedule) },
    );
    return result;
  } catch (error) {
    logger.error('CronManager', `Error in cron job for ${enterpriseName}`, { error: error instanceof Error ? error.message : error });
    return { success: false, message: error instanceof Error ? error.message : 'Unknown error', progress: [] };
  }
}

export async function scheduleCronJob(enterpriseName: string, schedule: string) {
  try {
    stopCronJob(enterpriseName);
    const job = new CronJob(schedule, async () => { await runScheduledSync(enterpriseName, schedule); });
    job.start();
    activeCronJobs.set(enterpriseName, job);
  } catch (error) {
    logger.error('CronManager', `Error scheduling cron job for ${enterpriseName}`, { error });
    throw error;
  }
}

export function stopCronJob(enterpriseName: string) {
  const existingJob = activeCronJobs.get(enterpriseName);
  if (existingJob) {
    existingJob.stop();
    activeCronJobs.delete(enterpriseName);
  }
}

export { calculateNextRun };
