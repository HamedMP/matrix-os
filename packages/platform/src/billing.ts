import {
  MATRIX_FREE_PLAN_SLUG,
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  MATRIX_HOSTED_BILLING_REGION_SLUGS,
  MATRIX_HOSTED_MACHINE_PROFILES,
  MATRIX_STUDIO_V2_MACHINE_PROFILES,
  matrixServerTypesForPlan,
  type MatrixBillingPublicEntitlement,
  type MatrixFreePlanSlug,
  type MatrixHostedBillingRegionSlug,
  type SubstrateKind,
} from '@matrix-os/contracts';

export const BILLING_GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000;

export type MatrixBillingPlanSlug = 'matrix_starter' | 'matrix_builder' | 'matrix_max';
export type MatrixBillingInterval = 'monthly' | 'annual';
export type RuntimeCatalogSku = 'starter' | 'builder' | 'max';
export type BillingEntitlementSource = 'stripe' | 'override' | 'free';
export type BillingEntitlementPlanSlug = MatrixBillingPlanSlug | 'internal' | MatrixFreePlanSlug;
export type BillingEntitlementStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'canceled'
  | 'incomplete'
  | 'unpaid'
  | 'ended'
  | 'none';

export interface BillingPlanDefinition {
  slug: MatrixBillingPlanSlug;
  marketingName: string;
  monthlyUsd: number;
  includedRuntimeSlots: number;
  defaultCatalogSku: RuntimeCatalogSku;
  allowedCatalogSkus: RuntimeCatalogSku[];
  rank: number;
}

export interface RuntimeCatalogProfile {
  sku: string;
  label: string;
  provider: 'hetzner';
  serverType: string;
  vcpu: number;
  memoryGb: number;
  diskGb: number;
  regionSlug: MatrixHostedBillingRegionSlug | null;
  active: boolean;
}

export interface RuntimeCatalog {
  profiles: RuntimeCatalogProfile[];
}

export type StripePriceCatalogEntry = {
  kind: 'base_plan';
  planSlug: MatrixBillingPlanSlug;
  interval: MatrixBillingInterval;
};

export interface StripePriceCatalog {
  priceToPlan: Map<string, StripePriceCatalogEntry>;
}

export interface StripeSubscriptionItemProjection {
  priceId: string;
  quantity?: number | null;
  unitAmountMinor?: number | null;
  currency?: string | null;
  interval?: MatrixBillingInterval | null;
  intervalCount?: number | null;
}

export interface StripeSubscriptionProjection {
  clerkUserId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  status: BillingEntitlementStatus;
  currentPeriodEnd?: string | null;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  trialConvertedAt?: string | null;
  firstTrialPaymentFailedAt?: string | null;
  items: StripeSubscriptionItemProjection[];
}

export interface BillingEntitlement {
  clerkUserId: string;
  source: BillingEntitlementSource;
  planSlug: BillingEntitlementPlanSlug;
  status: BillingEntitlementStatus;
  maxRuntimeSlots: number;
  includedRuntimeSlots: number;
  addonRuntimeSlots: number;
  defaultServerType: string;
  allowedServerTypes: string[];
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  billingInterval?: MatrixBillingInterval | null;
  gracePeriodEndsAt: string | null;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  trialConvertedAt?: string | null;
  firstTrialPaymentFailedAt?: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  updatedAt: string;
}

