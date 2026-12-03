import type { PlatformDB } from '../db.js';
import { purgeExpiredGuardianRows } from '../database/onboarding-guardian.js';

export const GUARDIAN_PURGE_INTERVAL_MS = 60 * 60_000;

/** Deletes expired Guardian rows hourly. The timer is unref'd; the caller clears it on shutdown. */
export function startGuardianPurgeTimer(
  db: PlatformDB,
  now: () => Date = () => new Date(),
  intervalMs = GUARDIAN_PURGE_INTERVAL_MS,
): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void purgeExpiredGuardianRows(db, now())
      .catch((err: unknown) => {
        console.warn('[guardian] purge failed:', err instanceof Error ? err.name : typeof err);
      })
      .finally(() => { running = false; });
  }, intervalMs);
  timer.unref();
  return timer;
}
