import { sql, type Kysely, type Selectable } from "kysely";
import type { BrainDatabase, BrainSourceJobsTable } from "../database.js";

export const SOURCE_LEASE_MS = 60_000;
export const SOURCE_WATCHDOG_MS = 90_000;
export const SOURCE_PHASE_MS = 10 * 60_000;
export const leaseUntil = (at: Date) => new Date(at.getTime() + SOURCE_LEASE_MS);
export type SourceJob = Selectable<BrainSourceJobsTable>;

export async function claimSourceJob(db: Kysely<BrainDatabase>, sourceId: string, revision: number, at: Date): Promise<SourceJob | undefined> {
  return db.updateTable("brain_source_jobs").set({ revision: sql`revision + 1`, lease_until: leaseUntil(at) })
    .where("source_id", "=", sourceId).where("revision", "=", revision)
    .where((eb) => eb.or([eb("lease_until", "is", null), eb("lease_until", "<=", at)]))
    .returningAll().executeTakeFirst();
}

export async function releaseSourceJob(db: Kysely<BrainDatabase>, job: SourceJob): Promise<void> {
  await db.updateTable("brain_source_jobs").set({ revision: sql`revision + 1`, lease_until: null })
    .where("source_id", "=", job.source_id).where("revision", "=", job.revision).execute();
}
