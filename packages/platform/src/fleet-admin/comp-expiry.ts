import { sql } from 'kysely';
import {
  enqueueBillingRuntimeAction,
  finalizeBillingRuntimeAction,
  type BillingRuntimeActionFinalStatus,
} from '../billing-runtime-action-store.js';
import type { PlatformDB } from '../db.js';

/**
 * Spec 2731 decision Q2 (ENG-623): a fleet comp grants a lapsed paid owner 30
 * days. When it expires, the override simply stops applying, and a canceled
 * subscription sends no further billing event, so nothing would turn the
 * computer off. This pass finds expired fleet comps and, only for an owner
 * who still has no paid access (no other active override, such as a comp
 * extension, and no live subscription), queues a billing suspension of their
 * running paid runtimes. Each expired comp is handled once: it is marked
 * revoked in the same transaction as the queued suspension.
 */

export const FLEET_COMP_ID_PREFIX = 'fleet-comp-';

/**
 * The per-owner lock shared by granting a comp (add a month, at claim) and by
 * the expiry pass. Holding it across "check paid access, then queue a
 * suspension" means an extension either commits first (expiry then sees the
 * new override) or runs after (and cancels the suspension expiry queued).
 */
export function addMonthLockScope(clerkUserId: string): string {
  return `fleet-add-month:${clerkUserId}`;
}