export interface BillingEntitlementOverride {
  id: string;
  clerkUserId: string;
  planSlug: 'internal' | MatrixBillingPlanSlug;
  status: 'active';
  maxRuntimeSlots: number;
  includedRuntimeSlots: number;
  addonRuntimeSlots: number;
  defaultServerType: string;
  allowedServerTypes: string[];
  reason: string;
  createdBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface RuntimeAccessDecision {
  runtimeProxyAllowed: boolean;
  reason: 'active' | 'grace_period' | 'payment_required' | 'no_entitlement';
  gracePeriodEndsAt?: string | null;
}

export interface PublicBillingEntitlementDetails {
  /** Account customer linkage, independent of runtime entitlement or support overrides. */
  portalAvailable?: boolean;
  recurringPrice?: MatrixBillingPublicEntitlement['recurringPrice'];
  runtimePlacement?: MatrixBillingPublicEntitlement['runtimePlacement'];
}

function normalizePublicBillingTimestamp(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error('invalid_public_billing_timestamp');
  return new Date(timestamp).toISOString();
}

function normalizeNullablePublicBillingTimestamp(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : normalizePublicBillingTimestamp(value);
}

export function projectPublicBillingEntitlement(
  entitlement: BillingEntitlement,
  runtimeCatalog: RuntimeCatalog,
  details: PublicBillingEntitlementDetails = {},
): MatrixBillingPublicEntitlement {
  const entitledPlan = entitlement.source === 'stripe' && entitlement.planSlug !== 'internal'
    && entitlement.planSlug !== MATRIX_FREE_PLAN_SLUG
    ? getPlanDefinition(entitlement.planSlug)
    : undefined;
  const allowedServerTypes = new Set(entitlement.allowedServerTypes.map((serverType) => serverType.toLowerCase()));
  const candidatePlans = entitledPlan
    ? DEFAULT_BILLING_PLAN_DEFINITIONS
      .filter((plan) => plan.rank <= entitledPlan.rank)
    : DEFAULT_BILLING_PLAN_DEFINITIONS
  const allowedSelections = candidatePlans.flatMap((plan) =>
    MATRIX_HOSTED_BILLING_REGIONS.flatMap((region) => {
      const serverType = resolveServerType(runtimeCatalog, plan.defaultCatalogSku, region.slug);
      if (!serverType || (!entitledPlan && !allowedServerTypes.has(serverType.toLowerCase()))) return [];
      return [{ planSlug: plan.slug, regionSlug: region.slug }];
    }),
  );
  const allowedPlanSlugs = candidatePlans
    .filter((plan) => allowedSelections.some((selection) => selection.planSlug === plan.slug))
    .map((plan) => plan.slug);

  return {
    source: entitlement.source,
    planSlug: entitlement.planSlug,
    status: entitlement.status,
    maxRuntimeSlots: entitlement.maxRuntimeSlots,
    includedRuntimeSlots: entitlement.includedRuntimeSlots,
    addonRuntimeSlots: entitlement.addonRuntimeSlots,
    allowedPlanSlugs,
    allowedSelections,
    portalAvailable: details.portalAvailable === true,
    billingInterval: entitlement.billingInterval ?? null,
    recurringPrice: details.recurringPrice ?? null,
    runtimePlacement: details.runtimePlacement ?? null,
    gracePeriodEndsAt: normalizeNullablePublicBillingTimestamp(entitlement.gracePeriodEndsAt),
    trialStartedAt: normalizeNullablePublicBillingTimestamp(entitlement.trialStartedAt),
    trialEndsAt: normalizeNullablePublicBillingTimestamp(entitlement.trialEndsAt),
    trialConvertedAt: normalizeNullablePublicBillingTimestamp(entitlement.trialConvertedAt),
    firstTrialPaymentFailedAt: normalizeNullablePublicBillingTimestamp(entitlement.firstTrialPaymentFailedAt),
    effectiveFrom: normalizePublicBillingTimestamp(entitlement.effectiveFrom),
    effectiveUntil: normalizeNullablePublicBillingTimestamp(entitlement.effectiveUntil),
    updatedAt: normalizePublicBillingTimestamp(entitlement.updatedAt),
  };
}

export const DEFAULT_BILLING_PLAN_DEFINITIONS: BillingPlanDefinition[] =
  MATRIX_HOSTED_BILLING_PLANS.map((plan) => {
    const defaultCatalogSku = plan.slug.replace('matrix_', '') as RuntimeCatalogSku;
    return {
      slug: plan.slug,
      marketingName: plan.label,
      monthlyUsd: plan.monthlyUsd,
      includedRuntimeSlots: 1,
      defaultCatalogSku,
      allowedCatalogSkus: MATRIX_HOSTED_BILLING_PLANS
        .filter((candidate) => candidate.rank <= plan.rank)
        .map((candidate) => candidate.slug.replace('matrix_', '') as RuntimeCatalogSku),
      rank: plan.rank,
    };
  });

function runtimeCatalogFrom(machineProfiles: readonly (typeof MATRIX_HOSTED_MACHINE_PROFILES)[number][]): RuntimeCatalog {
  return {
    profiles: machineProfiles.map((profile) => ({
      sku: profile.planSlug.replace('matrix_', ''),
      label: MATRIX_HOSTED_BILLING_PLANS.find((plan) => plan.slug === profile.planSlug)?.label
        ?? profile.planSlug,
      provider: 'hetzner' as const,
      serverType: profile.serverType,
      vcpu: profile.vcpus,
      memoryGb: profile.memoryGb,
      diskGb: profile.diskGb,
      regionSlug: profile.regionSlug,
      active: true,
    })),
  };
}

const DEFAULT_RUNTIME_CATALOG: RuntimeCatalog = runtimeCatalogFrom(MATRIX_HOSTED_MACHINE_PROFILES);
/**
 * Builder 32 GB and Max 64 GB (spec 2792 LC-3). Which Hetzner shapes a
 * deployment sells is infrastructure config, not a rollout flag:
 * `MATRIX_RUNTIME_CATALOG=studio-v2` selects it; unset keeps today's shapes.
 */
const STUDIO_V2_RUNTIME_CATALOG: RuntimeCatalog = runtimeCatalogFrom(MATRIX_STUDIO_V2_MACHINE_PROFILES);

/** The catalog checkout sells on this deployment (spec 2792 LC-3); `/billing/offers` reports it to the plan cards. */
export function selectedMachineCatalog(env: NodeJS.ProcessEnv): 'current' | 'studio-v2' {
  return env.MATRIX_RUNTIME_CATALOG?.trim() === 'studio-v2' && !env.MATRIX_RUNTIME_CATALOG_JSON ? 'studio-v2' : 'current';
}

export function loadRuntimeCatalog(env: NodeJS.ProcessEnv): RuntimeCatalog {
  const studio = env.MATRIX_RUNTIME_CATALOG?.trim() === 'studio-v2';
  const raw = env.MATRIX_RUNTIME_CATALOG_JSON;
  if (raw === undefined) return studio ? STUDIO_V2_RUNTIME_CATALOG : DEFAULT_RUNTIME_CATALOG;

  const invalidConfig = 'Invalid MATRIX_RUNTIME_CATALOG_JSON for studio-v2: expected JSON with at least one valid profile';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    if (!(err instanceof SyntaxError)) throw err;
    if (studio) throw new Error(invalidConfig);
    return DEFAULT_RUNTIME_CATALOG;
  }
  if (parsed && typeof parsed === 'object' && 'profiles' in parsed && Array.isArray(parsed.profiles)) {
    const profiles = parsed.profiles.filter(isRuntimeCatalogProfile).map((profile) => ({
      ...profile,
      regionSlug: profile.regionSlug ?? null,
    }));
    if (profiles.length > 0) return { profiles };
  }
  if (studio) throw new Error(invalidConfig);
  return DEFAULT_RUNTIME_CATALOG;
}

