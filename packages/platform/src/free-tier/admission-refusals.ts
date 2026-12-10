import { sql, type ColumnType } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import type { FreeAdmissionRefusalReason } from './telemetry.js';

/**
 * Refused free plan admissions (spec 2691, ENG-520), kept in Postgres so a
 * refusal is visible to admin tools even when PostHog drops the event. One
 * row per owner, reason and UTC hour, counting attempts, so a looping client
 * adds at most one row per hour per reason. Account deletion erases an
 * owner's rows; the write takes the owner's deletion lock and is skipped once
 * deletion is pending, so it can never recreate rows deletion already erased.
 */
export interface FreeTierAdmissionRefusalsTable {
  clerk_user_id: string;
  reason: string;
  hour_start: ColumnType<Date, Date | string, never>;
  attempts: ColumnType<number, number | undefined, number>;
  first_at: ColumnType<Date, Date | string, never>;
  last_at: ColumnType<Date, Date | string, Date | string>;
}

const HOUR_MS = 3_600_000;

/** Returns whether the refusal was recorded (false when account deletion is pending). */
export async function recordFreeAdmissionRefusal(
  db: PlatformDB,
  input: { clerkUserId: string; reason: FreeAdmissionRefusalReason; at: Date },
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  await db.ready;
  const hourStart = new Date(Math.floor(input.at.getTime() / HOUR_MS) * HOUR_MS);
  return withAccountDeletionOwnerLock(db, input.clerkUserId, async (trx, admission) => {
    if (!admission.newWorkAllowed) return false;
    await trx.executor.insertInto('free_tier_admission_refusals').values({
      clerk_user_id: input.clerkUserId,
      reason: input.reason,
      hour_start: hourStart,
      attempts: 1,
      first_at: input.at,
      last_at: input.at,
    }).onConflict((oc) => oc.columns(['clerk_user_id', 'reason', 'hour_start']).doUpdateSet({
      attempts: sql<number>`free_tier_admission_refusals.attempts + 1`,
      last_at: sql<Date>`GREATEST(free_tier_admission_refusals.last_at, excluded.last_at)`,
    })).execute();
    return true;
  }, env);
}
