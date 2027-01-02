import { sql } from 'kysely';
import {
  DEFAULT_BILLING_PLAN_DEFINITIONS,
  getRuntimeAccessDecision,
  parseBillingEntitlementRecord,
  type BillingEntitlement,
  type RuntimeCatalog,
} from '../billing.js';
import { getBillingEntitlement, upsertBillingEntitlement, type PlatformDB } from '../db.js';
import { ownerOnFreePlan } from '../free-tier/free-checkout-guard.js';
import { logEvent } from '../structured-log.js';
import type { AppleSubscriptionState } from './apple-state.js';
import { LIVE_PAID_STATUSES } from './entitlement-source.js';
import { appStorePlanServerType } from './plans-for-sale.js';
import { syncAppStoreComputer } from './runtime-actions.js';
import type { SupportPages } from './support-pages.js';
import { takeOverStripeComputer } from './takeover.js';
import type { AppStoreEnvironment, AppStoreSubscriptionStatus } from './tables.js';
import { AppStorePurchaseError, type VerifiedAppStoreTransaction } from './verifier.js';

/**
 * One App Store subscription's stored state and the entitlement it grants
 * (spec 2796). Shared by the app's own posts, Restore, notifications and the
 * reconciler; every caller holds the owner's App Store lock.
 */

export interface StoredAppStoreSubscription {
  original_transaction_id: string;
  clerk_user_id: string | null;
  plan_slug: string;
  status: AppStoreSubscriptionStatus;
  expires_at: Date | null;
  grace_expires_at: Date | null;
  environment: AppStoreEnvironment;
  /** Where the computer is built; null until the owner chose (builds.ts). */
  region_slug: string | null;
}

/** The owner an Apple purchase is linked to: undefined when none, null for a deleted account's tombstone. */
export async function linkedAppStoreOwner(trx: PlatformDB, originalTransactionId: string): Promise<string | null | undefined> {
  const subscription = await trx.executor.selectFrom('app_store_subscriptions').select('clerk_user_id')
    .where('original_transaction_id', '=', originalTransactionId).executeTakeFirst();
  if (subscription) return subscription.clerk_user_id;
  const transaction = await trx.executor.selectFrom('app_store_transactions').select('clerk_user_id')
    .where('original_transaction_id', '=', originalTransactionId).limit(1).executeTakeFirst();
  return transaction ? transaction.clerk_user_id : undefined;
}

/** Apple's purchase date and our clock can disagree by this much; an intent opened within it still counts. */
const INTENT_CLOCK_SKEW_MS = 5 * 60 * 1000;
/** Past this many candidate intents a region is in doubt anyway. */
const MAX_CANDIDATE_INTENTS = 50;

/**
 * The intent a purchase answers, and its region (where the computer goes).
 *
 * - Named by the app: that intent, when this owner opened it for this
 *   product and no other purchase used it, in any state: a deferred purchase
 *   can arrive after its intent was replaced, released or expired.
 * - Unnamed (a notification can arrive before the app posts the purchase):
 *   every plan intent for this owner and product that could have made it,
 *   opened by Apple's purchase date in any state, except those another
 *   purchase used. Their region counts only when they all agree; otherwise
 *   none is taken and the region step asks. The intent is marked only when
 *   it is the only one.
 */
export async function fulfillAppStoreIntent(trx: PlatformDB, input: {
  clerkUserId: string;
  productId: string;
  transactionId: string;
  purchasedAt: Date;
  intentId?: string;
  now: Date;
}): Promise<string | null> {
  if (input.intentId) return markIntentFulfilled(trx, input, input.intentId);
  const candidates = await trx.executor.selectFrom('app_store_purchase_intents').select(['intent_id', 'region_slug'])
    .where('clerk_user_id', '=', input.clerkUserId).where('product_id', '=', input.productId)
    .where('created_at', '<=', new Date(input.purchasedAt.getTime() + INTENT_CLOCK_SKEW_MS))
    .where((eb) => eb.or([eb('transaction_id', 'is', null), eb('transaction_id', '=', input.transactionId)]))
    .limit(MAX_CANDIDATE_INTENTS + 1).execute();
  if (candidates.length === 0 || candidates.length > MAX_CANDIDATE_INTENTS) return null;
  if (candidates.length === 1) return markIntentFulfilled(trx, input, candidates[0]!.intent_id);
  const regions = new Set(candidates.map((candidate) => candidate.region_slug));
  return regions.size === 1 ? candidates[0]!.region_slug : null;
}

