import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { AppStoreJobRunsTable } from './tables.js';

export type AppStoreJob = AppStoreJobRunsTable['job'];

/** A worker that dies mid-run frees its job after this; the job runs again then. */
const LEASE_MS = 60 * 60 * 1000;
/** A failed run is tried again after this, not on every check. */
const RETRY_AFTER_MS = 15 * 60 * 1000;

/**
 * Runs a periodic App Store job when it is due (spec 2796). Workers restart
 * far more often than a day, so the schedule lives in Postgres, not in a
 * process timer: each check claims the job only when its last completed run
 * is a full period old and no other worker holds its lease, then records the
 * run. A period counts from when the run started, so it does not drift.
 * Returns whether this call ran the job.
 */
export async function runAppStoreJobIfDue(db: PlatformDB, job: {
  name: AppStoreJob;
  periodMs: number;
  run: () => Promise<unknown>;
}, now: Date): Promise<boolean> {
  await db.ready;
  const claimed = await sql<{ job: string }>`
    INSERT INTO app_store_job_runs (job, completed_at, lease_until)
    VALUES (${job.name}, NULL, ${new Date(now.getTime() + LEASE_MS)})
    ON CONFLICT (job) DO UPDATE SET lease_until = EXCLUDED.lease_until
    WHERE (app_store_job_runs.completed_at IS NULL OR app_store_job_runs.completed_at <= ${new Date(now.getTime() - job.periodMs)})
      AND (app_store_job_runs.lease_until IS NULL OR app_store_job_runs.lease_until < ${now})
    RETURNING job
  `.execute(db.executor);
  if (claimed.rows.length === 0) return false;
  try {
    await job.run();
  } catch (err: unknown) {
    logEvent('ERROR', `app_store.${job.name}_failed`, { errorName: errorNameOf(err) });
    await db.executor.updateTable('app_store_job_runs').set({ lease_until: new Date(now.getTime() + RETRY_AFTER_MS) })
      .where('job', '=', job.name).execute();
    return true;
  }
  await db.executor.updateTable('app_store_job_runs').set({ completed_at: now, lease_until: null })
    .where('job', '=', job.name).execute();
  return true;
}
