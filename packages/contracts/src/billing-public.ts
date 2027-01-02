import { z } from "zod/v4";
import {
  MATRIX_FREE_PLAN_SLUG,
  MATRIX_HOSTED_BILLING_PLAN_SLUGS,
  MATRIX_HOSTED_BILLING_REGION_SLUGS,
  type MatrixHostedBillingPlanSlug,
} from "#billing-catalog";
import { IsoTimestampSchema } from "#contract-primitives";
import { MatrixAppStoreEntitlementSchema, MatrixAppStoreEntitlementV3Schema, MatrixAppStoreOfferSchema } from "#app-store-catalog";

export const MatrixBillingPublicEntitlementSchema = z.object({
  source: z.enum(["stripe", "override", "free"]),
  planSlug: z.union([
    z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
    z.literal("internal"),
    z.literal(MATRIX_FREE_PLAN_SLUG),
  ]),
  status: z.enum([
    "active",
    "trialing",
    "past_due",
    "canceled",
    "incomplete",
    "unpaid",
    "ended",
    "none",
  ]),
  maxRuntimeSlots: z.number().int().nonnegative(),
  includedRuntimeSlots: z.number().int().nonnegative(),
  addonRuntimeSlots: z.number().int().nonnegative(),
  allowedPlanSlugs: z.array(z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS)).max(
    MATRIX_HOSTED_BILLING_PLAN_SLUGS.length,
  ),
  allowedSelections: z.array(z.strictObject({
    planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
    regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
  })).max(
    MATRIX_HOSTED_BILLING_PLAN_SLUGS.length * MATRIX_HOSTED_BILLING_REGION_SLUGS.length,
  ).default([]),
  portalAvailable: z.boolean(),
  billingInterval: z.enum(["monthly", "annual"]).nullable(),
  recurringPrice: z.strictObject({
    unitAmountMinor: z.number().int().nonnegative(),
    currency: z.string().regex(/^[a-z]{3}$/),
    interval: z.enum(["monthly", "annual"]),
    intervalCount: z.number().int().positive(),
    quantity: z.number().int().positive(),
  }).nullable().default(null),
  runtimePlacement: z.strictObject({
    regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
    label: z.string().min(1).max(128),
    countryLabel: z.string().min(1).max(64),
    networkZone: z.enum(["eu-central", "us-east", "us-west"]),
  }).nullable().default(null),
  gracePeriodEndsAt: IsoTimestampSchema.nullable(),
  trialStartedAt: IsoTimestampSchema.nullable(),
  trialEndsAt: IsoTimestampSchema.nullable(),
  trialConvertedAt: IsoTimestampSchema.nullable(),
  firstTrialPaymentFailedAt: IsoTimestampSchema.nullable(),
  effectiveFrom: IsoTimestampSchema,
  effectiveUntil: IsoTimestampSchema.nullable(),
  updatedAt: IsoTimestampSchema,
}).strict();

export const MatrixBillingTrialOfferSchema = z.object({
  eligible: z.boolean(),
  durationDays: z.number().int().min(1).max(30),
  // Omission preserves offers from older servers; an empty list offers no plans.
  eligiblePlanSlugs: z.array(z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS))
    .max(MATRIX_HOSTED_BILLING_PLAN_SLUGS.length).optional(),
  durationDaysByPlan: z.strictObject({
    matrix_starter: z.number().int().min(1).max(30).optional(),
    matrix_builder: z.number().int().min(1).max(30).optional(),
    matrix_max: z.number().int().min(1).max(30).optional(),
  }).optional(),
}).strict();

export const MATRIX_HOSTED_TRIAL_RETENTION_NOTICE =
  "If you do not continue with a paid subscription, your trial computer and its local data may be permanently deleted 7 days after your trial ends. Export your data before then.";

type BillingTrialOfferProjection = {
  eligible: boolean;
  durationDays: number;
  eligiblePlanSlugs?: readonly MatrixHostedBillingPlanSlug[];
  durationDaysByPlan?: Partial<Record<MatrixHostedBillingPlanSlug, number>>;
};

