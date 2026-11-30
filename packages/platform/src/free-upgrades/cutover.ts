import { FREE_UPGRADE_PAID_MS, FREE_UPGRADE_READ_ONLY_MS } from '@matrix-os/contracts/free-upgrade-transfer';
import { sql, type Selectable } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { deriveStripeEntitlement, loadRuntimeCatalog, loadStripePriceCatalog } from '../billing.js';
import { projectSubscription } from '../billing/stripe-webhook-projection.js';
import { upsertBillingEntitlement, upsertBillingSubscription, type PlatformDB } from '../db.js';
import type { FreeUpgradesTable } from './schema.js';
import { FREE_UPGRADE_SOURCE_SLOT, FREE_UPGRADE_TARGET_SLOT } from './slots.js';

export async function transferFreeUpgradeFunding(db: PlatformDB, owner: string, sourceId: string, targetId: string, now: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${owner}`}, 0))`.execute(db.executor);
  const active = await db.executor.selectFrom('ai_funded_usage_reservations').select('reservation_id')
    .where('machine_id', '=', sourceId)
    .where('status', 'in', ['reserved', 'starting', 'in_flight', 'settling']).limit(1).executeTakeFirst();
  if (active) throw new Error('upgrade_funding_still_settling');

  // Keep the Stripe-bound machine ID immutable. Refunds lock the claim before
  // the balance, so move the credit destination in the same order.
  await db.executor.updateTable('ai_credit_checkout_claims').set({ funding_machine_id: targetId, updated_at: now })
    .where('owner_id', '=', owner).where(sql<boolean>`COALESCE(funding_machine_id, machine_id) = ${sourceId}`).execute();
  await db.executor.updateTable('ai_runtime_credentials').set({ revoked_at: now })
    .where('machine_id', '=', sourceId).where('revoked_at', 'is', null).execute();
  await db.executor.updateTable('ai_funded_runtime_policies')
    .set((eb) => ({ machine_id: targetId, updated_at: now, revision: eb('revision', '+', 1) }))
    .where('machine_id', '=', sourceId).where('owner_id', '=', owner).execute();
  await db.executor.updateTable('ai_funded_runtime_balances').set({ machine_id: targetId, updated_at: now })
    .where('machine_id', '=', sourceId).where('owner_id', '=', owner).execute();
  await db.executor.updateTable('ai_funded_promotional_grant_balances')
    .set((eb) => ({ machine_id: targetId, updated_at: now, revision: eb('revision', '+', 1) }))
    .where('machine_id', '=', sourceId).where('owner_id', '=', owner).execute();
  await db.executor.updateTable('ai_funded_credit_restrictions').set({ machine_id: targetId, updated_at: now })
    .where('machine_id', '=', sourceId).where('owner_id', '=', owner).execute();
}

