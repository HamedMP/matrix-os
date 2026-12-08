import { sql, type Kysely, type Selectable } from "kysely";
import type { BrainDatabase, BrainSourceJobsTable } from "../database.js";

export const SOURCE_LEASE_MS = 60_000;
export const SOURCE_WATCHDOG_MS = 90_000;
export const SOURCE_PHASE_MS = 10 * 60_000;
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000];
export const leaseUntil = (at: Date) => new Date(at.getTime() + SOURCE_LEASE_MS);
export type SourceJob = Selectable<BrainSourceJobsTable>;

export async function claimSourceJob(db: Kysely<BrainDatabase>, sourceId: string, revision: number, at: Date): Promise<SourceJob | undefined> {
  return db.updateTable("brain_source_jobs").set({ revision: sql`revision + 1`, lease_until: leaseUntil(at) })
    .where("source_id", "=", sourceId).where("revision", "=", revision)
    .where((eb) => eb.or([eb("lease_until", "is", null), eb("lease_until", "<=", at)]))
    .where((eb) => eb.or([eb("retry_at", "is", null), eb("retry_at", "<=", at)]))
    .returningAll().executeTakeFirst();
}

/** Leave the committed checkpoint in place and hand the lease back until the next attempt. */
export async function retrySourceJob(db: Kysely<BrainDatabase>, job: SourceJob, at: Date): Promise<boolean> {
  const delay = RETRY_DELAYS_MS[job.timeout_attempts];
  if (delay === undefined) return false;
  const saved = await db.updateTable("brain_source_jobs").set({
    revision: sql`revision + 1`, lease_until: null, retry_at: new Date(at.getTime() + delay),
    timeout_attempts: job.timeout_attempts + 1,
  }).where("source_id", "=", job.source_id).where("revision", "=", job.revision).returning("source_id").executeTakeFirst();
  return Boolean(saved);
}

export async function releaseSourceJob(db: Kysely<BrainDatabase>, job: SourceJob): Promise<void> {
  await db.updateTable("brain_source_jobs").set({ revision: sql`revision + 1`, lease_until: null })
    .where("source_id", "=", job.source_id).where("revision", "=", job.revision).execute();
}
