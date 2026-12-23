import {
  MATRIX_APP_STORE_RUNTIME_SLOT,
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
} from '@matrix-os/contracts';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { resolveServerType, type BillingEntitlement, type RuntimeCatalog } from '../billing.js';
import { cancelOutstandingBillingRuntimeActions } from '../billing-runtime-action-store.js';
import { restorePaidModelDefaults } from '../customer-ordinary-model-policy.js';
import { toBillingEntitlementRow } from '../database/billing-records.js';
import { getActiveUserMachineByClerkId, getBillingSubscription, type PlatformDB, type UserMachineRecord } from '../db.js';
import { logEvent } from '../structured-log.js';
import { LIVE_PAID_STATUSES } from './entitlement-source.js';
import { queueAppStoreConflict, SUBSCRIPTION_ID } from './stripe-conflicts.js';

/**
 * Stripe finished first, then Apple charged for the same computer (spec 2796
 * double-billing guards). Apple's purchase cannot be refused, so the App Store
 * takes the computer over in the caller's transaction, under the owner lock:
 * the entitlement switches to `app_store` (this named write, never a plain
 * upsert), the computer's pending suspend from Stripe is canceled and its
 * resume moves to the App Store subscription, and the Stripe subscription is
 * queued for cancel and full refund. The computer keeps running.
 */
export async function takeOverStripeComputer(trx: PlatformDB, input: {
  clerkUserId: string;
  /** The App Store entitlement the guard refused. */
  entitlement: BillingEntitlement;
  /** The live Stripe entitlement that keeps the owner. */
  stored: BillingEntitlement;
  runtimeCatalog: RuntimeCatalog;
  now: Date;
}): Promise<boolean> {
  const { clerkUserId, entitlement, now } = input;
  const originalTransactionId = entitlement.appStoreOriginalTransactionId;
  if (entitlement.source !== 'app_store' || !originalTransactionId) return false;
  return withAccountDeletionOwnerLock(trx, clerkUserId, async (locked, admission) => {
    if (!admission.newWorkAllowed) return false;
    const slot = await getBillingSubscription(locked, clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT, now.toISOString());
    const live = slot && (LIVE_PAID_STATUSES as readonly string[]).includes(slot.status) ? slot : undefined;
    const stripeSubscriptionId = live?.stripeSubscriptionId ?? input.stored.stripeSubscriptionId;
    // Without the Stripe subscription there is nothing to refund: support decides.
    if (!stripeSubscriptionId || !SUBSCRIPTION_ID.test(stripeSubscriptionId)) return false;
    const row = toBillingEntitlementRow(entitlement);
    const written = await locked.executor.insertInto('billing_entitlements').values(row)
      .onConflict((oc) => oc.column('clerk_user_id').doUpdateSet(row).where('billing_entitlements.source', '=', 'stripe'))
      .returning('clerk_user_id').executeTakeFirst();
    if (!written) return false;
    await restorePaidModelDefaults(locked, clerkUserId, entitlement.updatedAt);
    const machine = await getActiveUserMachineByClerkId(locked, clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT);
    if (machine) await moveRuntimeActions(locked, machine, stripeSubscriptionId, originalTransactionId, now);
    const resize = machine
      ? resizeFor(machine, live?.planSlug ?? input.stored.planSlug, entitlement.planSlug, input.runtimeCatalog, clerkUserId)
      : null;
    await queueAppStoreConflict(locked, {
      stripeSubscriptionId, clerkUserId, direction: 'stripe_first', originalTransactionId, resize, at: now,
    });
    logEvent('WARNING', 'app_store.stripe_takeover', { clerkUserId, originalTransactionId, stripeSubscriptionId });
    return true;
  });
}

/**
 * Stripe's pending suspend (for a failed or unpaid trial) no longer applies:
 * Apple pays now. A resume moves to the App Store subscription, so Stripe's
 * later events cannot cancel it, and a computer Stripe suspended is resumed.
 */
async function moveRuntimeActions(
  trx: PlatformDB, machine: UserMachineRecord, stripeSubscriptionId: string, originalTransactionId: string, now: Date,
): Promise<void> {
  const at = now.toISOString();
  const suspends = await cancelOutstandingBillingRuntimeActions(trx, stripeSubscriptionId, 'suspend', at);
  await trx.executor.updateTable('billing_runtime_actions')
    .set({ stripe_subscription_id: null, app_store_original_transaction_id: originalTransactionId, updated_at: at })
    .where('stripe_subscription_id', '=', stripeSubscriptionId)
    .where('action', '=', 'resume')
    .where('status', 'in', ['queued', 'running'])
    .execute();
  if (suspends.running === 0 && machine.status !== 'suspended' && machine.status !== 'suspending') return;
  await sql`
    INSERT INTO billing_runtime_actions (
      id, machine_id, app_store_original_transaction_id, action, reason, status, execute_after, attempts, created_at, updated_at
    ) VALUES (
      ${randomUUID()}, ${machine.machineId}, ${originalTransactionId}, 'resume', 'billing_recovered', 'queued', ${at}, 0, ${at}, ${at}
    )
    ON CONFLICT (machine_id, action) WHERE status IN ('queued', 'running') DO NOTHING
  `.execute(trx.executor);
}

const planRank = (slug: string) => MATRIX_HOSTED_BILLING_PLANS.find((plan) => plan.slug === slug)?.rank;

/**
 * Apple's larger plan resizes the computer up in place (the sweep calls the
 * resize primitive after commit). Disks cannot shrink, so for a smaller plan
 * the current computer is kept and support is paged.
 */
function resizeFor(
  machine: UserMachineRecord, stripePlan: string, applePlan: string, catalog: RuntimeCatalog, clerkUserId: string,
): { machineId: string; serverType: string } | null {
  const stripeRank = planRank(stripePlan);
  const appleRank = planRank(applePlan);
  if (stripeRank === undefined || appleRank === undefined || appleRank === stripeRank) return null;
  if (appleRank < stripeRank) {
    logEvent('ERROR', 'app_store.takeover_kept_larger_computer', {
      clerkUserId, machineId: machine.machineId, stripePlan, applePlan, alert: 'support',
    });
    return null;
  }
  const region = MATRIX_HOSTED_BILLING_REGIONS.find((candidate) => candidate.location === machine.location);
  const serverType = region ? resolveServerType(catalog, applePlan.replace('matrix_', ''), region.slug) : null;
  if (!serverType) {
    logEvent('ERROR', 'app_store.takeover_resize_unavailable', { clerkUserId, machineId: machine.machineId, applePlan, alert: 'support' });
    return null;
  }
  return serverType === machine.serverType ? null : { machineId: machine.machineId, serverType };
}
