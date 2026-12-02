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
const EXPIRY_BATCH = 100;

export async function suspendExpiredComps(db: PlatformDB, now: Date): Promise<{ handled: number; suspended: number }> {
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
      if (await hasPaidAccess(trx, comp.clerk_user_id, nowIso)) return 0;
      const machines = await trx.executor.selectFrom('user_machines').select(['runtime_slot'])
        .where('clerk_user_id', '=', comp.clerk_user_id).where('provisioning_class', '=', 'customer')
        .where('substrate', '!=', 'metal').where('status', 'in', ['running', 'resuming']).where('deleted_at', 'is', null)
        .execute();
      let count = 0;
      for (const machine of machines) {
        const subscription = await trx.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id')
          .where('clerk_user_id', '=', comp.clerk_user_id).where('runtime_slot', '=', machine.runtime_slot)
          .orderBy('latest_event_created_at', 'desc').executeTakeFirst();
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

/** Paid access right now: another active override (a comp extension or operator grant) or a live subscription. */
async function hasPaidAccess(trx: PlatformDB, clerkUserId: string, nowIso: string): Promise<boolean> {
  const rows = await sql<{ paid: boolean }>`
    SELECT (
      EXISTS (SELECT 1 FROM billing_entitlement_overrides o WHERE o.clerk_user_id = ${clerkUserId}
        AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > ${nowIso}))
      OR EXISTS (SELECT 1 FROM billing_subscriptions s WHERE s.clerk_user_id = ${clerkUserId}
        AND s.status IN ('active', 'trialing', 'past_due'))
    ) AS paid
  `.execute(trx.executor);
  return rows.rows[0]?.paid === true;
}