/** Switches only the leased, verified target. Every user-facing right changes in this commit. */
export async function cutOverFreeUpgrade(
  db: PlatformDB, upgrade: Selectable<FreeUpgradesTable>, liveSubscription: unknown, env: NodeJS.ProcessEnv,
) {
  const { id, clerk_user_id: owner, source_machine_id: sourceId, target_machine_id: targetId } = upgrade;
  if (!targetId || !upgrade.stripe_payment) throw new Error('upgrade_cutover_evidence_missing');
  return withAccountDeletionOwnerLock(db, owner, async (trx, admission) => {
    const now = new Date();
    const at = now.toISOString();
    if (!admission.newWorkAllowed) throw new Error('upgrade_owner_unavailable');
    const claimed = await trx.executor.updateTable('free_upgrades')
      .set({ state: 'switched', switched_at: at, generation: upgrade.generation + 1, lease_until: null, lease_id: null })
      .where('id', '=', id).where('state', '=', 'verified_target').where('generation', '=', upgrade.generation)
      .where('lease_id', '=', upgrade.lease_id).where('lease_until', '>', at)
      .where('read_only_at', '>', new Date(now.getTime() - FREE_UPGRADE_READ_ONLY_MS).toISOString())
      .where('paid_at', '>', new Date(now.getTime() - FREE_UPGRADE_PAID_MS).toISOString())
      .returning('id').executeTakeFirst();
    if (!claimed) return false;

    const projection = await projectSubscription(trx, liveSubscription, now);
    const item = projection?.items[0];
    if (!projection || projection.items.length !== 1 || !item || item.priceId !== upgrade.stripe_price_id
      || item.quantity !== 1 || projection.clerkUserId !== owner
      || projection.stripeCustomerId !== upgrade.stripe_payment?.customerId
      || projection.stripeSubscriptionId !== upgrade.stripe_payment?.subscriptionId
      || projection.status !== 'active' || projection.trialStartedAt || projection.trialEndsAt
      || projection.runtimeSlot !== 'primary' || projection.regionSlug !== upgrade.quote.regionSlug
      || !projection.currentPeriodEnd || projection.currentPeriodEnd <= at) {
      throw new Error('upgrade_subscription_not_active');
    }
    const entitlement = deriveStripeEntitlement(projection, {
      priceCatalog: loadStripePriceCatalog(env), runtimeCatalog: loadRuntimeCatalog(env), now,
    });
    if (entitlement.planSlug !== upgrade.quote.planSlug) throw new Error('upgrade_entitlement_mismatch');
    const source = await trx.executor.updateTable('user_machines')
      .set((eb) => ({ runtime_slot: FREE_UPGRADE_SOURCE_SLOT, activation_state: 'awaiting_billing',
        runtime_token_epoch: eb('runtime_token_epoch', '+', 1) }))
      .where('machine_id', '=', sourceId).where('clerk_user_id', '=', owner)
      .where('runtime_slot', '=', 'primary').where('activation_state', '=', 'authorized')
      .where('substrate', '=', 'metal').where('deleted_at', 'is', null)
      .where('generation', '=', upgrade.source_generation)
      .returning('handle').executeTakeFirstOrThrow();
    await trx.executor.updateTable('user_machines').set({
      handle: source.handle, runtime_slot: 'primary', activation_state: 'authorized', activation_authorized_at: at,
    }).where('machine_id', '=', targetId).where('clerk_user_id', '=', owner)
      .where('runtime_slot', '=', FREE_UPGRADE_TARGET_SLOT).where('prebilling_intent_id', '=', id)
      .where('status', '=', 'running').where('substrate', '=', 'vps').where('deleted_at', 'is', null)
      .where('activation_state', '=', 'awaiting_billing').where('server_type', '=', upgrade.quote.serverType)
      .where('location', '=', upgrade.quote.regionSlug.slice('region_'.length))
      .returning('machine_id').executeTakeFirstOrThrow();
    await transferFreeUpgradeFunding(trx, owner, sourceId, targetId, at);
    await upsertBillingSubscription(trx, {
      clerkUserId: owner, runtimeSlot: 'primary', planSlug: upgrade.quote.planSlug,
      stripeCustomerId: projection.stripeCustomerId!, stripeSubscriptionId: projection.stripeSubscriptionId!,
      stripePriceId: upgrade.stripe_price_id, status: 'active', billingInterval: 'monthly',
      priceUnitAmountMinor: item.unitAmountMinor ?? null, priceCurrency: item.currency ?? null,
      priceIntervalCount: item.intervalCount ?? 1, priceQuantity: 1,
      currentPeriodEnd: projection.currentPeriodEnd, gracePeriodEndsAt: null,
      trialStartedAt: null, trialEndsAt: null, trialConvertedAt: null, firstTrialPaymentFailedAt: null,
      latestEventCreatedAt: upgrade.stripe_payment!.paidAt, latestEventId: upgrade.stripe_payment!.invoiceId, updatedAt: at,
    });
    await upsertBillingEntitlement(trx, { ...entitlement, defaultServerType: upgrade.quote.serverType });
    await trx.executor.updateTable('prebilling_provisioning_intents')
      .set((eb) => ({ runtime_slot: 'primary', state: 'authorized', authorized_at: at,
        reserved_hourly_cost_micros: 0, lease_expires_at: null, revision: eb('revision', '+', 1), updated_at: at }))
      .where('id', '=', id).where('machine_id', '=', targetId).where('state', '=', 'ready_waiting_for_billing')
      .returning('id').executeTakeFirstOrThrow();
    await trx.executor.deleteFrom('upgrade_holds').where('upgrade_id', '=', id).execute();
    return true;
  }, env);
}
