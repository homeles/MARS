/**
 * Keeps the full sync and the watcher from writing at the same time, and a
 * second full sync from starting while one runs (cron + "Sync" button, or a
 * cron run that outlasts its interval).
 */

const fullSyncs = new Set<string>();
const ticks = new Map<string, Promise<unknown>>();

export const isFullSyncRunning = (enterpriseName: string) => fullSyncs.has(enterpriseName);

/** Marks a full sync as running. Returns false if one already is. */
export function beginFullSync(enterpriseName: string): boolean {
  if (fullSyncs.has(enterpriseName)) return false;
  fullSyncs.add(enterpriseName);
  return true;
}

export function endFullSync(enterpriseName: string): void {
  fullSyncs.delete(enterpriseName);
}

/** Records a running watcher check so a full sync can wait for it to finish. */
export function trackTick<T>(enterpriseName: string, p: Promise<T>): Promise<T> {
  ticks.set(enterpriseName, p);
  const clear = () => {
    if (ticks.get(enterpriseName) === p) ticks.delete(enterpriseName);
  };
  p.then(clear, clear);
  return p;
}

export async function waitForTick(enterpriseName: string): Promise<void> {
  const p = ticks.get(enterpriseName);
  if (p) await p.catch(() => undefined);
}

/** For tests. */
export function resetSyncLocks(): void {
  fullSyncs.clear();
  ticks.clear();
}