export function getMatrixBillingTrialDurationDays(
  offer: BillingTrialOfferProjection | null | undefined,
  planSlug: MatrixHostedBillingPlanSlug,
): number | null {
  if (!offer?.eligible || (offer.eligiblePlanSlugs && !offer.eligiblePlanSlugs.includes(planSlug))) return null;
  return offer.durationDaysByPlan ? offer.durationDaysByPlan[planSlug] ?? null : offer.durationDays;
}

export function getMatrixBillingDefaultPlanSlug(
  offer: { eligible: boolean; eligiblePlanSlugs?: readonly MatrixHostedBillingPlanSlug[] } | null | undefined,
): MatrixHostedBillingPlanSlug {
  return (offer?.eligible ? offer.eligiblePlanSlugs?.[0] : undefined) ?? "matrix_builder";
}

export const MatrixBillingActiveCheckoutSchema = z.strictObject({
  status: z.enum(["creating", "open"]),
  planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
  interval: z.enum(["monthly", "annual"]),
  regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
  developerTools: z.array(z.enum(["codex", "claude-code", "opencode", "pi"]))
    .max(4)
    .refine((tools) => new Set(tools).size === tools.length, "Duplicate developer tools"),
});

export const MatrixBillingStatusSchema = z.object({
  entitlement: MatrixBillingPublicEntitlementSchema.nullable(),
  access: z.object({
    runtimeProxyAllowed: z.boolean(),
    reason: z.enum(["active", "grace_period", "payment_required", "no_entitlement"]),
    gracePeriodEndsAt: IsoTimestampSchema.nullable().optional(),
  }).strict(),
  trialOffer: MatrixBillingTrialOfferSchema,
  activeCheckout: MatrixBillingActiveCheckoutSchema.nullable().default(null),
}).strict();

/**
 * Status v2 (`entitlementSourceVersion=2`, spec 2796). Released clients parse
 * the schemas above strictly, so only upgraded clients that ask for v2 see the
 * `app_store` source and the App Store fields. v1 projects `app_store` as
 * `override` with no portal.
 */
export const MatrixBillingPublicEntitlementV2Schema = MatrixBillingPublicEntitlementSchema.extend({
  source: z.enum(["stripe", "override", "free", "app_store"]),
  appStore: MatrixAppStoreEntitlementSchema.nullable().default(null),
}).strict();

export const MatrixBillingStatusV2Schema = MatrixBillingStatusSchema.extend({
  entitlement: MatrixBillingPublicEntitlementV2Schema.nullable(),
  /** Capability AND the `app-store-purchases` flag; false means 6.7b "Purchases are turned off". */
  canPurchaseInApp: z.boolean(),
  appStoreOffer: MatrixAppStoreOfferSchema.nullable(),
}).strict();

/**
 * Status v3 (`entitlementSourceVersion=3`): v2 plus `appStore.renewalPlanSlug`.
 * It also reads a v2 body, with no scheduled plan.
 */
export const MatrixBillingPublicEntitlementV3Schema = MatrixBillingPublicEntitlementV2Schema.extend({
  appStore: MatrixAppStoreEntitlementV3Schema.nullable().default(null),
}).strict();

export const MatrixBillingStatusV3Schema = MatrixBillingStatusV2Schema.extend({
  entitlement: MatrixBillingPublicEntitlementV3Schema.nullable(),
}).strict();

export type MatrixBillingPublicEntitlement = z.infer<typeof MatrixBillingPublicEntitlementSchema>;
export type MatrixBillingPublicEntitlementV2 = z.infer<typeof MatrixBillingPublicEntitlementV2Schema>;
export type MatrixBillingStatusV2 = z.infer<typeof MatrixBillingStatusV2Schema>;
export type MatrixBillingStatusV3 = z.infer<typeof MatrixBillingStatusV3Schema>;
export type MatrixBillingStatus = z.infer<typeof MatrixBillingStatusSchema>;
export type MatrixBillingActiveCheckout = z.infer<typeof MatrixBillingActiveCheckoutSchema>;