function isRuntimeCatalogProfile(
  value: unknown,
): value is Omit<RuntimeCatalogProfile, 'regionSlug'> & { regionSlug?: MatrixHostedBillingRegionSlug | null } {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RuntimeCatalogProfile>;
  return (
    typeof candidate.sku === 'string' &&
    typeof candidate.label === 'string' &&
    candidate.provider === 'hetzner' &&
    typeof candidate.serverType === 'string' &&
    typeof candidate.vcpu === 'number' &&
    typeof candidate.memoryGb === 'number' &&
    typeof candidate.diskGb === 'number' &&
    (candidate.regionSlug === null || candidate.regionSlug === undefined || (
      typeof candidate.regionSlug === 'string'
      && MATRIX_HOSTED_BILLING_REGION_SLUGS.some((slug) => slug === candidate.regionSlug)
    )) &&
    typeof candidate.active === 'boolean'
  );
}

export function loadStripePriceCatalog(env: NodeJS.ProcessEnv): StripePriceCatalog {
  const priceToPlan = new Map<string, StripePriceCatalogEntry>();
  for (const entry of parseLegacyStripePriceCatalog(env.STRIPE_LEGACY_PRICE_CATALOG_JSON)) {
    addBasePrice(priceToPlan, entry.priceId, entry.planSlug, entry.interval);
  }
  addBasePrice(priceToPlan, env.STRIPE_PRICE_MATRIX_STARTER_MONTHLY, 'matrix_starter', 'monthly');
  addBasePrice(priceToPlan, env.STRIPE_PRICE_MATRIX_STARTER_ANNUAL, 'matrix_starter', 'annual');
  addBasePrice(priceToPlan, env.STRIPE_PRICE_MATRIX_BUILDER_MONTHLY, 'matrix_builder', 'monthly');
  addBasePrice(priceToPlan, env.STRIPE_PRICE_MATRIX_BUILDER_ANNUAL, 'matrix_builder', 'annual');
  addBasePrice(priceToPlan, env.STRIPE_PRICE_MATRIX_MAX_MONTHLY, 'matrix_max', 'monthly');
  addBasePrice(priceToPlan, env.STRIPE_PRICE_MATRIX_MAX_ANNUAL, 'matrix_max', 'annual');
  return { priceToPlan };
}