async function markIntentFulfilled(trx: PlatformDB, input: {
  clerkUserId: string; productId: string; transactionId: string; now: Date;
}, intentId: string): Promise<string | null> {
  const intent = await trx.executor.updateTable('app_store_purchase_intents')
    .set({
      status: 'fulfilled',
      transaction_id: input.transactionId,
      fulfilled_at: sql<Date>`coalesce(fulfilled_at, ${input.now})`,
    })
    .where('intent_id', '=', intentId).where('clerk_user_id', '=', input.clerkUserId)
    .where('product_id', '=', input.productId)
    .where((eb) => eb.or([eb('transaction_id', 'is', null), eb('transaction_id', '=', input.transactionId)]))
    .returning('region_slug').executeTakeFirst();
  return intent?.region_slug ?? null;
}

/**
 * Upserts the subscription for its owner. State is ordered by the period it
 * covers (`expires_at`, then the purchase date), never by Apple's signing
 * time, because Apple signs old transactions again when it redelivers,
 * restores or looks them up.
 *
 * - `app`: a transaction the app posted only moves the state forward. It
 *   never lowers the period, and ends access only by its own refund; a later
 *   period that has already run out moves the period on but keeps the status.
 * - `apple`: the state Apple holds (notifications, claims, the reconciler)
 *   also applies at the same period when Apple signed it later, and can end
 *   access (expiry, grace, billing retry, refund and its reversal).
 *
 * The plan follows the latest transaction (an upgrade applies at once), and a
 * downgrade waits in `renewal_product_id`. A newer transaction the app posts
 * uses up that wait (an upgrade replaces it, a renewal applied it), so it is
 * cleared until Apple names the next plan again.
 */
