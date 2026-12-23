import { MATRIX_APP_STORE_RUNTIME_SLOT } from '@matrix-os/contracts';
import { sql } from 'kysely';
import type { AiFundedPolicyRepository } from '../ai-funded-policy-repository.js';
import {
  DEFAULT_BILLING_PLAN_DEFINITIONS,
  getRuntimeAccessDecision,
  parseBillingEntitlementRecord,
  resolveServerType,
  type BillingEntitlement,
  type RuntimeCatalog,
} from '../billing.js';
import { getActiveUserMachineByClerkId, getBillingEntitlement, upsertBillingEntitlement, type PlatformDB } from '../db.js';
import { ownerOnFreePlan } from '../free-tier/free-checkout-guard.js';
import { logEvent } from '../structured-log.js';
import { findAppStoreTokenOwner, lockAppStoreOwner } from './store.js';
import type { AppStoreSubscriptionStatus } from './tables.js';
import { AppStorePurchaseError, type VerifiedAppStoreTransaction } from './verifier.js';

/**
 * Fulfills one verified App Store transaction (spec 2796): binds it to the
 * owner, records it once, and applies it, all in one Postgres transaction
 * under the owner's App Store lock. No network call runs inside it.
 */
export type AppStoreFulfillment =
  | 'active' | 'pending' | 'credited' | 'already_processed' | 'unclaimed'
  | 'linked_to_another_account' | 'invalid_purchase' | 'billed_elsewhere';

export interface AppStoreFulfillmentInput {
  clerkUserId: string;
  transaction: VerifiedAppStoreTransaction;
  intentId?: string;
  /** Restore is the owner's consent to claim a purchase that carries no token. */
  claim: boolean;
  now: Date;
  runtimeCatalog: RuntimeCatalog;
  credit?: Pick<AiFundedPolicyRepository, 'grantCreditInTransaction'>;
}

/** Ends the database transaction with an answer; nothing it wrote is kept. */
class Refusal extends Error {
  constructor(readonly result: AppStoreFulfillment) {
    super(result);
    this.name = 'AppStoreFulfillmentRefusal';
  }
}

interface Subscription {
  original_transaction_id: string;
  plan_slug: string;
  status: AppStoreSubscriptionStatus;
  expires_at: Date | null;
  grace_expires_at: Date | null;
}

/** The owner an Apple purchase is linked to: undefined when none, null for a deleted account's tombstone. */
async function linkedOwner(trx: PlatformDB, originalTransactionId: string): Promise<string | null | undefined> {
  const subscription = await trx.executor.selectFrom('app_store_subscriptions').select('clerk_user_id')
    .where('original_transaction_id', '=', originalTransactionId).executeTakeFirst();
  if (subscription) return subscription.clerk_user_id;
  const transaction = await trx.executor.selectFrom('app_store_transactions').select('clerk_user_id')
    .where('original_transaction_id', '=', originalTransactionId).limit(1).executeTakeFirst();
  return transaction ? transaction.clerk_user_id : undefined;
}

/** Marks the owner's open intent for this product fulfilled; its region (if any) is where the computer goes. */
async function fulfillIntent(trx: PlatformDB, input: AppStoreFulfillmentInput): Promise<string | null> {
  if (!input.intentId) return null;
  const intent = await trx.executor.updateTable('app_store_purchase_intents')
    .set({ status: 'fulfilled', transaction_id: input.transaction.transactionId, fulfilled_at: input.now })
    .where('intent_id', '=', input.intentId).where('clerk_user_id', '=', input.clerkUserId)
    .where('product_id', '=', input.transaction.product.productId)
    .where('status', '=', 'open').where('expires_at', '>', input.now)
    .returning('region_slug').executeTakeFirst();
  return intent?.region_slug ?? null;
}

export function deriveAppStoreEntitlement(
  clerkUserId: string,
  subscription: Subscription,
  runtimeCatalog: RuntimeCatalog,
  now: Date,
): BillingEntitlement {
  const plan = DEFAULT_BILLING_PLAN_DEFINITIONS.find((candidate) => candidate.slug === subscription.plan_slug);
  if (!plan) throw new Error('app_store_plan_unknown');
  const access = subscription.status === 'active'
    ? { status: 'active' as const, gracePeriodEndsAt: null }
    : subscription.status === 'grace_period' || subscription.status === 'billing_retry'
      ? { status: 'past_due' as const, gracePeriodEndsAt: subscription.status === 'grace_period' ? subscription.grace_expires_at?.toISOString() ?? null : null }
      : { status: 'canceled' as const, gracePeriodEndsAt: null };
  const allowedServerTypes = [...new Set(plan.allowedCatalogSkus.flatMap((sku) => runtimeCatalog.profiles
    .filter((profile) => profile.sku === sku && profile.active).map((profile) => profile.serverType)))];
  return {
    clerkUserId,
    source: 'app_store',
    planSlug: plan.slug,
    ...access,
    maxRuntimeSlots: 1,
    includedRuntimeSlots: plan.includedRuntimeSlots,
    addonRuntimeSlots: 0,
    defaultServerType: resolveServerType(runtimeCatalog, plan.defaultCatalogSku, 'region_fsn1') ?? '',
    allowedServerTypes,
    stripeSubscriptionId: null,
    stripePriceId: null,
    billingInterval: 'monthly',
    trialStartedAt: null,
    trialEndsAt: null,
    trialConvertedAt: null,
    firstTrialPaymentFailedAt: null,
    effectiveFrom: now.toISOString(),
    effectiveUntil: subscription.expires_at?.toISOString() ?? null,
    updatedAt: now.toISOString(),
    appStoreOriginalTransactionId: subscription.original_transaction_id,
  };
}

