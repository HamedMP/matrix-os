import { createHash } from 'node:crypto';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { sql } from 'kysely';
import type { HarnessId, Milestone, OwnerMilestone } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { enqueueMilestoneAnalytics, type MilestoneAnalyticsEvent } from './milestone-analytics.js';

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
  /** Days after sign-up for the report that records the owner's week-two return. */
  week2ReturnDays?: number;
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

function receiptQuery(trx: PlatformDB, clerkUserId: string, milestone: Milestone, key: string) {
  return trx.executor.selectFrom('growth_milestone_receipts').select(['first_time', 'activated', 'count'])
    .where('clerk_user_id', '=', clerkUserId).where('milestone', '=', milestone).where('run_ref', '=', key);
}

function saveActiveDayReceipt(trx: PlatformDB, clerkUserId: string, key: string, result: MilestoneRecordResult) {
  return trx.executor.insertInto('growth_milestone_receipts').values({
    clerk_user_id: clerkUserId, milestone: 'active_day', run_ref: key,
    first_time: result.firstTime, activated: result.activated, count: result.count,
  }).onConflict((oc) => oc.doNothing()).execute();
}

export async function recordMilestone(
  db: PlatformDB,
  input: {
    clerkUserId: string; milestone: Milestone; at: Date; harness?: HarnessId; durationSeconds?: number;
    runRef?: string; reportedAt?: Date; analyticsQueuedAt?: Date;
  },
): Promise<MilestoneRecordResult> {
  // Under the owner's account-deletion lock: a report authenticated just before erasure
  // cannot write milestones or receipts back for a deleted owner.
  return withAccountDeletionOwnerLock(db, input.clerkUserId, async (trx, admission) => {
    if (!admission.newWorkAllowed) throw new MilestoneOwnerDeletedError();
    const at = input.at.toISOString();
    // The original report day is stable across platform clock corrections.
    // Its receipt preserves the response even if a retry maps to another UTC day.
    const reportKey = input.milestone === 'active_day' && input.runRef
      ? 'report-' + createHash('sha256')
        .update(`${input.runRef}:${(input.reportedAt ?? input.at).toISOString().slice(0, 10)}`).digest('base64url')
      : undefined;
    if (reportKey) {
      const saved = await receiptQuery(trx, input.clerkUserId, input.milestone, reportKey).executeTakeFirst();
      if (saved) return { firstTime: saved.first_time, activated: saved.activated, count: Number(saved.count), replayed: true };
    }
    // Runtime reports can come from several computers. The receipt already
    // includes the owner, so use the report's UTC day for active-day dedupe.
    const receiptRef = input.milestone === 'active_day' ? `day-${at.slice(0, 10)}` : input.runRef;
    if (receiptRef) {
      const claimed = await trx.executor.insertInto('growth_milestone_receipts').values({
        clerk_user_id: input.clerkUserId, milestone: input.milestone, run_ref: receiptRef,
        first_time: false, activated: false, count: 1,
      }).onConflict((oc) => oc.doNothing()).returning('run_ref').executeTakeFirst();
      if (!claimed) {
        const saved = await receiptQuery(trx, input.clerkUserId, input.milestone, receiptRef).executeTakeFirstOrThrow();
        const replay = { firstTime: saved.first_time, activated: saved.activated, count: Number(saved.count), replayed: true };
        if (reportKey) await saveActiveDayReceipt(trx, input.clerkUserId, reportKey, replay);
        return replay;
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
    const week2ReturnDays = input.milestone === 'active_day' ? await recordWeek2ReturnIfDue(trx, input) : undefined;
    const result = { ...recorded, activated, ...(week2ReturnDays === undefined ? {} : { week2ReturnDays }) };
    if (reportKey) await saveActiveDayReceipt(trx, input.clerkUserId, reportKey, result);
    if (input.analyticsQueuedAt) {
      const events: MilestoneAnalyticsEvent[] = [];
      if (input.milestone === 'agent_started') events.push('matrix_agent_started');
      if (input.milestone === 'agent_task_completed') events.push('matrix_agent_task_completed');
      if (activated) events.push('matrix_activated');
      const properties = {
        harness: input.harness ?? 'other', first_time: recorded.firstTime, count: recorded.count,
        ...(input.durationSeconds === undefined ? {} : { duration_seconds: input.durationSeconds }),
      };
      await enqueueMilestoneAnalytics(trx, {
        distinctId: input.clerkUserId, occurredAt: at, queuedAt: input.analyticsQueuedAt,
        events: [
          ...events.map((event) => ({ event, properties })),
          ...(week2ReturnDays === undefined ? [] : [{
            event: 'matrix_week2_return' as const, properties: { days_after_signup: week2ReturnDays },
          }]),
        ],
      });
    }
    return result;
  });
}

/** Receipts only need to outlive the gateway's 24 h retry window; keep 30 days. */
export async function pruneMilestoneReceipts(db: PlatformDB, at: Date): Promise<number> {
  const cutoff = new Date(at.getTime() - 30 * 86_400_000).toISOString();
  const rows = await db.executor.deleteFrom('growth_milestone_receipts')
    .where('created_at', '<', cutoff).returning('run_ref').execute();
  return rows.length;
}

export async function listOwnerMilestones(db: PlatformDB, clerkUserId: string): Promise<OwnerMilestone[]> {
  const rows = await db.executor.selectFrom('growth_owner_milestones').selectAll()
    .where('clerk_user_id', '=', clerkUserId).orderBy('first_at').limit(32).execute();
  return rows.map((row) => ({
    milestone: row.milestone as Milestone, firstAt: new Date(row.first_at).toISOString(),
    lastAt: new Date(row.last_at).toISOString(), count: Number(row.count), harness: row.harness as HarnessId | null,
    firstDurationSeconds: row.first_duration_seconds,
  }));
}

/**
 * R-ACT-6: `week2_return` is set once, when an active day falls on days 8-14
 * after sign-up (the platform user's creation). Insert it with the qualifying
 * active day so a failed insert also rolls back the active-day receipt.
 */
async function recordWeek2ReturnIfDue(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<number | undefined> {
  const user = await trx.executor.selectFrom('users').select('created_at')
    .where('clerk_id', '=', input.clerkUserId).executeTakeFirst();
  if (!user) return undefined;
  const days = Math.floor((input.at.getTime() - new Date(user.created_at).getTime()) / 86_400_000);
  if (days < 8 || days > 14) return undefined;
  const at = input.at.toISOString();
  const inserted = await trx.executor.insertInto('growth_owner_milestones').values({
    clerk_user_id: input.clerkUserId, milestone: 'week2_return', first_at: at, last_at: at, count: 1,
  }).onConflict((conflict) => conflict.columns(['clerk_user_id', 'milestone']).doNothing())
    .returning('milestone').executeTakeFirst();
  return inserted ? days : undefined;
}