export async function storeAppStoreSubscription(trx: PlatformDB, input: {
  clerkUserId: string;
  state: AppleSubscriptionState;
  from: 'app' | 'apple';
  regionSlug: string | null;
  claimedBy: 'purchase' | 'restore';
  now: Date;
}): Promise<StoredAppStoreSubscription & { applied: boolean }> {
  const { state, now } = input;
  const { transaction } = state;
  if (transaction.product.kind !== 'plan' || !transaction.expiresAt) throw new Error('app_store_product_kind');
  const fromApp = input.from === 'app';
  const renewalKnown = state.autoRenew !== null;
  const renewalProductId = state.renewalProductId && state.renewalProductId !== transaction.product.productId
    ? state.renewalProductId : null;
  const storedPeriod = sql`(coalesce(app_store_subscriptions.expires_at, '-infinity'::timestamptz),
    coalesce(app_store_subscriptions.purchased_at, '-infinity'::timestamptz))`;
  const newPeriod = sql`(excluded.expires_at, excluded.purchased_at)`;
  const applied = await trx.executor.insertInto('app_store_subscriptions').values({
    original_transaction_id: transaction.originalTransactionId,
    clerk_user_id: input.clerkUserId,
    product_id: transaction.product.productId,
    plan_slug: transaction.product.planSlug,
    renewal_product_id: renewalProductId,
    status: state.status,
    expires_at: transaction.expiresAt,
    purchased_at: transaction.purchasedAt,
    grace_expires_at: state.graceExpiresAt,
    auto_renew: state.autoRenew ?? true,
    environment: transaction.environment,
    region_slug: input.regionSlug,
    claimed_by: input.claimedBy,
    last_signed_at: state.signedAt,
    created_at: now,
    updated_at: now,
  }).onConflict((oc) => oc.column('original_transaction_id').doUpdateSet((eb) => ({
    product_id: eb.ref('excluded.product_id'),
    plan_slug: eb.ref('excluded.plan_slug'),
    status: fromApp
      ? sql<AppStoreSubscriptionStatus>`CASE WHEN excluded.status = 'expired'
        THEN app_store_subscriptions.status ELSE excluded.status END`
      : eb.ref('excluded.status'),
    expires_at: eb.ref('excluded.expires_at'),
    purchased_at: eb.ref('excluded.purchased_at'),
    grace_expires_at: fromApp
      ? sql<Date | null>`CASE WHEN excluded.status = 'expired'
        THEN app_store_subscriptions.grace_expires_at ELSE NULL END`
      : eb.ref('excluded.grace_expires_at'),
    ...(renewalKnown ? {
      auto_renew: eb.ref('excluded.auto_renew'),
    } : {}),
    renewal_product_id: eb.ref('excluded.renewal_product_id'),
    environment: eb.ref('excluded.environment'),
    region_slug: sql<string | null>`coalesce(app_store_subscriptions.region_slug, excluded.region_slug)`,
    last_signed_at: sql<Date>`greatest(app_store_subscriptions.last_signed_at, excluded.last_signed_at)`,
    revision: sql<number>`app_store_subscriptions.revision + 1`,
    updated_at: eb.ref('excluded.updated_at'),
  })).where((eb) => eb.and([
    eb('app_store_subscriptions.clerk_user_id', '=', eb.ref('excluded.clerk_user_id')),
    fromApp
      ? sql<boolean>`(${storedPeriod} < ${newPeriod}
        OR (${storedPeriod} = ${newPeriod} AND excluded.status = 'revoked' AND app_store_subscriptions.status <> 'revoked'))`
      : sql<boolean>`(${storedPeriod} < ${newPeriod}
        OR (${storedPeriod} = ${newPeriod} AND app_store_subscriptions.last_signed_at <= excluded.last_signed_at))`,
  ]))).returning('original_transaction_id').executeTakeFirst();
  const stored = await trx.executor.selectFrom('app_store_subscriptions')
    .select(['original_transaction_id', 'clerk_user_id', 'plan_slug', 'status', 'expires_at', 'grace_expires_at', 'environment', 'region_slug'])
    .where('original_transaction_id', '=', transaction.originalTransactionId).executeTakeFirstOrThrow();
  return { ...stored, applied: Boolean(applied) };
}

/** Records a renewal (or the first purchase) once; a refund or its reversal updates the row. */
export async function recordAppStoreSubscriptionTransaction(trx: PlatformDB, input: {
  clerkUserId: string;
  transaction: VerifiedAppStoreTransaction;
  freeOwner: boolean;
  now: Date;
}): Promise<{ firstSeen: boolean }> {
  const { transaction, now } = input;
  const row = await trx.executor.insertInto('app_store_transactions').values({
    transaction_id: transaction.transactionId,
    original_transaction_id: transaction.originalTransactionId,
    clerk_user_id: input.clerkUserId,
    product_id: transaction.product.productId,
    kind: 'subscription',
    credit_pack: null,
    intent_id: null,
    purchase_date: transaction.purchasedAt,
    revocation_date: transaction.revokedAt,
    environment: transaction.environment,
    outcome: transaction.revokedAt ? 'revoked' : input.freeOwner ? 'refused' : 'fulfilled',
    last_signed_at: transaction.signedAt,
    created_at: now,
    updated_at: now,
  }).onConflict((oc) => oc.column('transaction_id').doUpdateSet((eb) => ({
    revocation_date: eb.ref('excluded.revocation_date'),
    outcome: sql<'fulfilled' | 'revoked'>`CASE WHEN app_store_transactions.outcome IN ('fulfilled', 'revoked')
      THEN excluded.outcome ELSE app_store_transactions.outcome END`,
    last_signed_at: eb.ref('excluded.last_signed_at'),
    updated_at: eb.ref('excluded.updated_at'),
  })).where((eb) => eb.and([
    eb('app_store_transactions.clerk_user_id', '=', input.clerkUserId),
    // An older signed state never replaces a newer one (it could undo a refund).
    eb.or([eb('app_store_transactions.last_signed_at', 'is', null),
      eb('app_store_transactions.last_signed_at', '<=', eb.ref('excluded.last_signed_at'))]),
  ]))).returning(sql<boolean>`xmax = 0`.as('inserted')).executeTakeFirst();
  return { firstSeen: row?.inserted === true };
}