/**
 * A transaction the app posts moves the subscription forward only. Apple signs
 * old transactions again when it redelivers, restores or looks them up, so the
 * signing time says nothing about which state is newer: the period does
 * (`expires_at`, then the purchase date). A later period replaces the stored
 * one; an earlier one changes nothing. Access ends only by a refund of the
 * transaction itself or by Apple's own state (notifications, the reconciler).
 */
async function applySubscription(trx: PlatformDB, input: AppStoreFulfillmentInput, claimed: boolean, freeOwner: boolean) {
  const { clerkUserId, transaction, now } = input;
  if (transaction.product.kind !== 'plan' || !transaction.expiresAt) throw new Error('app_store_product_kind');
  const status = transaction.revokedAt ? 'revoked' : transaction.expiresAt > now ? 'active' : 'expired';
  const regionSlug = await fulfillIntent(trx, input);
  await trx.executor.insertInto('app_store_subscriptions').values({
    original_transaction_id: transaction.originalTransactionId,
    clerk_user_id: clerkUserId,
    product_id: transaction.product.productId,
    plan_slug: transaction.product.planSlug,
    status,
    expires_at: transaction.expiresAt,
    purchased_at: transaction.purchasedAt,
    auto_renew: true,
    environment: transaction.environment,
    region_slug: regionSlug,
    claimed_by: claimed ? 'restore' : 'purchase',
    last_signed_at: transaction.signedAt,
    created_at: now,
    updated_at: now,
  }).onConflict((oc) => oc.column('original_transaction_id').doUpdateSet((eb) => ({
    product_id: eb.ref('excluded.product_id'),
    plan_slug: eb.ref('excluded.plan_slug'),
    // A later period that has already run out moves the period on but keeps the status.
    status: sql<AppStoreSubscriptionStatus>`CASE WHEN excluded.status = 'expired'
      THEN app_store_subscriptions.status ELSE excluded.status END`,
    expires_at: eb.ref('excluded.expires_at'),
    purchased_at: eb.ref('excluded.purchased_at'),
    grace_expires_at: sql<Date | null>`CASE WHEN excluded.status = 'expired'
      THEN app_store_subscriptions.grace_expires_at ELSE NULL END`,
    environment: eb.ref('excluded.environment'),
    region_slug: sql<string | null>`coalesce(app_store_subscriptions.region_slug, excluded.region_slug)`,
    last_signed_at: sql<Date>`greatest(app_store_subscriptions.last_signed_at, excluded.last_signed_at)`,
    revision: sql<number>`app_store_subscriptions.revision + 1`,
    updated_at: eb.ref('excluded.updated_at'),
  })).where((eb) => eb.and([
    eb('app_store_subscriptions.clerk_user_id', '=', eb.ref('excluded.clerk_user_id')),
    sql<boolean>`(
      (app_store_subscriptions.expires_at, coalesce(app_store_subscriptions.purchased_at, '-infinity'::timestamptz))
        < (excluded.expires_at, excluded.purchased_at)
      OR ((app_store_subscriptions.expires_at, app_store_subscriptions.purchased_at) = (excluded.expires_at, excluded.purchased_at)
        AND excluded.status = 'revoked' AND app_store_subscriptions.status <> 'revoked')
    )`,
  ]))).execute();
  const stored = await trx.executor.selectFrom('app_store_subscriptions')
    .select(['original_transaction_id', 'clerk_user_id', 'plan_slug', 'status', 'expires_at', 'grace_expires_at'])
    .where('original_transaction_id', '=', transaction.originalTransactionId).executeTakeFirstOrThrow();
  // Another owner claimed it first (a concurrent claim under their own lock).
  if (stored.clerk_user_id !== clerkUserId) throw new Refusal('linked_to_another_account');
  const entitlement = deriveAppStoreEntitlement(clerkUserId, stored, input.runtimeCatalog, now);
  const grantsAccess = getRuntimeAccessDecision(entitlement, now).runtimeProxyAllowed;
  if (freeOwner) {
    // Until free-to-paid upgrade ships (ENG-606) a free computer is never switched here.
    if (!grantsAccess) return 'already_processed' as const;
    logEvent('ERROR', 'app_store.free_owner_subscribed', { clerkUserId, alert: 'support' });
    return 'pending' as const;
  }
  // The entitlement guard decides which paid source bills the owner; read back what it kept.
  await upsertBillingEntitlement(trx, entitlement);
  const written = parseBillingEntitlementRecord(await getBillingEntitlement(trx, clerkUserId));
  if (written?.source === 'app_store' && written.appStoreOriginalTransactionId === transaction.originalTransactionId) {
    return grantsAccess ? 'active' as const : 'already_processed' as const;
  }
  // An ended subscription only ever updates its own entitlement.
  if (!grantsAccess) return 'already_processed' as const;
  if (written && getRuntimeAccessDecision(written, now).runtimeProxyAllowed) {
    // Paid twice. Taking over a Stripe computer is the notification layer's named write.
    logEvent('ERROR', 'app_store.paid_source_conflict', {
      clerkUserId, source: written.source, originalTransactionId: transaction.originalTransactionId, alert: 'support',
    });
    throw new Refusal('billed_elsewhere');
  }
  throw new AppStorePurchaseError('unavailable', 'app_store_entitlement_not_written');
}