function parseLegacyStripePriceCatalog(raw: string | undefined): Array<{
  priceId: string;
  planSlug: MatrixBillingPlanSlug;
  interval: MatrixBillingInterval;
}> {
  if (!raw) return [];
  if (raw.length > 16_384) throw new Error('STRIPE_LEGACY_PRICE_CATALOG_JSON is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    if (err instanceof SyntaxError) throw new Error('STRIPE_LEGACY_PRICE_CATALOG_JSON is invalid');
    throw err;
  }
  if (!Array.isArray(parsed) || parsed.length > 30) {
    throw new Error('STRIPE_LEGACY_PRICE_CATALOG_JSON is invalid');
  }
  return parsed.map((value) => {
    if (!value || typeof value !== 'object') {
      throw new Error('STRIPE_LEGACY_PRICE_CATALOG_JSON is invalid');
    }
    const entry = value as Record<string, unknown>;
    if (
      typeof entry.priceId !== 'string'
      || !/^price_[A-Za-z0-9_]{1,120}$/.test(entry.priceId)
      || !['matrix_starter', 'matrix_builder', 'matrix_max'].includes(String(entry.planSlug))
      || (entry.interval !== 'monthly' && entry.interval !== 'annual')
    ) {
      throw new Error('STRIPE_LEGACY_PRICE_CATALOG_JSON is invalid');
    }
    return {
      priceId: entry.priceId,
      planSlug: entry.planSlug as MatrixBillingPlanSlug,
      interval: entry.interval,
    };
  });
}

function addBasePrice(
  map: Map<string, StripePriceCatalogEntry>,
  priceId: string | undefined,
  planSlug: MatrixBillingPlanSlug,
  interval: MatrixBillingInterval,
): void {
  if (!priceId) return;
  map.set(priceId, { kind: 'base_plan', planSlug, interval });
}

