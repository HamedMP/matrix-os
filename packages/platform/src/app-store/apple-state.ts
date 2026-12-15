import { errorNameOf, logEvent } from '../structured-log.js';
import type { AppStoreApiEnvironment } from './api-client.js';
import type { AppStorePurchaseOptions } from './route-helpers.js';
import type { AppStoreEnvironment, AppStoreSubscriptionStatus } from './tables.js';
import { AppStorePurchaseError, type VerifiedAppStoreTransaction } from './verifier.js';

/**
 * The current state Apple holds for a purchase (spec 2796). Every
 * notification and claim fetches it rather than trusting the notification's
 * own payload, so late or missed notifications never leave a stale state.
 */

const STATUS_BY_CODE: Record<number, AppStoreSubscriptionStatus> = {
  1: 'active',
  2: 'expired',
  3: 'billing_retry',
  4: 'grace_period',
  5: 'revoked',
};

export interface AppleSubscriptionState {
  transaction: VerifiedAppStoreTransaction;
  status: AppStoreSubscriptionStatus;
  /** null when unknown (a state built from a transaction alone): the stored value is kept. */
  autoRenew: boolean | null;
  renewalProductId: string | null;
  graceExpiresAt: Date | null;
  signedAt: Date;
}

/** Only Production and Sandbox have an App Store Server API. */
export function appStoreApiEnvironment(environment: AppStoreEnvironment): AppStoreApiEnvironment | null {
  return environment === 'Production' || environment === 'Sandbox' ? environment : null;
}

/** The state a transaction alone implies, for the app's own posts. */
export function subscriptionStateFromTransaction(transaction: VerifiedAppStoreTransaction, now: Date): AppleSubscriptionState {
  return {
    transaction,
    status: transaction.revokedAt ? 'revoked' : transaction.expiresAt && transaction.expiresAt > now ? 'active' : 'expired',
    autoRenew: null,
    renewalProductId: null,
    graceExpiresAt: null,
    signedAt: transaction.signedAt,
  };
}

async function callApple<T>(call: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err: unknown) {
    if (err instanceof AppStorePurchaseError) throw err;
    logEvent('WARNING', 'app_store.api_call_failed', { call, errorName: errorNameOf(err) });
    throw new AppStorePurchaseError('unavailable', 'app_store_api_failed');
  }
}

/** Get All Subscription Statuses for one subscription, verified; null when Apple has none. */
export async function fetchAppleSubscriptionState(
  purchases: AppStorePurchaseOptions,
  environment: AppStoreApiEnvironment,
  originalTransactionId: string,
): Promise<AppleSubscriptionState | null> {
  const entries = await callApple('subscription_statuses',
    () => purchases.apiClient.getAllSubscriptionStatuses({ environment, originalTransactionId }));
  const entry = entries.find((candidate) => candidate.originalTransactionId === originalTransactionId);
  if (!entry) return null;
  const transaction = await purchases.verifier.verifyTransaction(entry.signedTransactionInfo);
  const renewal = await purchases.verifier.verifyRenewalInfo(entry.signedRenewalInfo);
  const status = STATUS_BY_CODE[entry.status];
  if (
    transaction.originalTransactionId !== originalTransactionId || renewal.originalTransactionId !== originalTransactionId
    || transaction.environment !== environment || renewal.environment !== environment
    || transaction.product.kind !== 'plan' || !status
  ) {
    logEvent('WARNING', 'app_store.subscription_state_refused', { originalTransactionId });
    throw new AppStorePurchaseError('invalid_purchase');
  }
  return {
    transaction,
    status,
    autoRenew: renewal.autoRenew,
    renewalProductId: renewal.renewalProductId,
    graceExpiresAt: status === 'grace_period' ? renewal.graceExpiresAt : null,
    signedAt: new Date(Math.max(transaction.signedAt.getTime(), renewal.signedAt.getTime())),
  };
}

/** Get Transaction Info, verified: a credit pack as Apple holds it now (revoked after a refund). */
export async function fetchAppleTransaction(
  purchases: AppStorePurchaseOptions,
  environment: AppStoreApiEnvironment,
  transactionId: string,
): Promise<VerifiedAppStoreTransaction> {
  const signed = await callApple('transaction_info', () => purchases.apiClient.getTransactionInfo({ environment, transactionId }));
  const transaction = await purchases.verifier.verifyTransaction(signed);
  if (transaction.transactionId !== transactionId || transaction.environment !== environment) {
    logEvent('WARNING', 'app_store.transaction_state_refused', { transactionId });
    throw new AppStorePurchaseError('invalid_purchase');
  }
  return transaction;
}