export async function lockAddMonthScope(trx: PlatformDB, clerkUserId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${addMonthLockScope(clerkUserId)}, 0))`.execute(trx.executor);
}
const EXPIRY_BATCH = 100;
/**
 * Machine states that are still changing: a resize, provisioning or
 * recovery ends by writing `running` without a paid-access check, so an
 * expiry decided while a machine is in one of them is kept pending.
 */
const CHANGING_STATES = ['provisioning', 'recovering', 'resizing'] as const;

export interface CompExpiryOptions {
  /** Test seam: runs after the paid-access check, before anything is queued. */
  afterAccessCheck?: (clerkUserId: string) => Promise<void>;
}

export async function suspendExpiredComps(
  db: PlatformDB,
  now: Date,
  options: CompExpiryOptions = {},
): Promise<{ handled: number; suspended: number }> {
  const nowIso = now.toISOString();
  const expired = await db.executor.selectFrom('billing_entitlement_overrides').select(['id', 'clerk_user_id'])
    .where('id', 'like', `${FLEET_COMP_ID_PREFIX}%`).where('revoked_at', 'is', null)
    .where('expires_at', 'is not', null).where('expires_at', '<=', nowIso)
    .orderBy('expires_at').limit(EXPIRY_BATCH).execute();
  let handled = 0;
  let suspended = 0;
  for (const comp of expired) {
    const queued = await db.transaction(async (trx) => {
      await lockAddMonthScope(trx, comp.clerk_user_id);
      // A computer that is still changing state would come back `running`
      // after this pass and be missed: keep the comp pending until it settles.
      const changing = await trx.executor.selectFrom('user_machines').select('machine_id')
        .where('clerk_user_id', '=', comp.clerk_user_id).where('provisioning_class', '=', 'customer')
        .where('substrate', '!=', 'metal').where('status', 'in', [...CHANGING_STATES]).where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (changing && !(await hasPaidAccess(trx, comp.clerk_user_id, nowIso))) return null;
      // Claim the expired comp; a concurrent pass that already did is skipped.
      const claimed = await trx.executor.updateTable('billing_entitlement_overrides')
        .set({ revoked_at: nowIso }).where('id', '=', comp.id).where('revoked_at', 'is', null)
        .returning('id').executeTakeFirst();
      if (!claimed) return null;
      if (await hasPaidAccess(trx, comp.clerk_user_id, nowIso)) return 0;
      await options.afterAccessCheck?.(comp.clerk_user_id);
      const machines = await trx.executor.selectFrom('user_machines').select(['runtime_slot'])
        .where('clerk_user_id', '=', comp.clerk_user_id).where('provisioning_class', '=', 'customer')
        .where('substrate', '!=', 'metal').where('status', 'in', ['running', 'resuming']).where('deleted_at', 'is', null)
        .execute();
      let count = 0;
      for (const machine of machines) {
        const subscription = await trx.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id')
          .where('clerk_user_id', '=', comp.clerk_user_id).where('runtime_slot', '=', machine.runtime_slot)
          .orderBy('latest_event_created_at', 'desc').executeTakeFirst();
        // Queued, not run: the dispatcher rechecks paid access (compExpirySuspensionStillDue) before and during the suspend, see billing-runtime-actions.ts.
        const action = await enqueueBillingRuntimeAction(trx, {
          clerkUserId: comp.clerk_user_id,
          runtimeSlot: machine.runtime_slot,
          // A lapsed owner normally keeps their subscription row; the comp id
          // stands in only when none exists, so the action stays traceable.
          stripeSubscriptionId: subscription?.stripe_subscription_id ?? `fleet-comp-expiry:${comp.id}`,
          action: 'suspend',
          reason: 'comp_expired',
          executeAfter: nowIso,
          createdAt: nowIso,
        });
        if (action) count += 1;
      }
      return count;
    });
    if (queued === null) continue;
    handled += 1;
    suspended += queued;
  }
  return { handled, suspended };
}

/** The same paid-access rule as hasPaidAccess, as a predicate on an owner id column. */
function paidAccessSql(ownerColumn: string, nowIso: string) {
  const owner = sql.ref(ownerColumn);
  return sql<boolean>`(
    EXISTS (SELECT 1 FROM billing_entitlement_overrides o WHERE o.clerk_user_id = ${owner}
      AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > ${nowIso}))
    OR EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.clerk_user_id = ${owner}
      AND s.status IN ('active', 'trialing', 'past_due'))
  )`;
}

/** Paid access right now: another active override (a comp extension or operator grant) or a live subscription. */
async function hasPaidAccess(trx: PlatformDB, clerkUserId: string, nowIso: string): Promise<boolean> {
  const rows = await sql<{ paid: boolean }>`
    SELECT ${paidAccessSql('owner.id', nowIso)} AS paid FROM (SELECT ${clerkUserId}::text AS id) AS owner
  `.execute(trx.executor);
  return rows.rows[0]?.paid === true;
}

/**
 * For the billing dispatcher: is a `comp_expired` suspension of this machine
 * still wanted? The owner may have subscribed again (or been given a new
 * comp) after the suspension was queued; subscription webhooks do not cancel
 * ordinary suspensions, so the dispatcher asks this before and during the
 * suspension and cancels it when paid access is back.
 */
export async function compExpirySuspensionStillDue(db: PlatformDB, machineId: string, now: Date): Promise<boolean> {
  const machine = await db.executor.selectFrom('user_machines').select('clerk_user_id')
    .where('machine_id', '=', machineId).executeTakeFirst();
  if (!machine) return false;
  return !(await hasPaidAccess(db, machine.clerk_user_id, now.toISOString()));
}

/**
 * For the billing dispatcher: is a `comp_repaid` resume still wanted? Paid
 * access may have ended again while it was queued or retrying.
 */
export async function compRepaidResumeStillDue(db: PlatformDB, machineId: string, now: Date): Promise<boolean> {
  const machine = await db.executor.selectFrom('user_machines').select('clerk_user_id')
    .where('machine_id', '=', machineId).executeTakeFirst();
  if (!machine) return false;
  return hasPaidAccess(db, machine.clerk_user_id, now.toISOString());
}

type CompRuntimeAction = { id: string; machineId: string; action: 'suspend' | 'resume'; stripeSubscriptionId: string };

/**
 * Finishes a claimed comp suspension or resume in one transaction: records a
 * cancellation the dispatcher decided on (`cancel`), finalizes the action,
 * and, when it ends cancelled after it had started changing the computer,
 * queues the opposite action. Either all of it lands or none of it does; on
 * failure the action keeps no cancellation mark, so it stays claimable and
 * the next pass decides again.
 */
export async function finishCompRuntimeAction(
  db: PlatformDB,
  action: CompRuntimeAction,
  now: Date,
  cancel: boolean,
): Promise<BillingRuntimeActionFinalStatus | undefined> {
  const nowIso = now.toISOString();
  return db.transaction(async (trx) => {
    if (cancel) {
      await trx.executor.updateTable('billing_runtime_actions')
        .set({ cancel_requested_at: nowIso, updated_at: nowIso })
        .where('id', '=', action.id).where('status', '=', 'running')
        .execute();
    }
    const status = await finalizeBillingRuntimeAction(trx, action.id, nowIso);
    if (status === 'canceled') await compensateCancelledCompAction(trx, action, now);
    return status;
  });
}

/**
 * After a comp suspension or resume was cancelled: if it had already started
 * changing the computer, queue the opposite action so the computer matches
 * paid access again. A cancelled suspension whose shutdown began is resumed
 * for an owner who paid; a cancelled resume whose start began is suspended
 * again for an owner without paid access. The active-action index keeps it
 * to one queued action per machine and direction.
 */
async function compensateCancelledCompAction(
  db: PlatformDB,
  action: CompRuntimeAction,
  now: Date,
): Promise<boolean> {
  const nowIso = now.toISOString();
  const machine = await db.executor.selectFrom('user_machines').select(['clerk_user_id', 'runtime_slot', 'status'])
    .where('machine_id', '=', action.machineId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!machine) return false;
  const paid = await hasPaidAccess(db, machine.clerk_user_id, nowIso);
  const undoSuspend = action.action === 'suspend' && paid && (machine.status === 'suspending' || machine.status === 'suspended');
  const undoResume = action.action === 'resume' && !paid && (machine.status === 'resuming' || machine.status === 'running');
  if (!undoSuspend && !undoResume) return false;
  const queued = await enqueueBillingRuntimeAction(db, {
    clerkUserId: machine.clerk_user_id, runtimeSlot: machine.runtime_slot,
    stripeSubscriptionId: action.stripeSubscriptionId,
    action: undoSuspend ? 'resume' : 'suspend',
    reason: undoSuspend ? 'comp_repaid' : 'comp_expired',
    executeAfter: nowIso, createdAt: nowIso,
  });
  return Boolean(queued);
}

const RESUME_SCAN_LIMIT = 100;
const RESUME_LOOKBACK_MS = 90 * 24 * 60 * 60_000;

/**
 * Undoes a completed `comp_expired` suspension once the owner has paid
 * access again: queues a billing resume for a runtime that is still
 * suspended and has no resume already queued or running. Bounded to recent
 * suspensions; returns how many resumes were queued.
 */
export async function resumeRepaidCompOwners(db: PlatformDB, now: Date): Promise<number> {
  const nowIso = now.toISOString();
  const candidates = await db.executor.selectFrom('billing_runtime_actions as a')
    .innerJoin('user_machines as m', 'm.machine_id', 'a.machine_id')
    .select(['m.clerk_user_id', 'm.runtime_slot', 'a.stripe_subscription_id', 'a.machine_id'])
    // A cancelled suspension counts too: its shutdown may have begun before
    // the owner paid, leaving the machine `suspending`.
    .where('a.reason', '=', 'comp_expired').where('a.action', '=', 'suspend').where('a.status', 'in', ['completed', 'canceled'])
    .where('a.updated_at', '>=', new Date(now.getTime() - RESUME_LOOKBACK_MS).toISOString())
    .where('m.status', 'in', ['suspended', 'suspending']).where('m.deleted_at', 'is', null)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('billing_runtime_actions as r').select(sql<number>`1`.as('one'))
      .whereRef('r.machine_id', '=', 'a.machine_id').where('r.status', 'in', ['queued', 'running']))))
    // Paid access is filtered before the limit, so owners who have not paid
    // can never fill the page and starve owners who have.
    .where(paidAccessSql('m.clerk_user_id', nowIso))
    .limit(RESUME_SCAN_LIMIT).execute();
  let queued = 0;
  for (const c of candidates) {
    if (!(await hasPaidAccess(db, c.clerk_user_id, nowIso))) continue;
    const subscription = await db.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id')
      .where('clerk_user_id', '=', c.clerk_user_id).where('runtime_slot', '=', c.runtime_slot)
      .where('status', 'in', ['active', 'trialing', 'past_due'])
      .orderBy('latest_event_created_at', 'desc').executeTakeFirst();
    const action = await enqueueBillingRuntimeAction(db, {
      clerkUserId: c.clerk_user_id, runtimeSlot: c.runtime_slot,
      stripeSubscriptionId: subscription?.stripe_subscription_id ?? c.stripe_subscription_id,
      // `comp_repaid` makes the dispatcher recheck paid access before and during the resume.
      action: 'resume', reason: 'comp_repaid', executeAfter: nowIso, createdAt: nowIso,
    });
    if (action) queued += 1;
  }
  return queued;
}