export function deriveStripeEntitlement(
  subscription: StripeSubscriptionProjection,
  options: {
    priceCatalog: StripePriceCatalog;
    runtimeCatalog: RuntimeCatalog;
    now: Date;
  },
): BillingEntitlement {
  let selectedPlan: BillingPlanDefinition | undefined;
  let selectedPriceId: string | null = null;
  let selectedBillingInterval: MatrixBillingInterval | null = null;

  for (const item of subscription.items) {
    const entry = options.priceCatalog.priceToPlan.get(item.priceId);
    if (!entry) continue;
    const plan = getPlanDefinition(entry.planSlug);
    if (!selectedPlan || plan.rank > selectedPlan.rank) {
      selectedPlan = plan;
      selectedPriceId = item.priceId;
      selectedBillingInterval = entry.interval;
    }
  }

  if (!selectedPlan) {
    return {
      clerkUserId: subscription.clerkUserId,
      source: 'stripe',
      planSlug: 'matrix_starter',
      status: 'none',
      maxRuntimeSlots: 0,
      includedRuntimeSlots: 0,
      addonRuntimeSlots: 0,
      defaultServerType: '',
      allowedServerTypes: [],
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      stripePriceId: null,
      billingInterval: null,
      gracePeriodEndsAt: null,
      trialStartedAt: subscription.trialStartedAt ?? null,
      trialEndsAt: subscription.trialEndsAt ?? null,
      trialConvertedAt: subscription.trialConvertedAt ?? null,
      firstTrialPaymentFailedAt: subscription.firstTrialPaymentFailedAt ?? null,
      effectiveFrom: options.now.toISOString(),
      effectiveUntil: null,
      updatedAt: options.now.toISOString(),
    };
  }

  const catalogServerType = resolveServerType(
    options.runtimeCatalog,
    selectedPlan.defaultCatalogSku,
    'region_fsn1',
  );
  // Entitlements supply Hetzner shapes. The metal catalog entry selects a
  // substrate at checkout and must not replace an existing plan's Hetzner shape.
  const defaultServerType = catalogServerType?.trim().toLowerCase() === 'metal'
    ? resolveServerType(DEFAULT_RUNTIME_CATALOG, selectedPlan.defaultCatalogSku, 'region_fsn1')
    : catalogServerType;
  // Keep the Hetzner shapes from both catalogs available for recovery (spec 2792 LC-3).
  const allowedServerTypes = Array.from(new Set([
    ...selectedPlan.allowedCatalogSkus.flatMap((sku) => resolveServerTypes(options.runtimeCatalog, sku)),
    ...selectedPlan.allowedCatalogSkus.flatMap((sku) => matrixServerTypesForPlan(`matrix_${sku}` as MatrixBillingPlanSlug)),
  ].filter((serverType) => serverType.trim().toLowerCase() !== 'metal')));
  const gracePeriodEndsAt = getGracePeriodEnd(
    subscription.status,
    subscription.currentPeriodEnd,
    Boolean(
      !subscription.trialConvertedAt
      && subscription.trialEndsAt
      && (
        subscription.firstTrialPaymentFailedAt
        || subscription.status === 'canceled'
        || subscription.status === 'unpaid'
        || subscription.status === 'ended'
      )
    ),
  );

  return {
    clerkUserId: subscription.clerkUserId,
    source: 'stripe',
    planSlug: selectedPlan.slug,
    status: subscription.status,
    maxRuntimeSlots: 1,
    includedRuntimeSlots: selectedPlan.includedRuntimeSlots,
    addonRuntimeSlots: 0,
    defaultServerType: defaultServerType ?? '',
    allowedServerTypes,
    stripeSubscriptionId: subscription.stripeSubscriptionId,
    stripePriceId: selectedPriceId,
    billingInterval: selectedBillingInterval,
    gracePeriodEndsAt,
    trialStartedAt: subscription.trialStartedAt ?? null,
    trialEndsAt: subscription.trialEndsAt ?? null,
    trialConvertedAt: subscription.trialConvertedAt ?? null,
    firstTrialPaymentFailedAt: subscription.firstTrialPaymentFailedAt ?? null,
    effectiveFrom: options.now.toISOString(),
    effectiveUntil: null,
    updatedAt: options.now.toISOString(),
  };
}

function getPlanDefinition(slug: MatrixBillingPlanSlug): BillingPlanDefinition {
  const plan = DEFAULT_BILLING_PLAN_DEFINITIONS.find((candidate) => candidate.slug === slug);
  if (!plan) {
    throw new Error(`Unknown Matrix billing plan: ${slug}`);
  }
  return plan;
}

function resolveCatalogProfile(
  catalog: RuntimeCatalog,
  sku: string,
  regionSlug: MatrixHostedBillingRegionSlug,
): RuntimeCatalogProfile | null {
  return catalog.profiles.find(
    (profile) => profile.sku === sku && profile.active && profile.regionSlug === regionSlug,
  ) ?? catalog.profiles.find(
    (profile) => profile.sku === sku && profile.active && profile.regionSlug === null,
  ) ?? null;
}

export function resolveServerType(
  catalog: RuntimeCatalog,
  sku: string,
  regionSlug: MatrixHostedBillingRegionSlug,
): string | null {
  return resolveCatalogProfile(catalog, sku, regionSlug)?.serverType ?? null;
}

