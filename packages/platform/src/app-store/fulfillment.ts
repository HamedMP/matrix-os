import { MATRIX_APP_STORE_RUNTIME_SLOT } from '@matrix-os/contracts';
import { sql } from 'kysely';
import type { AiFundedPolicyRepository } from '../ai-funded-policy-repository.js';
import type { RuntimeCatalog } from '../billing.js';
import { getActiveUserMachineByClerkId, type PlatformDB } from '../db.js';
import { ownerOnFreePlan } from '../free-tier/free-checkout-guard.js';
import { subscriptionStateFromTransaction } from './apple-state.js';
import { appStoreCreditEntryId } from './credit-refunds.js';
import { setAppStoreRegionOnce } from './region-choice.js';
import { reopenReplacedAppStoreIntent } from './intent-reservation.js';
import { findAppStoreTokenOwner, lockAppStoreOwner } from './store.js';
import {
  applyAppStoreEntitlement,
  fulfillAppStoreIntent,
  linkedAppStoreOwner,
  markRefusedChargeApplied,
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

/**
 * The answer, whether this call claimed a purchase that had no owner, and
 * whether Apple charged for something this account did not get (a free
 * computer, or another paid source keeps the owner): Restore reports those
 * apart, for support.
 */
export interface AppStoreFulfillmentOutcome {
  result: AppStoreFulfillment;
  claimed: boolean;
  notApplied: boolean;
}

/** Ends the database transaction with an answer; nothing it wrote is kept. */
class Refusal extends Error {
  constructor(readonly result: AppStoreFulfillment) {
    super(result);
    this.name = 'AppStoreFulfillmentRefusal';
  }
}

/**
 * Closes the intent a purchase was bought with when Apple charged and this
 * account could not take it: that purchase has arrived, so the intent holds
 * nothing any more, and the app drops it too. When it was the outstanding
 * one, an intent it replaced whose purchase can still arrive holds the place
 * again, as when the app gives one back.
 */
async function closeChargedIntent(trx: PlatformDB, input: AppStoreFulfillmentInput): Promise<void> {
  if (!input.intentId) return;
  const intent = await trx.executor.selectFrom('app_store_purchase_intents').select(['status', 'replaces_intent_id'])
    .where('intent_id', '=', input.intentId).where('clerk_user_id', '=', input.clerkUserId).where('kind', '=', 'plan')
    .executeTakeFirst();
  if (intent?.status !== 'open' && intent?.status !== 'replaced') return;
  await trx.executor.updateTable('app_store_purchase_intents').set({ status: 'refused' })
    .where('intent_id', '=', input.intentId).execute();
  if (intent.status === 'open') {
    await reopenReplacedAppStoreIntent(trx, { clerkUserId: input.clerkUserId, replaced: intent.replaces_intent_id, now: input.now });
  }
}

/** Refusals of a purchase Apple charged that this account cannot take. */
const CHARGED_REFUSALS: ReadonlySet<AppStoreFulfillment> = new Set(['linked_to_another_account', 'invalid_purchase', 'billed_elsewhere']);

/** Marks the intent the app named fulfilled; its region (if any) is where the computer goes. */
function fulfillIntent(trx: PlatformDB, input: AppStoreFulfillmentInput): Promise<string | null> {
  if (!input.intentId) return Promise.resolve(null);
  return fulfillAppStoreIntent(trx, {
    clerkUserId: input.clerkUserId, productId: input.transaction.product.productId,
    transactionId: input.transaction.transactionId, purchasedAt: input.transaction.purchasedAt,
    intentId: input.intentId, now: input.now,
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
  trx: PlatformDB, input: AppStoreFulfillmentInput, claimed: boolean, freeOwner: boolean, pages: SupportPages, pageSupport: boolean,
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
    clerkUserId, subscription: stored, runtimeCatalog: input.runtimeCatalog, freeOwner, pages, pageSupport, now,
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

/**
 * Applies a plan Apple charged for. If another paid source keeps the owner,
 * only its effects are undone: the purchase stays on record, refused, for
 * support. `pageSupport` is false for a charge refused before.
 */
async function applyPlan(trx: PlatformDB, input: AppStoreFulfillmentInput, options: {
  claimed: boolean; freeOwner: boolean; pages: SupportPages; pageSupport: boolean;
}): Promise<AppStoreFulfillment> {
  const { pages } = options;
  await sql`SAVEPOINT app_store_plan`.execute(trx.executor);
  const pagesBefore = pages.length;
  try {
    return await applySubscription(trx, input, options.claimed, options.freeOwner, pages, options.pageSupport);
  } catch (err: unknown) {
    if (!(err instanceof Refusal) || err.result !== 'billed_elsewhere') throw err;
    await sql`ROLLBACK TO SAVEPOINT app_store_plan`.execute(trx.executor);
    pages.length = pagesBefore;
    await trx.executor.updateTable('app_store_transactions').set({ outcome: 'refused', updated_at: input.now })
      .where('transaction_id', '=', input.transaction.transactionId).execute();
    await closeChargedIntent(trx, input);
    return 'billed_elsewhere';
  }
}

/**
 * A transaction already on record, delivered again (StoreKit until the app
 * finishes it, Restore, or the app after Apple's notification).
 *
 * - Applied, refunded, or a credit pack: done, so the app can finish it. When
 *   the app names its intent and Apple's notification recorded the purchase
 *   first without a region, that intent's region is set now.
 * - Refused (Apple charged, this account could not take it): checked again,
 *   because the reason may be gone (the free computer was removed). If it now
 *   applies, it is recorded as applied; if not, the answer is the one given
 *   the first time, so the app keeps it unfinished and shows support. Support
 *   was paged when it was refused, not on every delivery.
 */
async function fulfillRecorded(
  trx: PlatformDB, input: AppStoreFulfillmentInput, outcome: string, pages: SupportPages,
): Promise<AppStoreFulfillmentOutcome> {
  const { clerkUserId, transaction, now } = input;
  if (outcome !== 'refused' || transaction.product.kind !== 'plan') {
    if (transaction.product.kind === 'plan' && input.intentId) await adoptNamedIntentRegion(trx, input, pages);
    return { result: 'already_processed', claimed: false, notApplied: false };
  }
  const freeOwner = await ownerOnFreePlan(trx, clerkUserId);
  const result = await applyPlan(trx, input, { claimed: false, freeOwner, pages, pageSupport: false });
  if (transaction.revokedAt) {
    // Refunded since (support settles a charge we could not apply that way): nothing is owed any more.
    await trx.executor.updateTable('app_store_transactions')
      .set({ outcome: 'revoked', revocation_date: transaction.revokedAt, updated_at: now })
      .where('transaction_id', '=', transaction.transactionId).execute();
    return { result: 'already_processed', claimed: false, notApplied: false };
  }
  if (result === 'active') {
    await markRefusedChargeApplied(trx, transaction.transactionId, now);
    return { result, claimed: false, notApplied: false };
  }
  return { result: freeOwner ? 'pending' : 'billed_elsewhere', claimed: false, notApplied: true };
}

/** The intent the app names can still place a computer Apple's notification left without a region. */
async function adoptNamedIntentRegion(trx: PlatformDB, input: AppStoreFulfillmentInput, pages: SupportPages): Promise<void> {
  const regionSlug = await fulfillIntent(trx, input);
  if (!regionSlug) return;
  await setAppStoreRegionOnce(trx, {
    clerkUserId: input.clerkUserId, regionSlug, originalTransactionId: input.transaction.originalTransactionId,
    runtimeCatalog: input.runtimeCatalog, pages, now: input.now,
  });
}

/**
 * Fulfills one transaction; see `AppStoreFulfillmentOutcome`. A refusal undoes
 * everything the attempt wrote, except that a charged purchase the app sent
 * with its intent closes that intent (`closeChargedIntent`).
 */
export async function fulfillAppStoreTransaction(
  db: PlatformDB,
  input: AppStoreFulfillmentInput,
): Promise<AppStoreFulfillmentOutcome> {
  const { clerkUserId } = input;
  return transactionWithPages(db, async (trx, pages): Promise<AppStoreFulfillmentOutcome> => {
    await lockAppStoreOwner(trx, clerkUserId);
    await sql`SAVEPOINT app_store_fulfillment`.execute(trx.executor);
    try {
      return await fulfillLocked(trx, input, pages);
    } catch (err: unknown) {
      if (!(err instanceof Refusal)) throw err;
      await sql`ROLLBACK TO SAVEPOINT app_store_fulfillment`.execute(trx.executor);
      pages.length = 0;
      if (CHARGED_REFUSALS.has(err.result)) await closeChargedIntent(trx, input);
      return { result: err.result, claimed: false, notApplied: false };
    }
  });
}

async function fulfillLocked(trx: PlatformDB, input: AppStoreFulfillmentInput, pages: SupportPages): Promise<AppStoreFulfillmentOutcome> {
  const { clerkUserId, transaction, now } = input;
  if (transaction.appAccountToken) {
    const tokenOwner = await findAppStoreTokenOwner(trx, transaction.appAccountToken);
    if (!tokenOwner) throw new Refusal('invalid_purchase');
    if (tokenOwner !== clerkUserId) throw new Refusal('linked_to_another_account');
  }
  const owner = await linkedAppStoreOwner(trx, transaction.originalTransactionId);
  if (owner !== undefined && owner !== clerkUserId) throw new Refusal('linked_to_another_account');
  const claimed = !transaction.appAccountToken && owner === undefined;
  // Only the owner's answer to the app's question links a purchase that has no account yet.
  if (claimed && !input.claim) throw new Refusal('unclaimed');
  const recorded = await trx.executor.selectFrom('app_store_transactions').select('outcome')
    .where('transaction_id', '=', transaction.transactionId).executeTakeFirst();
  if (recorded) return fulfillRecorded(trx, input, recorded.outcome, pages);
  const freeOwner = transaction.product.kind === 'plan' && await ownerOnFreePlan(trx, clerkUserId);
  // Two accounts can claim one purchase that has no account at once, each under
  // its own lock: the first records it, and the other is told whose it is.
  const inserted = await trx.executor.insertInto('app_store_transactions').values({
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
  if (!inserted) {
    const first = await trx.executor.selectFrom('app_store_transactions').select(['clerk_user_id', 'outcome'])
      .where('transaction_id', '=', transaction.transactionId).executeTakeFirstOrThrow();
    if (first.clerk_user_id !== clerkUserId) throw new Refusal('linked_to_another_account');
    return fulfillRecorded(trx, input, first.outcome, pages);
  }
  if (transaction.product.kind === 'credit') return { result: await applyCredit(trx, input), claimed, notApplied: false };
  const result = await applyPlan(trx, input, { claimed, freeOwner, pages, pageSupport: true });
  return { result, claimed, notApplied: result === 'pending' || result === 'billed_elsewhere' };
}
