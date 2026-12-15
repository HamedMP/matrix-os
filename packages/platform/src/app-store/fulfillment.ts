import { MATRIX_APP_STORE_RUNTIME_SLOT } from '@matrix-os/contracts';
import { sql } from 'kysely';
import type { AiFundedPolicyRepository } from '../ai-funded-policy-repository.js';
import type { RuntimeCatalog } from '../billing.js';
import { getActiveUserMachineByClerkId, type PlatformDB } from '../db.js';
import { ownerOnFreePlan } from '../free-tier/free-checkout-guard.js';
import { subscriptionStateFromTransaction } from './apple-state.js';
import { appStoreCreditEntryId } from './credit-refunds.js';
import { findAppStoreTokenOwner, lockAppStoreOwner } from './store.js';
import {
  applyAppStoreEntitlement,
  fulfillAppStoreIntent,
  linkedAppStoreOwner,
  storeAppStoreSubscription,
} from './subscription-state.js';
import { transactionWithPages, type SupportPages } from './support-pages.js';
import { AppStorePurchaseError, type VerifiedAppStoreTransaction } from './verifier.js';

export { deriveAppStoreEntitlement } from './subscription-state.js';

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

/** Marks the intent the app named fulfilled; its region (if any) is where the computer goes. */
function fulfillIntent(trx: PlatformDB, input: AppStoreFulfillmentInput): Promise<string | null> {
  if (!input.intentId) return Promise.resolve(null);
  return fulfillAppStoreIntent(trx, {
    clerkUserId: input.clerkUserId, productId: input.transaction.product.productId,
    transactionId: input.transaction.transactionId, intentId: input.intentId, now: input.now,
  });
}

/**
 * A transaction the app posts moves the subscription forward only. Apple signs
 * old transactions again when it redelivers, restores or looks them up, so the
 * signing time says nothing about which state is newer: the period does
 * (`expires_at`, then the purchase date). A later period replaces the stored
 * one; an earlier one changes nothing. Access ends only by a refund of the
 * transaction itself or by Apple's own state (notifications, the reconciler).
 */
async function applySubscription(
  trx: PlatformDB, input: AppStoreFulfillmentInput, claimed: boolean, freeOwner: boolean, pages: SupportPages,
) {
  const { clerkUserId, transaction, now } = input;
  const regionSlug = await fulfillIntent(trx, input);
  const stored = await storeAppStoreSubscription(trx, {
    clerkUserId, state: subscriptionStateFromTransaction(transaction, now), from: 'app', regionSlug,
    claimedBy: claimed ? 'restore' : 'purchase', now,
  });
  // Another owner claimed it first (a concurrent claim under their own lock).
  if (stored.clerk_user_id !== clerkUserId) throw new Refusal('linked_to_another_account');
  const result = await applyAppStoreEntitlement(trx, {
    clerkUserId, subscription: stored, runtimeCatalog: input.runtimeCatalog, freeOwner, pages, now,
  });
  // Another App Store subscription keeps the owner (a live Stripe plan was taken over instead).
  if (result === 'billed_elsewhere') throw new Refusal('billed_elsewhere');
  return result;
}

/** Grants a recorded credit pack to the owner's computer as `appstore:<transactionId>` add-on credit. */
export async function grantAppStoreCredit(trx: PlatformDB, input: {
  clerkUserId: string;
  transaction: VerifiedAppStoreTransaction;
  credit?: Pick<AiFundedPolicyRepository, 'grantCreditInTransaction'>;
  now: Date;
}): Promise<void> {
  const { clerkUserId, transaction } = input;
  if (transaction.product.kind !== 'credit') throw new Error('app_store_product_kind');
  const machine = await getActiveUserMachineByClerkId(trx, clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT);
  // Without a computer the credit has nowhere to go yet; Apple and the app both deliver it again later.
  if (!input.credit || !machine) throw new AppStorePurchaseError('unavailable', 'app_store_credit_target_missing');
  await input.credit.grantCreditInTransaction(trx, {
    entryId: appStoreCreditEntryId(transaction.transactionId),
    identity: { ownerId: clerkUserId, machineId: machine.machineId, runtimeSlot: MATRIX_APP_STORE_RUNTIME_SLOT },
    kind: 'addon_grant',
    amountMicrousd: transaction.product.amountUsd * 1_000_000,
    sourceReference: transaction.transactionId,
    expiresAt: null,
  }, input.now.toISOString());
}

async function applyCredit(trx: PlatformDB, input: AppStoreFulfillmentInput) {
  if (input.transaction.revokedAt) return 'already_processed' as const;
  await fulfillIntent(trx, input);
  await grantAppStoreCredit(trx, input);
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
    return await transactionWithPages(db, async (trx, pages) => {
      await lockAppStoreOwner(trx, clerkUserId);
      const owner = await linkedAppStoreOwner(trx, transaction.originalTransactionId);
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
        last_signed_at: transaction.signedAt,
        created_at: now,
        updated_at: now,
      }).onConflict((oc) => oc.column('transaction_id').doNothing()).returning('transaction_id').executeTakeFirst();
      if (!recorded) throw new Refusal('already_processed');
      if (transaction.product.kind === 'credit') return { result: await applyCredit(trx, input), claimed };
      // Apple has charged for this plan. If another paid source keeps the owner,
      // undo only its effects: the purchase stays on record, refused, for support.
      await sql`SAVEPOINT app_store_plan`.execute(trx.executor);
      const pagesBefore = pages.length;
      try {
        return { result: await applySubscription(trx, input, claimed, freeOwner, pages), claimed };
      } catch (err: unknown) {
        if (!(err instanceof Refusal) || err.result !== 'billed_elsewhere') throw err;
        await sql`ROLLBACK TO SAVEPOINT app_store_plan`.execute(trx.executor);
        pages.length = pagesBefore;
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