/** Prefer Starter when all offered Builder shapes require the metal waitlist. */
export function catalogDefaultCheckoutPlan(catalog: RuntimeCatalog): MatrixBillingPlanSlug | undefined {
  const builder = getPlanDefinition('matrix_builder');
  const builderTypes = MATRIX_HOSTED_BILLING_REGIONS
    .map((region) => resolveServerType(catalog, builder.defaultCatalogSku, region.slug))
    .filter((serverType) => serverType !== null);
  if (builderTypes.length > 0 && builderTypes.every((serverType) => serverType === 'metal')) {
    return 'matrix_starter';
  }
  return undefined;
}

/**
 * The memory checkout sells per plan and region (spec 2792 LC-3), resolved
 * exactly as checkout resolves the server type, so `/billing/offers` and the
 * plan cards agree with it for the bundled catalogs and for custom JSON.
 * A plan and region with no sellable shape is left out.
 */
export function offeredMachines(catalog: RuntimeCatalog): Array<{
  planSlug: MatrixBillingPlanSlug;
  regionSlug: MatrixHostedBillingRegionSlug;
  memoryGb: number;
}> {
  return DEFAULT_BILLING_PLAN_DEFINITIONS.flatMap((plan) => MATRIX_HOSTED_BILLING_REGIONS.flatMap((region) => {
    const memoryGb = resolveCatalogProfile(catalog, plan.defaultCatalogSku, region.slug)?.memoryGb;
    if (memoryGb === undefined || !Number.isFinite(memoryGb) || memoryGb <= 0 || memoryGb > 4096) return [];
    return [{ planSlug: plan.slug, regionSlug: region.slug, memoryGb }];
  }));
}

function resolveServerTypes(catalog: RuntimeCatalog, sku: string): string[] {
  return catalog.profiles
    .filter((profile) => profile.sku === sku && profile.active)
    .map((profile) => profile.serverType);
}

function getGracePeriodEnd(
  status: BillingEntitlementStatus,
  currentPeriodEnd: string | null | undefined,
  firstTrialChargeFailed: boolean,
): string | null {
  if (firstTrialChargeFailed || status === 'trialing') return null;
  if (status === 'active' && currentPeriodEnd) {
    return new Date(Date.parse(currentPeriodEnd) + BILLING_GRACE_PERIOD_MS).toISOString();
  }
  if (!currentPeriodEnd) return null;
  if (status === 'past_due' || status === 'unpaid' || status === 'canceled' || status === 'ended') {
    return new Date(Date.parse(currentPeriodEnd) + BILLING_GRACE_PERIOD_MS).toISOString();
  }
  return null;
}

/**
 * `substrate` names the runtime being decided. A free entitlement allows only
 * a metal runtime (spec 2691), so a caller that names no substrate is denied.
 */
export function getRuntimeAccessDecision(
  entitlement: BillingEntitlement | null | undefined,
  now: Date,
  substrate?: SubstrateKind,
): RuntimeAccessDecision {
  if (!entitlement) return { runtimeProxyAllowed: false, reason: 'no_entitlement' };
  if (entitlement.source === 'free') {
    return substrate === 'metal' && entitlement.status === 'active'
      ? { runtimeProxyAllowed: true, reason: 'active', gracePeriodEndsAt: null }
      : { runtimeProxyAllowed: false, reason: 'no_entitlement' };
  }
  if (
    entitlement.trialEndsAt
    && !entitlement.trialConvertedAt
    && !entitlement.firstTrialPaymentFailedAt
    && Date.parse(entitlement.trialEndsAt) > now.getTime()
  ) {
    return {
      runtimeProxyAllowed: true,
      reason: 'active',
      gracePeriodEndsAt: null,
    };
  }
  if (entitlement.firstTrialPaymentFailedAt && !entitlement.trialConvertedAt) {
    return {
      runtimeProxyAllowed: false,
      reason: 'payment_required',
      gracePeriodEndsAt: null,
    };
  }
  if (
    entitlement.trialEndsAt
    && !entitlement.trialConvertedAt
    && Date.parse(entitlement.trialEndsAt) <= now.getTime()
  ) {
    return {
      runtimeProxyAllowed: false,
      reason: 'payment_required',
      gracePeriodEndsAt: null,
    };
  }
  if (entitlement.status === 'active' || entitlement.status === 'trialing') {
    return {
      runtimeProxyAllowed: true,
      reason: 'active',
      gracePeriodEndsAt: entitlement.gracePeriodEndsAt,
    };
  }
  if (entitlement.gracePeriodEndsAt && Date.parse(entitlement.gracePeriodEndsAt) >= now.getTime()) {
    return {
      runtimeProxyAllowed: true,
      reason: 'grace_period',
      gracePeriodEndsAt: entitlement.gracePeriodEndsAt,
    };
  }
  return {
    runtimeProxyAllowed: false,
    reason: 'payment_required',
    gracePeriodEndsAt: entitlement.gracePeriodEndsAt,
  };
}

