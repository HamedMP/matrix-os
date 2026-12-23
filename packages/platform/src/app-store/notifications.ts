import type { AiFundedPolicyRepository } from '../ai-funded-policy-repository.js';
import { loadRuntimeCatalog } from '../billing.js';
import type { PlatformDB } from '../db.js';
import { logEvent } from '../structured-log.js';
import {
  appStoreApiEnvironment,
  fetchAppleSubscriptionState,
  fetchAppleTransaction,
  type AppleSubscriptionState,
} from './apple-state.js';
import { hasAppStoreCreditGrant, restoreAppStoreCredit, reverseAppStoreCredit } from './credit-refunds.js';
import { grantAppStoreCredit } from './fulfillment.js';
import type { AppStorePurchaseOptions } from './route-helpers.js';
import { appStoreEnvironmentAllowed } from './sandbox.js';
import { findAppStoreTokenOwner, lockAppStoreOwner } from './store.js';
import {
  applyAppleSubscriptionState,
  fulfillAppStoreIntent,
  linkedAppStoreOwner,
  recordAppStoreSubscriptionTransaction,
} from './subscription-state.js';
import { transactionWithPages, type SupportPages } from './support-pages.js';
import type { AppStoreNotificationsTable } from './tables.js';
import { AppStorePurchaseError, type VerifiedAppStoreNotification, type VerifiedAppStoreTransaction } from './verifier.js';

/**
 * App Store Server Notifications V2 (spec 2796). A notification says that
 * something changed; what changed is read from Apple's API, so a late or lost
 * notification never leaves an older state behind. Each notification is
 * applied once (keyed by its UUID), under the owner's App Store lock, in one
 * Postgres transaction with its outcome. Apple calls run before it.
 */

export interface AppStoreNotificationContext {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  purchases: AppStorePurchaseOptions;
  credit?: Pick<AiFundedPolicyRepository, 'grantCreditInTransaction'>;
}

type Outcome = NonNullable<AppStoreNotificationsTable['outcome']>;
export type AppStoreNotificationResult = Outcome | 'duplicate';

/** Notification types that change a purchase; every other type is recorded only. */
const APPLIED_TYPES = new Set([
  'SUBSCRIBED', 'DID_RENEW', 'DID_FAIL_TO_RENEW', 'GRACE_PERIOD_EXPIRED', 'EXPIRED', 'DID_CHANGE_RENEWAL_STATUS',
  'DID_CHANGE_RENEWAL_PREF', 'OFFER_REDEEMED', 'RENEWAL_EXTENDED', 'REFUND', 'REFUND_REVERSED', 'REVOKE', 'ONE_TIME_CHARGE',
]);

interface Ids { originalTransactionId: string | null; transactionId: string | null }

/** The current state of the purchase a notification is about. */
type AppleState =
  | { kind: 'plan'; state: AppleSubscriptionState; announced: VerifiedAppStoreTransaction }
  | { kind: 'credit'; transaction: VerifiedAppStoreTransaction };

function notificationRow(notification: VerifiedAppStoreNotification, ids: Ids, receivedAt: Date) {
  return {
    notification_uuid: notification.notificationUuid,
    notification_type: notification.type,
    subtype: notification.subtype,
    original_transaction_id: ids.originalTransactionId,
    transaction_id: ids.transactionId,
    environment: notification.environment,
    signed_date: notification.signedAt,
    received_at: receivedAt,
  };
}

/** Stores a notification that changes nothing, once. */
async function record(ctx: AppStoreNotificationContext, notification: VerifiedAppStoreNotification, ids: Ids, outcome: Outcome) {
  const now = ctx.now();
  const stored = await ctx.db.executor.insertInto('app_store_notifications')
    .values({ ...notificationRow(notification, ids, now), processed_at: now, outcome })
    .onConflict((oc) => oc.column('notification_uuid').doNothing()).returning('notification_uuid').executeTakeFirst();
  return stored ? outcome : 'duplicate';
}

/**
 * Verifies and applies one signed notification. Throws `invalid_purchase`
 * for a payload Apple did not sign for this app, and `unavailable` when Apple
 * or Postgres cannot answer now (Apple delivers it again).
 */