/**
 * Sets where the subscription's computer is built, once: a region already
 * chosen stands. Returns the region the subscription now has.
 */
export async function chooseAppStoreRegion(
  trx: PlatformDB,
  subscription: Pick<StoredAppStoreSubscription, 'original_transaction_id'>,
  regionSlug: string,
): Promise<{ region_slug: string | null }> {
  const row = await trx.executor.updateTable('app_store_subscriptions')
    .set({ region_slug: sql<string>`coalesce(region_slug, ${regionSlug})` })
    .where('original_transaction_id', '=', subscription.original_transaction_id)
    .returning('region_slug').executeTakeFirst();
  return { region_slug: row?.region_slug ?? null };
}

export function deriveAppStoreEntitlement(
  clerkUserId: string,
  subscription: StoredAppStoreSubscription,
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
    // The size sold in the region the computer is built in; none until the owner chose one.
    defaultServerType: appStorePlanServerType(runtimeCatalog, plan.slug, subscription.region_slug) ?? '',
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

export type AppStoreEntitlementResult = 'active' | 'pending' | 'already_processed' | 'billed_elsewhere';

/**
 * Writes the entitlement the stored subscription grants. The entitlement
 * guard decides which paid source bills the owner; this reads back what it
 * kept. A Stripe plan that still bills the owner (its status is live, even
 * when its payment failed and it grants no access) is taken over
 * (takeover.ts) by a Production purchase only: a sandbox purchase is test
 * data and never cancels or refunds a real Stripe plan. Another App Store
 * subscription keeps the owner. A free computer is never switched here until
 * free-to-paid upgrade ships (ENG-606): support is paged instead.
 */
export async function applyAppStoreEntitlement(trx: PlatformDB, input: {
  clerkUserId: string;
  subscription: StoredAppStoreSubscription;
  runtimeCatalog: RuntimeCatalog;
  freeOwner: boolean;
  /** Support pages for the caller to log after commit (`transactionWithPages`). */
  pages: SupportPages;
  /** False for a charge already refused: support was paged when it was, not on every redelivery. */
  pageSupport?: boolean;
  now: Date;
}): Promise<AppStoreEntitlementResult> {
  const { clerkUserId, subscription, now } = input;
  const pageSupport = input.pageSupport ?? true;
  const entitlement = deriveAppStoreEntitlement(clerkUserId, subscription, input.runtimeCatalog, now);
  const grantsAccess = getRuntimeAccessDecision(entitlement, now).runtimeProxyAllowed;
  if (input.freeOwner) {
    if (!grantsAccess) return 'already_processed';
    if (pageSupport) logEvent('ERROR', 'app_store.free_owner_subscribed', { clerkUserId, alert: 'support' });
    return 'pending';
  }
  // The App Store plan before this write: a replayed state finds it already moved, so a change pages once.
  const before = parseBillingEntitlementRecord(await getBillingEntitlement(trx, clerkUserId));
  await upsertBillingEntitlement(trx, entitlement);
  const written = parseBillingEntitlementRecord(await getBillingEntitlement(trx, clerkUserId));
  if (written?.source === 'app_store' && written.appStoreOriginalTransactionId === subscription.original_transaction_id) {
    await syncAppStoreComputer(trx, {
      clerkUserId, originalTransactionId: subscription.original_transaction_id, grantsAccess, now,
      ...(before?.source === 'app_store' && before.planSlug !== written.planSlug
        ? { planChange: { fromPlanSlug: before.planSlug, toPlanSlug: written.planSlug, runtimeCatalog: input.runtimeCatalog, pages: input.pages } }
        : {}),
    });
    return grantsAccess ? 'active' : 'already_processed';
  }
  // An ended subscription only ever updates its own entitlement.
  if (!grantsAccess) return 'already_processed';
  if (written && (LIVE_PAID_STATUSES as readonly string[]).includes(written.status)) {
    if (written.source === 'stripe' && subscription.environment !== 'Production') {
      logEvent('WARNING', 'app_store.sandbox_takeover_refused', { clerkUserId, originalTransactionId: subscription.original_transaction_id });
      return 'billed_elsewhere';
    }
    // Stripe ran this computer first; Apple's charge cannot be refused, so the App Store takes it over.
    if (written.source === 'stripe' && await takeOverStripeComputer(trx, {
      clerkUserId, entitlement, stored: written, runtimeCatalog: input.runtimeCatalog, now,
    })) return 'active';
    if (pageSupport) {
      logEvent('ERROR', 'app_store.paid_source_conflict', {
        clerkUserId, source: written.source, originalTransactionId: subscription.original_transaction_id, alert: 'support',
      });
    }
    return 'billed_elsewhere';
  }
  throw new AppStorePurchaseError('unavailable', 'app_store_entitlement_not_written');
}

/**
 * Applies the state Apple holds to the owner's subscription and entitlement:
 * the shared step of notifications, claims and the reconciler. `refused`
 * means the row belongs to someone else, or another paid source keeps the
 * owner (support is paged); `stale` means a newer state was already stored,
 * so the intent and the transaction are left alone.
 */
export async function applyAppleSubscriptionState(trx: PlatformDB, input: {
  clerkUserId: string;
  state: AppleSubscriptionState;
  runtimeCatalog: RuntimeCatalog;
  /** Support pages for the caller to log after commit (`transactionWithPages`). */
  pages: SupportPages;
  now: Date;
}): Promise<'applied' | 'stale' | 'refused'> {
  const { clerkUserId, state, now } = input;
  const { transaction } = state;
  const freeOwner = await ownerOnFreePlan(trx, clerkUserId);
  // A charge refused before was paged then: Apple announces the same state again and again.
  const before = await trx.executor.selectFrom('app_store_transactions').select('outcome')
    .where('transaction_id', '=', transaction.transactionId).executeTakeFirst();
  let subscription = await storeAppStoreSubscription(trx, {
    clerkUserId, state, from: 'apple', regionSlug: null, claimedBy: 'purchase', now,
  });
  if (subscription.clerk_user_id !== clerkUserId) return 'refused';
  // Only a newer state changes the transaction, and only a transaction seen
  // for the first time fulfills the owner's open intent: Apple signs its
  // answers afresh, so an old purchase must not take an intent opened since.
  if (subscription.applied) {
    const { firstSeen } = await recordAppStoreSubscriptionTransaction(trx, { clerkUserId, transaction, freeOwner, now });
    const regionSlug = firstSeen ? await fulfillAppStoreIntent(trx, {
      clerkUserId, productId: transaction.product.productId, transactionId: transaction.transactionId,
      purchasedAt: transaction.purchasedAt, now,
    }) : null;
    if (regionSlug) subscription = { ...subscription, ...await chooseAppStoreRegion(trx, subscription, regionSlug) };
  }
  const result = await applyAppStoreEntitlement(trx, {
    clerkUserId, subscription, runtimeCatalog: input.runtimeCatalog, freeOwner, pages: input.pages,
    pageSupport: before?.outcome !== 'refused', now,
  });
  // A charge refused before (a free computer, another paid source) runs the computer now.
  if (result === 'active') await markRefusedChargeApplied(trx, transaction.transactionId, now);
  if (result !== 'billed_elsewhere') return subscription.applied ? 'applied' : 'stale';
  // Apple charged for a plan that does not run the computer: on record as refused, for support.
  await trx.executor.updateTable('app_store_transactions').set({ outcome: 'refused', updated_at: now })
    .where('transaction_id', '=', state.transaction.transactionId).where('outcome', '=', 'fulfilled').execute();
  return 'refused';
}

/** Records a charge refused earlier as applied, once its plan runs the computer. A refund stays a refund. */
export async function markRefusedChargeApplied(trx: PlatformDB, transactionId: string, now: Date): Promise<void> {
  await trx.executor.updateTable('app_store_transactions').set({ outcome: 'fulfilled', updated_at: now })
    .where('transaction_id', '=', transactionId).where('outcome', '=', 'refused')
    .where('revocation_date', 'is', null).execute();
}
