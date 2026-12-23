import { getRuntimeAccessDecision, parseBillingEntitlementRecord, type RuntimeCatalog } from '../billing.js';
import { isPreviewMachine } from '../customer-vps-preview.js';
import { getBillingEntitlement, listActiveUserMachinesByClerkId, type PlatformDB } from '../db.js';
import { appStorePlanServerType } from './plans-for-sale.js';
import { applyAppStoreEntitlement, chooseAppStoreRegion } from './subscription-state.js';
import type { SupportPages } from './support-pages.js';

export type AppStoreRegionChoice = { refusal: 'unavailable' | 'capacity_unavailable' } | { regionSlug: string | null };

/**
 * Sets where the computer of the plan the App Store bills is built, once:
 * only from the owner it bills, only where the plan is sold, and only before
 * a computer exists; a region already chosen stands. `originalTransactionId`
 * names the purchase the region is for: it must be the plan that runs. Runs
 * under the caller's App Store owner lock.
 */
export async function setAppStoreRegionOnce(trx: PlatformDB, input: {
  clerkUserId: string;
  regionSlug: string;
  originalTransactionId?: string;
  runtimeCatalog: RuntimeCatalog;
  pages: SupportPages;
  now: Date;
}): Promise<AppStoreRegionChoice> {
  const { clerkUserId: owner, now } = input;
  const entitlement = parseBillingEntitlementRecord(await getBillingEntitlement(trx, owner));
  if (entitlement?.source !== 'app_store' || !entitlement.appStoreOriginalTransactionId
    || !getRuntimeAccessDecision(entitlement, now).runtimeProxyAllowed) return { refusal: 'unavailable' };
  if (input.originalTransactionId && input.originalTransactionId !== entitlement.appStoreOriginalTransactionId) {
    return { refusal: 'unavailable' };
  }
  const subscription = await trx.executor.selectFrom('app_store_subscriptions')
    .select(['original_transaction_id', 'clerk_user_id', 'plan_slug', 'status', 'expires_at', 'grace_expires_at', 'environment', 'region_slug'])
    .where('original_transaction_id', '=', entitlement.appStoreOriginalTransactionId)
    .where('clerk_user_id', '=', owner)
    .executeTakeFirst();
  if (!subscription) return { refusal: 'unavailable' };
  if (subscription.region_slug) return { regionSlug: subscription.region_slug };
  // A computer that already runs (built before regions were stored, or taken over from Stripe)
  // stays where it is: a region chosen now would disagree with it.
  const machines = await listActiveUserMachinesByClerkId(trx, owner);
  if (machines.some((machine) => !isPreviewMachine(machine))) return { refusal: 'unavailable' };
  if (!appStorePlanServerType(input.runtimeCatalog, subscription.plan_slug, input.regionSlug)) {
    return { refusal: 'capacity_unavailable' };
  }
  const updated = { ...subscription, ...await chooseAppStoreRegion(trx, subscription, input.regionSlug) };
  // The entitlement's server type follows the region, in the same transaction.
  await applyAppStoreEntitlement(trx, {
    clerkUserId: owner, subscription: updated, runtimeCatalog: input.runtimeCatalog, freeOwner: false, pages: input.pages, now,
  });
  return { regionSlug: updated.region_slug };
}
