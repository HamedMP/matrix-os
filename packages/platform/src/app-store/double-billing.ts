import { MATRIX_APP_STORE_RUNTIME_SLOT } from '@matrix-os/contracts';
import type { Context, MiddlewareHandler } from 'hono';
import { parseBillingEntitlementRecord } from '../billing.js';
import { getActiveCheckoutAttempt, getBillingEntitlement, getBillingSubscription, type PlatformDB } from '../db.js';
import { logEvent } from '../structured-log.js';
import { LIVE_PAID_STATUSES } from './entitlement-source.js';

/**
 * One paid source at a time (spec 2796 double-billing guards). Each check
 * reads the stored rows; neither side ever calls the other's provider. A
 * source bills the owner while its status is in LIVE_PAID_STATUSES, whether
 * or not it grants access now: Apple and Stripe both keep collecting during
 * billing retry. The entitlement guard (entitlement-source.ts) and the
 * takeover use the same rule.
 */

/** A Stripe subscription that is active, trialing or past due, or an open Stripe checkout. */
export async function stripeBillsOwner(db: PlatformDB, clerkUserId: string, now: Date): Promise<boolean> {
  const subscription = await getBillingSubscription(db, clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT, now.toISOString());
  if (subscription && (LIVE_PAID_STATUSES as readonly string[]).includes(subscription.status)) return true;
  return (await getActiveCheckoutAttempt(db, clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT)) !== undefined;
}

/** The App Store plan that bills the owner, named by its original transaction; null when none does. */
export async function liveAppStorePlan(db: PlatformDB, clerkUserId: string): Promise<{ originalTransactionId: string | null } | null> {
  const stored = await getBillingEntitlement(db, clerkUserId);
  if (stored?.source !== 'app_store') return null;
  const entitlement = parseBillingEntitlementRecord(stored);
  if (!entitlement || !(LIVE_PAID_STATUSES as readonly string[]).includes(entitlement.status)) return null;
  return { originalTransactionId: entitlement.appStoreOriginalTransactionId ?? null };
}

/** The stored entitlement is an App Store plan that bills the owner. */
export async function appStoreBillsOwner(db: PlatformDB, clerkUserId: string): Promise<boolean> {
  return await liveAppStorePlan(db, clerkUserId) !== null;
}

export const BILLED_BY_APP_STORE_RESPONSE = { error: 'Billing is managed by the App Store', code: 'billed_by_app_store' } as const;
export const APP_STORE_TEST_ACCOUNT_RESPONSE = { error: 'Billing unavailable', code: 'unavailable' } as const;

/**
 * Why web checkout or the portal must refuse this owner, if it must: they pay
 * through the App Store, or theirs is a sandbox test account.
 */
export async function appStoreRefusesStripe(
  db: PlatformDB,
  clerkUserId: string,
  sandboxAllowlist: ReadonlySet<string> | undefined,
): Promise<typeof BILLED_BY_APP_STORE_RESPONSE | typeof APP_STORE_TEST_ACCOUNT_RESPONSE | null> {
  if (sandboxAllowlist?.has(clerkUserId)) return APP_STORE_TEST_ACCOUNT_RESPONSE;
  return await appStoreBillsOwner(db, clerkUserId) ? BILLED_BY_APP_STORE_RESPONSE : null;
}

/**
 * Sandbox test accounts never pay through Stripe, AI credit included: every
 * plan and credit on them is test data. Runs before a Stripe handler.
 */
export function refuseAppStoreTestAccounts(
  sandboxAllowlist: ReadonlySet<string> | undefined,
  resolveClerkUserId: (c: Context) => Promise<string | null>,
): MiddlewareHandler {
  return async (c, next) => {
    if (sandboxAllowlist?.size) {
      const clerkUserId = await resolveClerkUserId(c);
      if (clerkUserId && sandboxAllowlist.has(clerkUserId)) {
        logEvent('WARNING', 'app_store.test_account_stripe_refused', { clerkUserId });
        return c.json(APP_STORE_TEST_ACCOUNT_RESPONSE, 409);
      }
    }
    await next();
  };
}
