import { z } from "zod/v4";
import {
  MATRIX_HOSTED_BILLING_PLAN_SLUGS,
  MATRIX_HOSTED_BILLING_REGION_SLUGS,
  type MatrixHostedBillingPlanSlug,
} from "#billing-catalog";
import { IsoTimestampSchema } from "#contract-primitives";

/**
 * Apple In-App Purchase catalog for Native Mobile on iOS (spec 2796). The
 * server rejects any product ID that is not listed here. An App Store product
 * decides the plan only; the region comes from the purchase intent.
 */

export const MATRIX_APP_STORE_BUNDLE_ID = "com.matrixos.mobile" as const;
export const MATRIX_APP_STORE_APP_APPLE_ID = 6785629815 as const;
/** App Store purchases always pay for the primary computer (v1 sells no extra computers). */
export const MATRIX_APP_STORE_RUNTIME_SLOT = "primary" as const;

export const MATRIX_APP_STORE_PLAN_PRODUCTS = [
  { productId: "com.matrixos.mobile.plan.max.monthly", planSlug: "matrix_max", groupLevel: 1 },
  { productId: "com.matrixos.mobile.plan.builder.monthly", planSlug: "matrix_builder", groupLevel: 2 },
  { productId: "com.matrixos.mobile.plan.starter.monthly", planSlug: "matrix_starter", groupLevel: 3 },
] as const satisfies readonly {
  productId: string;
  planSlug: MatrixHostedBillingPlanSlug;
  groupLevel: number;
}[];

export const MATRIX_APP_STORE_CREDIT_PACKS = ["usd_5", "usd_10", "usd_25"] as const;
export type MatrixAppStoreCreditPack = typeof MATRIX_APP_STORE_CREDIT_PACKS[number];

export const MATRIX_APP_STORE_CREDIT_PRODUCTS = [
  { productId: "com.matrixos.mobile.credit.usd5", pack: "usd_5", amountUsd: 5 },
  { productId: "com.matrixos.mobile.credit.usd10", pack: "usd_10", amountUsd: 10 },
  { productId: "com.matrixos.mobile.credit.usd25", pack: "usd_25", amountUsd: 25 },
] as const satisfies readonly {
  productId: string;
  pack: MatrixAppStoreCreditPack;
  amountUsd: number;
}[];

export type MatrixAppStorePlanProductId = typeof MATRIX_APP_STORE_PLAN_PRODUCTS[number]["productId"];
export type MatrixAppStoreCreditProductId = typeof MATRIX_APP_STORE_CREDIT_PRODUCTS[number]["productId"];
export type MatrixAppStoreProductId = MatrixAppStorePlanProductId | MatrixAppStoreCreditProductId;

const PLAN_PRODUCT_IDS = MATRIX_APP_STORE_PLAN_PRODUCTS.map((product) => product.productId) as [
  MatrixAppStorePlanProductId,
  ...MatrixAppStorePlanProductId[],
];
const CREDIT_PRODUCT_IDS = MATRIX_APP_STORE_CREDIT_PRODUCTS.map((product) => product.productId) as [
  MatrixAppStoreCreditProductId,
  ...MatrixAppStoreCreditProductId[],
];

export const MatrixAppStorePlanProductIdSchema = z.enum(PLAN_PRODUCT_IDS);
export const MatrixAppStoreCreditProductIdSchema = z.enum(CREDIT_PRODUCT_IDS);
export const MatrixAppStoreProductIdSchema = z.enum([...PLAN_PRODUCT_IDS, ...CREDIT_PRODUCT_IDS]);
export const MatrixAppStoreCreditPackSchema = z.enum(MATRIX_APP_STORE_CREDIT_PACKS);

export type MatrixAppStoreProduct =
  | { kind: "plan"; productId: MatrixAppStorePlanProductId; planSlug: MatrixHostedBillingPlanSlug; groupLevel: number }
  | { kind: "credit"; productId: MatrixAppStoreCreditProductId; pack: MatrixAppStoreCreditPack; amountUsd: number };

