import { sql } from 'kysely';
import { enqueueBillingRuntimeAction } from '../billing-runtime-action-store.js';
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
      // Claim the expired comp; a concurrent pass that already did is skipped.
      const claimed = await trx.executor.updateTable('billing_entitlement_overrides')
        .set({ revoked_at: nowIso }).where('id', '=', comp.id).where('revoked_at', 'is', null)
        .returning('id').executeTakeFirst();
      if (!claimed) return null;
      await lockAddMonthScope(trx, comp.clerk_user_id);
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

/** Marks a running `comp_expired` suspension as cancelled, so finalizing it records `canceled`. */
export async function requestCompExpiryCancel(db: PlatformDB, actionId: string, now: Date): Promise<void> {
  await db.executor.updateTable('billing_runtime_actions')
    .set({ cancel_requested_at: now.toISOString(), updated_at: now.toISOString() })
    .where('id', '=', actionId).where('reason', '=', 'comp_expired').where('status', '=', 'running')
    .execute();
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
    .where('a.reason', '=', 'comp_expired').where('a.action', '=', 'suspend').where('a.status', '=', 'completed')
    .where('a.completed_at', '>=', new Date(now.getTime() - RESUME_LOOKBACK_MS).toISOString())
    .where('m.status', '=', 'suspended').where('m.deleted_at', 'is', null)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('billing_runtime_actions as r').select(sql<number>`1`.as('one'))
      .whereRef('r.machine_id', '=', 'a.machine_id').where('r.action', '=', 'resume').where('r.status', 'in', ['queued', 'running']))))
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
      action: 'resume', reason: 'billing_recovered', executeAfter: nowIso, createdAt: nowIso,
    });
    if (action) queued += 1;
  }
  return queued;
}
