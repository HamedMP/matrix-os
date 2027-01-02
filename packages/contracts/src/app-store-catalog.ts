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
  "purchase_in_progress",
] as const;
export type MatrixAppStoreErrorCode = typeof MATRIX_APP_STORE_ERROR_CODES[number];

/** A signed transaction is an Apple JWS; restore sends at most this many at once. */
export const MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH = 16 * 1024;
export const MATRIX_APP_STORE_MAX_RESTORED_TRANSACTIONS = 20;

const SignedTransactionSchema = z.string().min(1).max(MATRIX_APP_STORE_MAX_SIGNED_TRANSACTION_LENGTH);
const PurchaseCountSchema = z.number().int().nonnegative().max(MATRIX_APP_STORE_MAX_RESTORED_TRANSACTIONS);

/** The intents a device keeps for an account: the newest and the ones it replaced. */
export const MATRIX_APP_STORE_MAX_KEPT_INTENTS = 10;

/**
 * `POST /billing/app-store/intents`. A plan change sends the subscription
 * StoreKit holds on this device, which Apple changes in place; a first
 * purchase sends none. An owner has one plan purchase outstanding at a time:
 * the device that holds it names it in `replacesIntentId` to start another,
 * and any other device is refused `purchase_in_progress`. A plan purchase
 * sends the `intentId` the device made and kept before asking, so it can give
 * the intent back even when the answer is lost. `notBoughtIntentIds` are
 * intents of the device that StoreKit never charged (an answer lost before
 * Apple's sheet, or proved not bought with the give-back unanswered): they are
 * given back first, whatever this request's answer.
 */
export const MatrixAppStoreIntentRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("plan"),
    planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
    regionSlug: z.enum(MATRIX_HOSTED_BILLING_REGION_SLUGS),
    originalTransactionId: z.string().regex(/^[0-9]{1,32}$/).optional(),
    replacesIntentId: z.uuid().optional(),
    intentId: z.uuid().optional(),
    notBoughtIntentIds: z.array(z.uuid()).max(MATRIX_APP_STORE_MAX_KEPT_INTENTS).optional(),
  }),
  z.strictObject({ kind: z.literal("credit"), pack: MatrixAppStoreCreditPackSchema }),
]);

/** The product to buy and the owner's token, which every in-app purchase carries back. */
export const MatrixAppStoreIntentSchema = z.strictObject({
  intentId: z.uuid(),
  productId: MatrixAppStoreProductIdSchema,
  appAccountToken: z.uuid(),
});

/**
 * `POST /billing/app-store/intents/release`: StoreKit proved nothing was
 * bought for this plan intent (cancelled, failed, or a downgrade Apple
 * schedules), so another device or the free plan may go ahead.
 */
export const MatrixAppStoreReleaseRequestSchema = z.strictObject({ intentId: z.uuid() });
/**
 * `released` is false when the intent was no longer outstanding. Giving back an
 * intent that replaced another reopens that one while its purchase can still
 * arrive; `reopenedIntentId` names it, and the device holds it again.
 */
export const MatrixAppStoreReleaseResultSchema = z.strictObject({ released: z.boolean(), reopenedIntentId: z.uuid().nullable() });

/** `POST /billing/app-store/transactions`: a purchase the app made, or one StoreKit redelivered. */
export const MatrixAppStoreTransactionRequestSchema = z.strictObject({
  signedTransaction: SignedTransactionSchema,
  intentId: z.uuid().optional(),
});

/**
 * The app finishes a transaction only after `active`, `credited` or
 * `already_processed`. `unclaimed` waits for Restore; `pending` waits for
 * support.
 */
export const MATRIX_APP_STORE_TRANSACTION_STATUSES = [
  "active",
  "pending",
  "credited",
  "already_processed",
  "unclaimed",
] as const;
export const MatrixAppStoreTransactionResultSchema = z.strictObject({
  status: z.enum(MATRIX_APP_STORE_TRANSACTION_STATUSES),
});

/**
 * `POST /billing/app-store/restore`: current entitlements plus unfinished
 * transactions. `claim` is the owner's answer to the app's question naming
 * this account: only then is a purchase with no account yet linked to it.
 */
export const MatrixAppStoreRestoreRequestSchema = z.strictObject({
  signedTransactions: z.array(SignedTransactionSchema).max(MATRIX_APP_STORE_MAX_RESTORED_TRANSACTIONS),
  claim: z.boolean().optional(),
});

/**
 * Counts only, never which account holds a purchase. `pending` items finish
 * later. `notApplied`: Apple charged and this account could not take it
 * (support settles it). `unclaimed`: no account holds it yet; the app asks
 * before it sends Restore again with `claim`.
 */
export const MatrixAppStoreRestoreResultSchema = z.strictObject({
  restored: PurchaseCountSchema,
  linkedElsewhere: PurchaseCountSchema,
  nothingFound: PurchaseCountSchema,
  pending: PurchaseCountSchema,
  notApplied: PurchaseCountSchema.default(0),
  unclaimed: PurchaseCountSchema.default(0),
});

/** The body of a refusal: a generic message and one of the codes above. */
export const MatrixAppStoreRefusalSchema = z.looseObject({ code: z.string().max(64) });

/**
 * What the app reads from the answers above. Loose on purpose: a field or a
 * transaction status a newer server adds must not break a shipped build,
 * which keeps a transaction with a status it does not know unfinished. The
 * server answers the strict shapes above (`satisfies` their types).
 */
export const MatrixAppStoreIntentAnswerSchema = MatrixAppStoreIntentSchema.loose();
export const MatrixAppStoreTransactionAnswerSchema = z.looseObject({ status: z.string().min(1).max(64) });
export const MatrixAppStoreRestoreAnswerSchema = MatrixAppStoreRestoreResultSchema.loose();
export const MatrixAppStoreReleaseAnswerSchema = MatrixAppStoreReleaseResultSchema.extend({ reopenedIntentId: z.uuid().nullable().catch(null) }).loose();

export type MatrixAppStoreIntentRequest = z.infer<typeof MatrixAppStoreIntentRequestSchema>;
export type MatrixAppStoreIntent = z.infer<typeof MatrixAppStoreIntentSchema>;
export type MatrixAppStoreTransactionRequest = z.infer<typeof MatrixAppStoreTransactionRequestSchema>;
export type MatrixAppStoreTransactionStatus = typeof MATRIX_APP_STORE_TRANSACTION_STATUSES[number];
export type MatrixAppStoreTransactionResult = z.infer<typeof MatrixAppStoreTransactionResultSchema>;
export type MatrixAppStoreRestoreRequest = z.infer<typeof MatrixAppStoreRestoreRequestSchema>;
export type MatrixAppStoreRestoreResult = z.infer<typeof MatrixAppStoreRestoreResultSchema>;
export type MatrixAppStoreReleaseRequest = z.infer<typeof MatrixAppStoreReleaseRequestSchema>;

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
 * Status v3 adds the scheduled plan change. It has its own version because
 * installed apps parse the v2 shape strictly.
 */
export const MatrixAppStoreEntitlementV3Schema = MatrixAppStoreEntitlementSchema.extend({
  /**
   * The plan the next renewal moves to (Apple applies a smaller plan then).
   * Null when the plan renews as it is, or renewal is off.
   */
  renewalPlanSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS).nullable().default(null),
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
export type MatrixAppStoreEntitlementV3 = z.infer<typeof MatrixAppStoreEntitlementV3Schema>;
export type MatrixAppStoreOffer = z.infer<typeof MatrixAppStoreOfferSchema>;