/** The Matrix item an App Store product sells, or undefined for any product ID outside the catalog. */
export function resolveMatrixAppStoreProduct(productId: string): MatrixAppStoreProduct | undefined {
  const plan = MATRIX_APP_STORE_PLAN_PRODUCTS.find((product) => product.productId === productId);
  if (plan) return { kind: "plan", ...plan };
  const credit = MATRIX_APP_STORE_CREDIT_PRODUCTS.find((product) => product.productId === productId);
  return credit ? { kind: "credit", ...credit } : undefined;
}

export function matrixAppStorePlanProductId(planSlug: MatrixHostedBillingPlanSlug): MatrixAppStorePlanProductId | undefined {
  return MATRIX_APP_STORE_PLAN_PRODUCTS.find((product) => product.planSlug === planSlug)?.productId;
}

export function matrixAppStoreCreditProductId(pack: MatrixAppStoreCreditPack): MatrixAppStoreCreditProductId {
  const product = MATRIX_APP_STORE_CREDIT_PRODUCTS.find((candidate) => candidate.pack === pack);
  if (!product) throw new Error("Unknown App Store credit pack");
  return product.productId;
}

/** Generic refusal codes. Clients map unknown codes to the generic purchase error (6.5). */
export const MATRIX_APP_STORE_ERROR_CODES = [
  "unavailable",
  "capacity_unavailable",
  "billed_elsewhere",
  "billed_by_app_store",
  "free_upgrade_unavailable",
  "linked_to_another_account",
  "invalid_purchase",
  "rate_limited",
] as const;
export type MatrixAppStoreErrorCode = typeof MATRIX_APP_STORE_ERROR_CODES[number];

/** The App Store subscription behind an `app_store` entitlement (status v2 only). */
export const MatrixAppStoreEntitlementSchema = z.strictObject({
  productId: MatrixAppStorePlanProductIdSchema,
  autoRenew: z.boolean(),
  expiresAt: IsoTimestampSchema.nullable(),
  inGracePeriod: z.boolean(),
  /**
   * The computer as it runs now. A plan change does not resize it, so it can
   * differ from the plan's size. Null before it is built.
   */
  machine: z.strictObject({
    vcpus: z.number().int().positive().max(1024),
    memoryGb: z.number().positive().max(4096),
    diskGb: z.number().int().positive().max(100_000),
  }).nullable().default(null),
});

/**
 * What the platform sells in the app right now (status v2, only when
 * `canPurchaseInApp`). Plans and their machine sizes come from the server's
 * catalog, so a plan that stops being sold disappears without an app update.
 * `creditPacks` is empty unless credit sales (their own flag) are on too.
 * Prices never come from here: the app shows StoreKit's localized prices.
 */
export const MatrixAppStoreOfferSchema = z.strictObject({
  plans: z.array(z.strictObject({
    planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
    productId: MatrixAppStorePlanProductIdSchema,
    machines: z.array(z.strictObject({
      regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
      vcpus: z.number().int().positive().max(1024),
      memoryGb: z.number().positive().max(4096),
      diskGb: z.number().int().positive().max(100_000),
    })).min(1).max(MATRIX_HOSTED_BILLING_REGION_SLUGS.length),
  })).max(MATRIX_APP_STORE_PLAN_PRODUCTS.length),
  creditPacks: z.array(z.strictObject({
    pack: MatrixAppStoreCreditPackSchema,
    productId: MatrixAppStoreCreditProductIdSchema,
  })).max(MATRIX_APP_STORE_CREDIT_PRODUCTS.length),
});

export type MatrixAppStoreEntitlement = z.infer<typeof MatrixAppStoreEntitlementSchema>;
export type MatrixAppStoreOffer = z.infer<typeof MatrixAppStoreOfferSchema>;