export async function processAppStoreNotification(
  ctx: AppStoreNotificationContext,
  signedPayload: string,
): Promise<AppStoreNotificationResult> {
  await ctx.db.ready;
  const notification = await ctx.purchases.verifier.verifyNotification(signedPayload);
  const seen = await ctx.db.executor.selectFrom('app_store_notifications').select('processed_at')
    .where('notification_uuid', '=', notification.notificationUuid).executeTakeFirst();
  if (seen?.processed_at) return 'duplicate';
  const none: Ids = { originalTransactionId: null, transactionId: null };
  if (!APPLIED_TYPES.has(notification.type) || !notification.signedTransactionInfo) {
    return record(ctx, notification, none, 'recorded');
  }

  let announced: VerifiedAppStoreTransaction;
  try {
    announced = await ctx.purchases.verifier.verifyTransaction(notification.signedTransactionInfo);
  } catch (err: unknown) {
    if (err instanceof AppStorePurchaseError && err.code === 'invalid_purchase') return record(ctx, notification, none, 'refused');
    throw err;
  }
  const ids: Ids = { originalTransactionId: announced.originalTransactionId, transactionId: announced.transactionId };
  const environment = appStoreApiEnvironment(announced.environment);
  if (!environment || announced.environment !== notification.environment) return record(ctx, notification, ids, 'refused');

  let current: AppleState;
  try {
    if (announced.product.kind === 'plan') {
      const state = await fetchAppleSubscriptionState(ctx.purchases, environment, announced.originalTransactionId);
      if (!state) {
        logEvent('WARNING', 'app_store.subscription_unknown_to_apple', { originalTransactionId: announced.originalTransactionId });
        return record(ctx, notification, ids, 'refused');
      }
      current = { kind: 'plan', state, announced };
    } else {
      current = { kind: 'credit', transaction: await fetchAppleTransaction(ctx.purchases, environment, announced.transactionId) };
    }
  } catch (err: unknown) {
    if (err instanceof AppStorePurchaseError && err.code === 'invalid_purchase') return record(ctx, notification, ids, 'refused');
    throw err;
  }
  return applyNotification(ctx, notification, ids, current);
}

async function applyNotification(
  ctx: AppStoreNotificationContext,
  notification: VerifiedAppStoreNotification,
  ids: Ids,
  current: AppleState,
): Promise<AppStoreNotificationResult> {
  const now = ctx.now();
  const transaction = current.kind === 'plan' ? current.state.transaction : current.transaction;
  const token = transaction.appAccountToken ?? (current.kind === 'plan' ? current.announced.appAccountToken : null);
  return transactionWithPages(ctx.db, async (trx, pages) => {
    const inserted = await trx.executor.insertInto('app_store_notifications')
      .values({ ...notificationRow(notification, ids, now), processed_at: null, outcome: null })
      .onConflict((oc) => oc.column('notification_uuid').doNothing()).returning('notification_uuid').executeTakeFirst();
    if (!inserted) return 'duplicate';
    const outcome = await resolveAndApply(trx, ctx, notification, current, transaction, token, now, pages);
    await trx.executor.updateTable('app_store_notifications').set({ processed_at: now, outcome })
      .where('notification_uuid', '=', notification.notificationUuid).execute();
    return outcome;
  });
}

