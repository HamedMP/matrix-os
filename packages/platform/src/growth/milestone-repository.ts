import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { sql } from 'kysely';
import type { HarnessId, Milestone } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';

/**
 * Owner milestones (spec 2793 R-ACT-3). `firstTime` is decided by a single
 * `INSERT … ON CONFLICT … RETURNING (xmax = 0)`, so exactly one of any number
 * of concurrent reports sees it. The first completed task also records
 * `activated` in the same transaction; that report alone returns `activated`.
 * Later reports only move `last_at` and the count.
 */
export interface MilestoneRecordResult {
  firstTime: boolean;
  activated: boolean;
  count: number;
  /** True when this answer is a saved receipt for a retried report (nothing new happened). */
  replayed?: boolean;
}

async function upsert(
  trx: PlatformDB,
  input: { clerkUserId: string; milestone: Milestone; at: string; harness?: HarnessId; durationSeconds?: number },
): Promise<{ firstTime: boolean; count: number }> {
  const result = await sql<{ first_time: boolean; count: number }>`
    INSERT INTO growth_owner_milestones (clerk_user_id, milestone, first_at, last_at, count, harness, first_duration_seconds)
    VALUES (${input.clerkUserId}, ${input.milestone}, ${input.at}::timestamptz, ${input.at}::timestamptz, 1,
      ${input.harness ?? null}, ${input.durationSeconds ?? null})
    ON CONFLICT (clerk_user_id, milestone) DO UPDATE SET
      last_at = GREATEST(growth_owner_milestones.last_at, EXCLUDED.last_at),
      count = growth_owner_milestones.count + 1
    RETURNING (xmax = 0) AS first_time, count
  `.execute(trx.executor);
  const row = result.rows[0]!;
  return { firstTime: Boolean(row.first_time), count: Number(row.count) };
}

/** The owner's account is being (or was) deleted; nothing is recorded. */
export class MilestoneOwnerDeletedError extends Error {
  constructor() {
    super('milestone owner deleted');
    this.name = 'MilestoneOwnerDeletedError';
  }
}

export async function recordMilestone(
  db: PlatformDB,
  input: { clerkUserId: string; milestone: Milestone; at: Date; harness?: HarnessId; durationSeconds?: number; runRef?: string },
): Promise<MilestoneRecordResult> {
  // Under the owner's account-deletion lock: a report authenticated just before erasure
  // cannot write milestones or receipts back for a deleted owner.
  return withAccountDeletionOwnerLock(db, input.clerkUserId, async (trx, admission) => {
    if (!admission.newWorkAllowed) throw new MilestoneOwnerDeletedError();
    const at = input.at.toISOString();
    // Runtime reports can come from several computers. The receipt already
    // includes the owner, so use the report's UTC day for active-day dedupe.
    const receiptRef = input.milestone === 'active_day' ? `day-${at.slice(0, 10)}` : input.runRef;
    if (receiptRef) {
      const claimed = await trx.executor.insertInto('growth_milestone_receipts').values({
        clerk_user_id: input.clerkUserId, milestone: input.milestone, run_ref: receiptRef,
        first_time: false, activated: false, count: 1,
      }).onConflict((oc) => oc.doNothing()).returning('run_ref').executeTakeFirst();
      if (!claimed) {
        const saved = await trx.executor.selectFrom('growth_milestone_receipts').select(['first_time', 'activated', 'count'])
          .where('clerk_user_id', '=', input.clerkUserId).where('milestone', '=', input.milestone)
          .where('run_ref', '=', receiptRef).executeTakeFirstOrThrow();
        return { firstTime: saved.first_time, activated: saved.activated, count: Number(saved.count), replayed: true };
      }
    }
    const recorded = await upsert(trx, { ...input, at });
    let activated = false;
    if (input.milestone === 'agent_task_completed' && recorded.firstTime) {
      activated = (await upsert(trx, {
        clerkUserId: input.clerkUserId, milestone: 'activated', at,
        ...(input.harness ? { harness: input.harness } : {}),
        ...(input.durationSeconds === undefined ? {} : { durationSeconds: input.durationSeconds }),
      })).firstTime;
    }
    if (receiptRef) {
      await trx.executor.updateTable('growth_milestone_receipts')
        .set({ first_time: recorded.firstTime, activated, count: recorded.count })
        .where('clerk_user_id', '=', input.clerkUserId).where('milestone', '=', input.milestone)
        .where('run_ref', '=', receiptRef).execute();
    }
    return { ...recorded, activated };
  });
}

/** Receipts only need to outlive the gateway's 24 h retry window; keep 30 days. */
export async function pruneMilestoneReceipts(db: PlatformDB, at: Date): Promise<number> {
  const cutoff = new Date(at.getTime() - 30 * 86_400_000).toISOString();
  const rows = await db.executor.deleteFrom('growth_milestone_receipts')
    .where('created_at', '<', cutoff).returning('run_ref').execute();
  return rows.length;
}

export interface OwnerMilestone {
  milestone: Milestone;
  firstAt: string;
  lastAt: string;
  count: number;
  harness: HarnessId | null;
}

export async function listOwnerMilestones(db: PlatformDB, clerkUserId: string): Promise<OwnerMilestone[]> {
  const rows = await db.executor.selectFrom('growth_owner_milestones').selectAll()
    .where('clerk_user_id', '=', clerkUserId).orderBy('first_at').limit(32).execute();
  return rows.map((row) => ({
    milestone: row.milestone as Milestone, firstAt: new Date(row.first_at).toISOString(),
    lastAt: new Date(row.last_at).toISOString(), count: Number(row.count), harness: row.harness as HarnessId | null,
  }));
}

/**
 * R-ACT-6: `week2_return` is set once, when an active day falls on days 8-14
 * after sign-up (the platform user's creation). Returns the day number when it
 * was set for the first time.
 */
export async function recordWeek2ReturnIfDue(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<{ days: number } | null> {
  const user = await db.executor.selectFrom('users').select('created_at')
    .where('clerk_id', '=', input.clerkUserId).executeTakeFirst();
  if (!user) return null;
  const days = Math.floor((input.at.getTime() - new Date(user.created_at as unknown as string).getTime()) / 86_400_000);
  if (days < 8 || days > 14) return null;
  const existing = await db.executor.selectFrom('growth_owner_milestones').select('milestone')
    .where('clerk_user_id', '=', input.clerkUserId).where('milestone', '=', 'week2_return').executeTakeFirst();
  if (existing) return null;
  const result = await recordMilestone(db, { clerkUserId: input.clerkUserId, milestone: 'week2_return', at: input.at });
  return result.firstTime ? { days } : null;
}
