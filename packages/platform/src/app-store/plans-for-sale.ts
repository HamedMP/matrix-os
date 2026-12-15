import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_HOSTED_BILLING_REGIONS,
  matrixAppStorePlanProductId,
  type MatrixAppStoreOffer,
  type MatrixHostedBillingRegionSlug,
} from '@matrix-os/contracts';
import {
  DEFAULT_BILLING_PLAN_DEFINITIONS,
  type RuntimeCatalog,
  type RuntimeCatalogProfile,
} from '../billing.js';

/**
 * The one place that decides which plans and computer sizes the iOS app may
 * sell (spec 2796). It reads the same runtime catalog web checkout resolves a
 * server type from, so a plan the platform stops selling disappears from the
 * app with no app update. Intents check the same list before Apple is asked.
 */
export function appStorePlansForSale(runtimeCatalog: RuntimeCatalog): MatrixAppStoreOffer['plans'] {
  return DEFAULT_BILLING_PLAN_DEFINITIONS.flatMap((plan) => {
    const productId = matrixAppStorePlanProductId(plan.slug);
    if (!productId) return [];
    const machines = MATRIX_HOSTED_BILLING_REGIONS.flatMap((region) => {
      const profile = sellableProfile(runtimeCatalog, plan.defaultCatalogSku, region.slug);
      return profile
        ? [{ regionSlug: region.slug, vcpus: profile.vcpu, memoryGb: profile.memoryGb, diskGb: profile.diskGb }]
        : [];
    });
    return machines.length > 0 ? [{ planSlug: plan.slug, productId, machines }] : [];
  });
}

/**
 * The server type an App Store plan is built with in one region, or null when
 * the plan is not sold there. Intents, the region the app chooses later, and
 * the entitlement all read it, so a computer is only ever built where sold.
 */
export function appStorePlanServerType(runtimeCatalog: RuntimeCatalog, planSlug: string, regionSlug: string | null): string | null {
  const plan = DEFAULT_BILLING_PLAN_DEFINITIONS.find((candidate) => candidate.slug === planSlug);
  const region = MATRIX_HOSTED_BILLING_REGIONS.find((candidate) => candidate.slug === regionSlug);
  if (!plan || !region || !matrixAppStorePlanProductId(plan.slug)) return null;
  return sellableProfile(runtimeCatalog, plan.defaultCatalogSku, region.slug)?.serverType ?? null;
}

export function appStoreCreditPacksForSale(): MatrixAppStoreOffer['creditPacks'] {
  return MATRIX_APP_STORE_CREDIT_PRODUCTS.map(({ pack, productId }) => ({ pack, productId }));
}

export interface AppStoreMachineSize {
  vcpus: number;
  memoryGb: number;
  diskGb: number;
}

/**
 * The size of a computer by its server type, read from the same runtime
 * catalog as the plans for sale: 7.1 names the running computer and 7.2 lists
 * the plans it fits from one source, so the two cannot disagree. Null for no
 * server type, or one the catalog does not size.
 */
export function appStoreMachineSize(runtimeCatalog: RuntimeCatalog, serverType: string | null | undefined): AppStoreMachineSize | null {
  const profile = serverType
    ? runtimeCatalog.profiles.find((candidate) => candidate.serverType === serverType && offerCanCarry(candidate))
    : undefined;
  return profile ? { vcpus: profile.vcpu, memoryGb: profile.memoryGb, diskGb: profile.diskGb } : null;
}

/** The offer schema's machine bounds: one bad catalog entry must not fail every status response. */
function offerCanCarry(profile: RuntimeCatalogProfile): boolean {
  return Number.isInteger(profile.vcpu) && profile.vcpu > 0 && profile.vcpu <= 1024
    && Number.isFinite(profile.memoryGb) && profile.memoryGb > 0 && profile.memoryGb <= 4096
    && Number.isInteger(profile.diskGb) && profile.diskGb > 0 && profile.diskGb <= 100_000;
}

/**
 * The catalog profile checkout would provision for this plan and region: a
 * region-specific active profile first, then a region-less one (the same
 * order as `resolveServerType`). A bare-metal shape is not sold through the
 * App Store: checkout puts it on a waitlist, and Apple cannot take a waitlist.
 */
function sellableProfile(
  catalog: RuntimeCatalog,
  sku: string,
  regionSlug: MatrixHostedBillingRegionSlug,
): RuntimeCatalogProfile | null {
  const profile = catalog.profiles.find((candidate) => candidate.sku === sku && candidate.active && candidate.regionSlug === regionSlug)
    ?? catalog.profiles.find((candidate) => candidate.sku === sku && candidate.active && candidate.regionSlug === null);
  if (!profile || profile.serverType.trim().toLowerCase() === 'metal') return null;
  return offerCanCarry(profile) ? profile : null;
}