export function parseBillingEntitlementRecord(record: {
  clerkUserId: string;
  source: string;
  planSlug: string;
  status: string;
  maxRuntimeSlots: number;
  includedRuntimeSlots: number;
  addonRuntimeSlots: number;
  defaultServerType: string;
  allowedServerTypes: string[];
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  billingInterval?: MatrixBillingInterval | null;
  gracePeriodEndsAt: string | null;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  trialConvertedAt?: string | null;
  firstTrialPaymentFailedAt?: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  updatedAt: string;
} | null | undefined): BillingEntitlement | null {
  if (!record) return null;
  if (!isEntitlementSource(record.source) || !isPlanSlug(record.planSlug) || !isEntitlementStatus(record.status)) {
    return null;
  }
  if ((record.source === 'free') !== (record.planSlug === MATRIX_FREE_PLAN_SLUG)) return null;
  return {
    ...record,
    source: record.source,
    planSlug: record.planSlug,
    status: record.status,
  };
}

export function parseBillingOverrideRecord(record: {
  id: string;
  clerkUserId: string;
  planSlug: string;
  status: string;
  maxRuntimeSlots: number;
  includedRuntimeSlots: number;
  addonRuntimeSlots: number;
  defaultServerType: string;
  allowedServerTypes: string[];
  reason: string;
  createdBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
} | null | undefined): BillingEntitlementOverride | null {
  if (!record) return null;
  if (!isPlanSlug(record.planSlug) || record.planSlug === MATRIX_FREE_PLAN_SLUG || record.status !== 'active') {
    return null;
  }
  return {
    ...record,
    planSlug: record.planSlug,
    status: record.status,
  };
}

export function computeEffectiveEntitlement(input: {
  stripeEntitlement?: BillingEntitlement | null;
  override?: BillingEntitlementOverride | null;
  now: Date;
}): BillingEntitlement | null {
  const override = input.override;
  if (override && !override.revokedAt && (!override.expiresAt || Date.parse(override.expiresAt) > input.now.getTime())) {
    return {
      clerkUserId: override.clerkUserId,
      source: 'override',
      planSlug: override.planSlug,
      status: override.status,
      maxRuntimeSlots: override.maxRuntimeSlots,
      includedRuntimeSlots: override.includedRuntimeSlots,
      addonRuntimeSlots: override.addonRuntimeSlots,
      defaultServerType: override.defaultServerType,
      allowedServerTypes: override.allowedServerTypes,
      stripeSubscriptionId: null,
      stripePriceId: null,
      billingInterval: null,
      gracePeriodEndsAt: override.expiresAt,
      trialStartedAt: null,
      trialEndsAt: null,
      trialConvertedAt: null,
      firstTrialPaymentFailedAt: null,
      effectiveFrom: override.createdAt,
      effectiveUntil: override.expiresAt,
      updatedAt: override.createdAt,
    };
  }
  return input.stripeEntitlement ?? null;
}

function isEntitlementSource(value: string): value is BillingEntitlementSource {
  return value === 'stripe' || value === 'override' || value === 'free';
}

function isPlanSlug(value: string): value is BillingEntitlement['planSlug'] {
  return value === 'matrix_starter' || value === 'matrix_builder' || value === 'matrix_max' || value === 'internal'
    || value === MATRIX_FREE_PLAN_SLUG;
}

function isEntitlementStatus(value: string): value is BillingEntitlementStatus {
  return (
    value === 'active' ||
    value === 'trialing' ||
    value === 'past_due' ||
    value === 'canceled' ||
    value === 'incomplete' ||
    value === 'unpaid' ||
    value === 'ended' ||
    value === 'none'
  );
}