async function resolveAndApply(
  trx: PlatformDB,
  ctx: AppStoreNotificationContext,
  notification: VerifiedAppStoreNotification,
  current: AppleState,
  transaction: VerifiedAppStoreTransaction,
  token: string | null,
  now: Date,
  pages: SupportPages,
): Promise<Outcome> {
  const tokenOwner = token ? await findAppStoreTokenOwner(trx, token) : undefined;
  const link = await linkedAppStoreOwner(trx, transaction.originalTransactionId);
  // A deleted account's tombstone: Apple keeps notifying, nothing applies.
  if (link === null) return 'recorded';
  if (link !== undefined && tokenOwner !== undefined && link !== tokenOwner) {
    logEvent('ERROR', 'app_store.notification_owner_conflict', {
      clerkUserId: link, originalTransactionId: transaction.originalTransactionId, alert: 'support',
    });
    return 'refused';
  }
  const owner = link ?? tokenOwner;
  if (!owner) return 'unclaimed';
  await lockAppStoreOwner(trx, owner);
  // A claim may have committed between the read and the lock.
  const locked = await linkedAppStoreOwner(trx, transaction.originalTransactionId);
  if (locked !== undefined && locked !== owner) return locked === null ? 'recorded' : 'refused';
  if (!appStoreEnvironmentAllowed(notification.environment, owner, ctx.purchases.config.sandboxAllowlist)) return 'refused';

  if (current.kind === 'plan') {
    const result = await applyAppleSubscriptionState(trx, {
      clerkUserId: owner, state: current.state, runtimeCatalog: loadRuntimeCatalog(ctx.env), pages, now,
    });
    // A refund of an earlier renewal is recorded on its own row.
    if (result === 'applied' && current.announced.transactionId !== current.state.transaction.transactionId) {
      await recordAppStoreSubscriptionTransaction(trx, { clerkUserId: owner, transaction: current.announced, freeOwner: false, now });
    }
    // A newer state was stored first: this one was read and rightly changed nothing.
    return result === 'stale' ? 'applied' : result;
  }
  await applyCreditState(trx, ctx, owner, current.transaction, now);
  return 'applied';
}

/**
 * Grants a pack never granted (the app never posted it, or its first state was
 * already refunded), takes back a refunded one, and restores one whose refund
 * was reversed. An older state Apple signed never replaces a newer one: a
 * refund read before its reversal and stored after it would take the credit
 * back for good. The caller holds the owner's App Store lock.
 */
export async function applyCreditState(
  trx: PlatformDB,
  ctx: AppStoreNotificationContext,
  owner: string,
  transaction: VerifiedAppStoreTransaction,
  now: Date,
): Promise<void> {
  if (transaction.product.kind !== 'credit') throw new Error('app_store_product_kind');
  await trx.executor.insertInto('app_store_transactions').values({
    transaction_id: transaction.transactionId,
    original_transaction_id: transaction.originalTransactionId,
    clerk_user_id: owner,
    product_id: transaction.product.productId,
    kind: 'credit',
    credit_pack: transaction.product.pack,
    intent_id: null,
    purchase_date: transaction.purchasedAt,
    revocation_date: transaction.revokedAt,
    environment: transaction.environment,
    outcome: transaction.revokedAt ? 'revoked' : 'credited',
    last_signed_at: transaction.signedAt,
    created_at: now,
    updated_at: now,
  }).onConflict((oc) => oc.column('transaction_id').doNothing()).execute();
  const newest = await trx.executor.updateTable('app_store_transactions').set({ last_signed_at: transaction.signedAt })
    .where('transaction_id', '=', transaction.transactionId)
    .where((eb) => eb.or([eb('last_signed_at', 'is', null), eb('last_signed_at', '<=', transaction.signedAt)]))
    .returning('transaction_id').executeTakeFirst();
  if (!newest) {
    logEvent('INFO', 'app_store.credit_state_stale', { clerkUserId: owner, transactionId: transaction.transactionId });
    return;
  }
  if (transaction.revokedAt) {
    await reverseAppStoreCredit(trx, { transactionId: transaction.transactionId, revokedAt: transaction.revokedAt, now });
  } else if (!await hasAppStoreCreditGrant(trx, transaction.transactionId)) {
    await fulfillAppStoreIntent(trx, {
      clerkUserId: owner, productId: transaction.product.productId, transactionId: transaction.transactionId,
      purchasedAt: transaction.purchasedAt, now,
    });
    await grantAppStoreCredit(trx, { clerkUserId: owner, transaction, ...(ctx.credit ? { credit: ctx.credit } : {}), now });
    await trx.executor.updateTable('app_store_transactions').set({ outcome: 'credited', revocation_date: null, updated_at: now })
      .where('transaction_id', '=', transaction.transactionId).execute();
  } else {
    await restoreAppStoreCredit(trx, { transactionId: transaction.transactionId, now });
  }
}