async function applyCredit(trx: PlatformDB, input: AppStoreFulfillmentInput) {
  const { clerkUserId, transaction } = input;
  if (transaction.product.kind !== 'credit') throw new Error('app_store_product_kind');
  if (transaction.revokedAt) return 'already_processed' as const;
  const machine = await getActiveUserMachineByClerkId(trx, clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT);
  // Without a computer the credit has nowhere to go yet; the app posts the purchase again later.
  if (!input.credit || !machine) throw new AppStorePurchaseError('unavailable', 'app_store_credit_target_missing');
  await fulfillIntent(trx, input);
  await input.credit.grantCreditInTransaction(trx, {
    entryId: `appstore:${transaction.transactionId}`,
    identity: { ownerId: clerkUserId, machineId: machine.machineId, runtimeSlot: MATRIX_APP_STORE_RUNTIME_SLOT },
    kind: 'addon_grant',
    amountMicrousd: transaction.product.amountUsd * 1_000_000,
    sourceReference: transaction.transactionId,
    expiresAt: null,
  }, input.now.toISOString());
  return 'credited' as const;
}

/** Returns the answer for the app and whether this call claimed a purchase that had no owner. */
export async function fulfillAppStoreTransaction(
  db: PlatformDB,
  input: AppStoreFulfillmentInput,
): Promise<{ result: AppStoreFulfillment; claimed: boolean }> {
  const { clerkUserId, transaction, now } = input;
  if (transaction.appAccountToken) {
    const tokenOwner = await findAppStoreTokenOwner(db, transaction.appAccountToken);
    if (!tokenOwner) return { result: 'invalid_purchase', claimed: false };
    if (tokenOwner !== clerkUserId) return { result: 'linked_to_another_account', claimed: false };
  }
  try {
    return await db.transaction(async (trx) => {
      await lockAppStoreOwner(trx, clerkUserId);
      const owner = await linkedOwner(trx, transaction.originalTransactionId);
      if (owner !== undefined && owner !== clerkUserId) throw new Refusal('linked_to_another_account');
      const claimed = !transaction.appAccountToken && owner === undefined;
      if (claimed && !input.claim) throw new Refusal('unclaimed');
      const freeOwner = transaction.product.kind === 'plan' && await ownerOnFreePlan(trx, clerkUserId);
      const recorded = await trx.executor.insertInto('app_store_transactions').values({
        transaction_id: transaction.transactionId,
        original_transaction_id: transaction.originalTransactionId,
        clerk_user_id: clerkUserId,
        product_id: transaction.product.productId,
        kind: transaction.product.kind === 'plan' ? 'subscription' : 'credit',
        credit_pack: transaction.product.kind === 'credit' ? transaction.product.pack : null,
        intent_id: input.intentId ?? null,
        purchase_date: transaction.purchasedAt,
        revocation_date: transaction.revokedAt,
        environment: transaction.environment,
        outcome: transaction.revokedAt ? 'revoked' : freeOwner ? 'refused'
          : transaction.product.kind === 'credit' ? 'credited' : 'fulfilled',
        created_at: now,
        updated_at: now,
      }).onConflict((oc) => oc.column('transaction_id').doNothing()).returning('transaction_id').executeTakeFirst();
      if (!recorded) throw new Refusal('already_processed');
      if (transaction.product.kind === 'credit') return { result: await applyCredit(trx, input), claimed };
      // Apple has charged for this plan. If another paid source keeps the owner,
      // undo only its effects: the purchase stays on record, refused, for support.
      await sql`SAVEPOINT app_store_plan`.execute(trx.executor);
      try {
        return { result: await applySubscription(trx, input, claimed, freeOwner), claimed };
      } catch (err: unknown) {
        if (!(err instanceof Refusal) || err.result !== 'billed_elsewhere') throw err;
        await sql`ROLLBACK TO SAVEPOINT app_store_plan`.execute(trx.executor);
        await trx.executor.updateTable('app_store_transactions').set({ outcome: 'refused', updated_at: now })
          .where('transaction_id', '=', transaction.transactionId).execute();
        return { result: 'billed_elsewhere' as const, claimed };
      }
    });
  } catch (err: unknown) {
    if (err instanceof Refusal) return { result: err.result, claimed: false };
    throw err;
  }
}
