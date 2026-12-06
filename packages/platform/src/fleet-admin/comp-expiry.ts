import { sql } from 'kysely';
import {
  BILLING_RUNTIME_ACTION_MAX_ATTEMPTS,
  enqueueBillingRuntimeAction,
  finalizeBillingRuntimeAction,
  settleStaleBillingRuntimeActions,
  type BillingRuntimeActionFinalStatus,
} from '../billing-runtime-action-store.js';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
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
  afterAccessCheck?: (clerkUserId: string, trx: PlatformDB) => Promise<void>;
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
    // Comps that would be kept pending (owner without paid access, a computer
    // still changing state) are left out before the limit, so they can never
    // fill the page and starve other owners. The transaction below decides
    // again under the row lock.
    .where(sql<boolean>`NOT (
      EXISTS (SELECT 1 FROM user_machines m WHERE m.clerk_user_id = billing_entitlement_overrides.clerk_user_id
        AND m.provisioning_class = 'customer' AND m.substrate <> 'metal' AND m.deleted_at IS NULL
        AND m.status IN (${sql.join([...CHANGING_STATES])}))
      AND NOT ${paidAccessSql('billing_entitlement_overrides.clerk_user_id', nowIso)}
    )`)
    .orderBy('expires_at').limit(EXPIRY_BATCH).execute();
  let handled = 0;
  let suspended = 0;
  for (const comp of expired) {
    const queued = await db.transaction(async (outer) => {
      // Lock order everywhere in comp work: add-month (as comp grants), then
      // the owner's billing lock (as subscription webhooks), then rows.
      await lockAddMonthScope(outer, comp.clerk_user_id);
      return withAccountDeletionOwnerLock(outer, comp.clerk_user_id, async (trx) => {
        // One read of the owner's computers, row-locked, decides everything
        // below (Nima, review): a resize, recovery or provisioning claim on
        // another connection waits for this transaction instead of slipping in
        // between two reads. A computer already changing state would come back
        // `running` after this pass and be missed, so the comp stays pending.
        const machines = await trx.executor.selectFrom('user_machines').select(['runtime_slot', 'status'])
          .where('clerk_user_id', '=', comp.clerk_user_id).where('provisioning_class', '=', 'customer')
          .where('substrate', '!=', 'metal').where('deleted_at', 'is', null)
          .orderBy('machine_id').forUpdate().execute();
        const changing = machines.some((m) => (CHANGING_STATES as readonly string[]).includes(m.status));
        if (changing && !(await hasPaidAccess(trx, comp.clerk_user_id, nowIso))) return null;
        // Claim the expired comp; a concurrent pass that already did is skipped.
        const claimed = await trx.executor.updateTable('billing_entitlement_overrides')
          .set({ revoked_at: nowIso }).where('id', '=', comp.id).where('revoked_at', 'is', null)
          .returning('id').executeTakeFirst();
        if (!claimed) return null;
        if (await hasPaidAccess(trx, comp.clerk_user_id, nowIso)) return 0;
        await options.afterAccessCheck?.(comp.clerk_user_id, trx);
        let count = 0;
        for (const machine of machines.filter((m) => m.status === 'running' || m.status === 'resuming')) {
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
  // Lock order (same as subscription webhooks): the owner's billing lock
  // first, then the action row. Taking the row first and the billing lock in
  // the compensating enqueue could deadlock with a webhook.
  const machine = await db.executor.selectFrom('user_machines').select('clerk_user_id')
    .where('machine_id', '=', action.machineId).executeTakeFirst();
  const inOwnerLock = <T>(work: (trx: PlatformDB) => Promise<T>) => (machine
    ? withAccountDeletionOwnerLock(db, machine.clerk_user_id, (trx) => work(trx))
    : db.transaction(work));
  return inOwnerLock(async (trx) => {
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

const RECONCILE_SCAN_LIMIT = 100;

/**
 * The repair rule for comp suspend/resume work, as SQL over one machine's
 * latest billing runtime action `l` (spec 2731 layer 5, state table in the
 * PR). It applies only when that latest action is a comp action that has
 * ended (or can never run again), no other action for the machine is still
 * live, and the machine is not in the state paid access calls for:
 * - paid, machine suspending/suspended or still resuming: queue a resume;
 * - unpaid, machine running/resuming or still suspending: queue a suspend.
 * A comp action that failed after its provider retries ran out is left for
 * an operator, as other billing actions are, except where undoing it moves
 * the machine toward what the owner pays for.
 */
function reconcileCandidates(executor: PlatformDB['executor'], nowIso: string, maxAttempts: number, machineId?: string) {
  const dead = sql`(l.status = 'running' AND l.lease_expires_at <= ${nowIso}
    AND (l.attempts >= ${maxAttempts} OR l.cancel_requested_at IS NOT NULL))`;
  const interrupted = sql`(l.status = 'canceled' OR (l.status = 'failed' AND l.last_error_code = 'lease_expired') OR ${dead})`;
  return sql<{ machine_id: string; clerk_user_id: string; runtime_slot: string; stripe_subscription_id: string; direction: 'suspend' | 'resume' }>`
    WITH recent AS (
      SELECT DISTINCT machine_id FROM billing_runtime_actions
      -- No age cutoff (Nima, review): a customer who pays again however long
      -- after a comp suspension is still resumed.
      WHERE reason IN ('comp_expired', 'comp_repaid')
        ${machineId === undefined ? sql`` : sql`AND machine_id = ${machineId}`}
    ), latest AS (
      SELECT DISTINCT ON (a.machine_id) a.*
      FROM billing_runtime_actions a JOIN recent r ON r.machine_id = a.machine_id
      ORDER BY a.machine_id, a.created_at DESC, a.id DESC
    ), decided AS (
      SELECT m.machine_id, m.clerk_user_id, m.runtime_slot, l.stripe_subscription_id,
        CASE
          WHEN ${paidAccessSql('m.clerk_user_id', nowIso)} THEN
            CASE WHEN m.status IN ('suspending', 'suspended')
                   AND (l.action = 'suspend' AND (l.status IN ('completed', 'canceled', 'failed') OR ${dead})
                     OR l.action = 'resume' AND ${interrupted}) THEN 'resume'
                 WHEN m.status = 'resuming' AND l.action = 'resume' AND ${interrupted} THEN 'resume'
            END
          ELSE
            CASE WHEN m.status IN ('running', 'resuming')
                   AND (l.action = 'resume' AND (l.status IN ('canceled', 'failed') OR ${dead})
                     OR l.action = 'suspend' AND ${interrupted}) THEN 'suspend'
                 WHEN m.status = 'suspending' AND l.action = 'suspend' AND ${interrupted} THEN 'suspend'
            END
        END AS direction
      FROM latest l
      JOIN user_machines m ON m.machine_id = l.machine_id
      WHERE l.reason IN ('comp_expired', 'comp_repaid')
        AND m.deleted_at IS NULL AND m.provisioning_class = 'customer' AND m.substrate <> 'metal'
        AND NOT EXISTS (
          SELECT 1 FROM billing_runtime_actions live
          WHERE live.machine_id = l.machine_id
            AND (live.status = 'queued' OR (live.status = 'running' AND NOT (live.lease_expires_at <= ${nowIso}
              AND (live.attempts >= ${maxAttempts} OR live.cancel_requested_at IS NOT NULL))))
        )
    )
    SELECT * FROM decided WHERE direction IS NOT NULL
    ORDER BY machine_id
    LIMIT ${RECONCILE_SCAN_LIMIT}
  `.execute(executor);
}

/**
 * Level-triggered repair of comp suspend/resume work, run on every worker
 * pass. For each machine the rule above selects, one transaction under the
 * owner lock ends its stale `running` rows, decides again, and queues the
 * resume or suspend the owner's paid access calls for. A failure anywhere
 * writes nothing, and the next pass tries again. This catches every
 * interruption the dispatcher cannot finish itself: a worker that died on
 * its last attempt, a cancellation whose undo never ran, and an owner who
 * paid again (or stopped paying) after the comp work ended. Returns how many
 * actions were queued.
 */
export async function reconcileCompRuntimeActions(db: PlatformDB, now: Date): Promise<number> {
  const nowIso = now.toISOString();
  const candidates = await reconcileCandidates(db.executor, nowIso, BILLING_RUNTIME_ACTION_MAX_ATTEMPTS);
  let queued = 0;
  for (const candidate of candidates.rows) {
    try {
      const done = await db.transaction(async (outer) => {
        // Lock order: add-month (as comp grants), then billing owner (as
        // webhooks), then action rows.
        await lockAddMonthScope(outer, candidate.clerk_user_id);
        return withAccountDeletionOwnerLock(outer, candidate.clerk_user_id, async (trx) => {
          await settleStaleBillingRuntimeActions(trx, nowIso, candidate.machine_id);
          const again = (await reconcileCandidates(trx.executor, nowIso, BILLING_RUNTIME_ACTION_MAX_ATTEMPTS, candidate.machine_id)).rows[0];
          if (!again) return false;
          const subscription = await trx.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id')
            .where('clerk_user_id', '=', again.clerk_user_id).where('runtime_slot', '=', again.runtime_slot)
            .where('status', 'in', ['active', 'trialing', 'past_due'])
            .orderBy('latest_event_created_at', 'desc').executeTakeFirst();
          const action = await enqueueBillingRuntimeAction(trx, {
            clerkUserId: again.clerk_user_id, runtimeSlot: again.runtime_slot,
            stripeSubscriptionId: subscription?.stripe_subscription_id ?? again.stripe_subscription_id,
            action: again.direction,
            // The comp reasons make the dispatcher recheck paid access before and during the work.
            reason: again.direction === 'resume' ? 'comp_repaid' : 'comp_expired',
            executeAfter: nowIso, createdAt: nowIso,
          });
          return Boolean(action);
        });
      });
      if (done) queued += 1;
    } catch (err: unknown) {
      // Nothing was written; the next pass decides again.
      console.error('[fleet-admin] comp runtime reconcile failed', { machineId: candidate.machine_id, error: err instanceof Error ? err.name : 'unknown' });
    }
  }
  return queued;
}
