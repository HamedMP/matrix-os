import { MATRIX_HOSTED_BILLING_REGIONS, type MatrixHostedBillingRegion } from '@matrix-os/contracts';
import type { BillingEntitlement } from '../billing.js';
import { CustomerVpsError } from '../customer-vps-errors.js';
import { billingUpgradeRequired } from '../customer-vps-support.js';
import type { PlatformDB } from '../db.js';
import { logEvent } from '../structured-log.js';
import type { AppStoreEnvironment, AppStoreSubscriptionStatus } from './tables.js';

/**
 * Where the computer an App Store plan pays for is built (spec 2796): in the
 * region the owner chose before buying (the purchase intent), or in the app
 * afterwards when the purchase reached us without one. A region is set once
 * and never moves. The entitlement's server type is derived from the same
 * region (subscription-state.ts), so the place and the size always match.
 */

function regionOf(slug: string | null | undefined): MatrixHostedBillingRegion | null {
  return MATRIX_HOSTED_BILLING_REGIONS.find((region) => region.slug === slug) ?? null;
}

function isAfter(at: Date | string | null, now: Date): boolean {
  return at !== null && new Date(at).getTime() > now.getTime();
}

/**
 * Whether Apple's subscription pays for a computer now: active within its
 * period, or in Apple's billing grace period. Read from the subscription row,
 * not the entitlement, which can lag it: when Apple's API is down past the
 * expiry, or when a sandbox account left the allowlist and its rows stopped
 * being updated.
 */
export function appStoreSubscriptionPays(row: {
  status: AppStoreSubscriptionStatus;
  expires_at: Date | string | null;
  grace_expires_at: Date | string | null;
}, now: Date): boolean {
  if (row.status === 'active') return isAfter(row.expires_at, now);
  if (row.status === 'grace_period') return isAfter(row.grace_expires_at, now);
  return false;
}

/**
 * What an App Store owner with no computer does next: `ready` to build,
 * `region_needed` while no region was chosen, or `lapsed` when the
 * subscription no longer pays (the journey then offers plans).
 */
export type AppStoreBuildState = 'ready' | 'region_needed' | 'lapsed';

export async function appStoreBuildState(db: PlatformDB, entitlement: BillingEntitlement, now: Date): Promise<AppStoreBuildState> {
  if (entitlement.source !== 'app_store' || !entitlement.appStoreOriginalTransactionId) return 'lapsed';
  const row = await db.executor.selectFrom('app_store_subscriptions')
    .select(['region_slug', 'status', 'expires_at', 'grace_expires_at'])
    .where('original_transaction_id', '=', entitlement.appStoreOriginalTransactionId)
    .where('clerk_user_id', '=', entitlement.clerkUserId)
    .executeTakeFirst();
  if (!row || !appStoreSubscriptionPays(row, now)) return 'lapsed';
  return regionOf(row.region_slug) ? 'ready' : 'region_needed';
}

/** Where and how large to build, and the subscription the computer is built for. */
export interface AppStoreBuildPlacement {
  location: string;
  serverType: string;
  originalTransactionId: string;
  environment: AppStoreEnvironment;
}

/**
 * The location and server type of an App Store owner's build, read in one
 * statement so a region chosen meanwhile cannot pair with the size derived
 * before it. Refuses the build unless the subscription pays now, and while
 * no region is chosen (the app asks first).
 */
export async function appStoreBuildPlacement(
  trx: PlatformDB,
  entitlement: BillingEntitlement,
  now: Date,
): Promise<AppStoreBuildPlacement> {
  const row = entitlement.appStoreOriginalTransactionId
    ? await trx.executor.selectFrom('app_store_subscriptions as subscription')
      .innerJoin('billing_entitlements as entitlement', 'entitlement.app_store_original_transaction_id', 'subscription.original_transaction_id')
      .select([
        'subscription.original_transaction_id', 'subscription.region_slug', 'subscription.status', 'subscription.expires_at',
        'subscription.grace_expires_at', 'subscription.environment', 'entitlement.default_server_type',
      ])
      .where('subscription.original_transaction_id', '=', entitlement.appStoreOriginalTransactionId)
      .where('subscription.clerk_user_id', '=', entitlement.clerkUserId)
      .where('entitlement.clerk_user_id', '=', entitlement.clerkUserId)
      .where('entitlement.source', '=', 'app_store')
      .executeTakeFirst()
    : undefined;
  if (!row || !appStoreSubscriptionPays(row, now)) throw billingUpgradeRequired();
  const region = regionOf(row.region_slug);
  if (!region) throw new CustomerVpsError(409, 'region_required', 'Choose a region');
  const serverType = row.default_server_type.trim().toLowerCase();
  if (!serverType || !entitlement.allowedServerTypes.some((allowed) => allowed.trim().toLowerCase() === serverType)) {
    // The catalog stopped selling the plan in the region it was bought for.
    logEvent('ERROR', 'app_store.build_shape_missing', {
      clerkUserId: entitlement.clerkUserId, regionSlug: region.slug, alert: 'support',
    });
    throw new CustomerVpsError(409, 'support_required', 'Contact support');
  }
  return { location: region.location, serverType, originalTransactionId: row.original_transaction_id, environment: row.environment };
}

/**
 * Records the environment of the subscription a computer was built for, in
 * the build's transaction: the sandbox sweep removes only computers tagged
 * `Sandbox` (sandbox-cleanup.ts). A computer built before this tag, or from
 * Stripe or a free plan, has none and is never swept.
 */
export async function tagAppStoreMachine(trx: PlatformDB, input: {
  machineId: string;
  clerkUserId: string;
  placement: AppStoreBuildPlacement;
  now: Date;
}): Promise<void> {
  await trx.executor.insertInto('app_store_machines').values({
    machine_id: input.machineId,
    clerk_user_id: input.clerkUserId,
    original_transaction_id: input.placement.originalTransactionId,
    environment: input.placement.environment,
    created_at: input.now,
  }).onConflict((oc) => oc.column('machine_id').doNothing()).execute();
}
