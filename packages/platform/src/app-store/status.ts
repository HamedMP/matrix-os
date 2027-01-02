import {
  MatrixAppStorePlanProductIdSchema,
  MatrixBillingStatusSchema,
  MatrixBillingStatusV2Schema,
  MatrixBillingStatusV3Schema,
  resolveMatrixAppStoreProduct,
  type MatrixAppStoreEntitlementV3,
  type MatrixAppStoreOffer,
  type MatrixBillingPublicEntitlementV2,
} from '@matrix-os/contracts';
import { getRuntimeAccessDecision, type BillingEntitlement, type RuntimeCatalog } from '../billing.js';
import type { PlatformDB } from '../db.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import { projectLegacyEntitlementSource } from './entitlement-source.js';
import { appStoreCreditPacksForSale, appStoreMachineSize, appStorePlansForSale } from './plans-for-sale.js';
import type { AppStoreSubscriptionStatus } from './tables.js';

/** What `/billing/status` needs from the App Store integration (spec 2796). */
export interface AppStoreStatusOptions {
  /**
   * Capability AND the `app-store-purchases` flag for this owner. It must
   * fail closed. Absent means purchases are off everywhere.
   */
  canPurchaseInApp?: (clerkUserId: string) => Promise<boolean>;
  /**
   * The `app-store-credit-purchases` flag for this owner, asked only when plans
   * are for sale. It must fail closed. Absent means credit is not for sale.
   */
  canPurchaseCreditInApp?: (clerkUserId: string) => Promise<boolean>;
}

export interface AppStoreStatusFields {
  appStore: MatrixAppStoreEntitlementV3 | null;
  canPurchaseInApp: boolean;
  appStoreOffer: MatrixAppStoreOffer | null;
}

interface AppStoreStatusInput {
  db: PlatformDB;
  options: AppStoreStatusOptions | undefined;
  clerkUserId: string;
  entitlement: BillingEntitlement | null;
  runtimeCatalog: RuntimeCatalog;
  now: Date;
  /** The Hetzner server type of the owner's computer in this runtime slot; absent before it is built. */
  runtimeServerType?: string | null;
}

/**
 * Validates a `/billing/status` body for the version the client asked for.
 * Released builds (no `entitlementSourceVersion`) get the legacy shape, where
 * an App Store plan reads as support-managed. v2 adds the App Store fields,
 * and v3 the plan the next renewal moves to, which installed v2 apps would refuse.
 */
export async function parseVersionedBillingStatus(
  input: AppStoreStatusInput & { version: '2' | '3' | undefined },
  body: { entitlement: Omit<MatrixBillingPublicEntitlementV2, 'appStore'> | null } & Record<string, unknown>,
) {
  if (!input.version) {
    return MatrixBillingStatusSchema.safeParse({
      ...body,
      entitlement: body.entitlement ? projectLegacyEntitlementSource(body.entitlement) : null,
    });
  }
  const { appStore, ...fields } = await resolveAppStoreStatusFields(input);
  const entitlement = body.entitlement;
  const answer = (appStoreBlock: object | null) => ({
    ...body,
    // The Stripe portal answers billed_by_app_store for an App Store subscriber.
    entitlement: entitlement
      ? { ...entitlement, portalAvailable: entitlement.portalAvailable && entitlement.source !== 'app_store', appStore: appStoreBlock }
      : null,
    ...fields,
  });
  return input.version === '3'
    ? MatrixBillingStatusV3Schema.safeParse(answer(appStore))
    : MatrixBillingStatusV2Schema.safeParse(answer(appStore && withoutRenewalPlan(appStore)));
}

function withoutRenewalPlan({ renewalPlanSlug: _renewalPlanSlug, ...released }: MatrixAppStoreEntitlementV3) {
  return released;
}

/** A rollout flag decides new purchases only: a failed lookup hides what it sells, never the status. */
async function rolloutFlagIsOn(
  lookup: ((clerkUserId: string) => Promise<boolean>) | undefined,
  clerkUserId: string,
  failureEvent: string,
): Promise<boolean> {
  if (!lookup) return false;
  try {
    return await lookup(clerkUserId);
  } catch (err: unknown) {
    logEvent('WARNING', failureEvent, { errorName: errorNameOf(err) });
    return false;
  }
}

/** The App Store fields of a v2 or v3 status response. */
export async function resolveAppStoreStatusFields(input: AppStoreStatusInput): Promise<AppStoreStatusFields> {
  const appStore = await readAppStoreEntitlement(input, input.runtimeServerType);
  const canPurchaseInApp = await rolloutFlagIsOn(
    input.options?.canPurchaseInApp, input.clerkUserId, 'app_store.purchase_flag_lookup_failed',
  );
  if (!canPurchaseInApp) return { appStore, canPurchaseInApp, appStoreOffer: null };
  // Credit is sold only while its own flag is on, and only to owners whose
  // paid plan (any source) grants access now.
  const sellsCredit = input.entitlement !== null && input.entitlement.source !== 'free'
    && getRuntimeAccessDecision(input.entitlement, input.now).runtimeProxyAllowed
    && await rolloutFlagIsOn(input.options?.canPurchaseCreditInApp, input.clerkUserId, 'app_store.credit_flag_lookup_failed');
  return {
    appStore,
    canPurchaseInApp,
    appStoreOffer: {
      plans: appStorePlansForSale(input.runtimeCatalog),
      creditPacks: sellsCredit ? appStoreCreditPacksForSale() : [],
    },
  };
}

async function readAppStoreEntitlement(
  { db, entitlement, now, runtimeCatalog }: AppStoreStatusInput,
  runtimeServerType: string | null | undefined,
): Promise<MatrixAppStoreEntitlementV3 | null> {
  if (entitlement?.source !== 'app_store' || !entitlement.appStoreOriginalTransactionId) return null;
  await db.ready;
  const row = await db.executor
    .selectFrom('app_store_subscriptions')
    .select(['product_id', 'renewal_product_id', 'status', 'auto_renew', 'expires_at'])
    .where('original_transaction_id', '=', entitlement.appStoreOriginalTransactionId)
    .where('clerk_user_id', '=', entitlement.clerkUserId)
    .executeTakeFirst();
  const productId = MatrixAppStorePlanProductIdSchema.safeParse(row?.product_id);
  if (!row || !productId.success) {
    console.warn('[app-store] entitlement has no matching subscription row');
    return null;
  }
  return {
    productId: productId.data,
    autoRenew: row.auto_renew,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    inGracePeriod: getRuntimeAccessDecision(entitlement, now).reason === 'grace_period',
    machine: appStoreMachineSize(runtimeCatalog, runtimeServerType),
    renewalPlanSlug: renewalPlanSlugOf(row),
  };
}

/** The other plan Apple charges for at the next renewal; null when the plan stays, or nothing renews. */
function renewalPlanSlugOf(row: {
  product_id: string; renewal_product_id: string | null; status: AppStoreSubscriptionStatus; auto_renew: boolean;
}): MatrixAppStoreEntitlementV3['renewalPlanSlug'] {
  const renews = row.auto_renew && row.status !== 'expired' && row.status !== 'revoked';
  if (!renews || !row.renewal_product_id || row.renewal_product_id === row.product_id) return null;
  const product = resolveMatrixAppStoreProduct(row.renewal_product_id);
  return product?.kind === 'plan' ? product.planSlug : null;
}
