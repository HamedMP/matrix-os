import { ALIBABA_QWEN_37_PLUS_MODEL_ID, ALIBABA_QWEN_37_PLUS_PRICE, FUNDED_PRICING_CATALOG, FUNDED_PRICING_REVIEW_MAX_MS, FUNDED_SONNET_5_PRICE, GOOGLE_GEMINI_38_FLASH_MODEL_ID, GOOGLE_GEMINI_38_FLASH_PRICE, MOONSHOT_KIMI_K31_PRO_MODEL_ID, MOONSHOT_KIMI_K31_PRO_PRICE } from "@matrix-os/contracts";
import { WORKERS_AI_PRICE_SNAPSHOTS, WORKERS_AI_PRICING_VERSIONS } from "./funded-workers-pricing.js";
/** Numeric rates are immutable code snapshots; operator configuration only
 * re-attests their validity after checking the official provider price pages. */
export const FUNDED_PRICING_VERSIONS = Object.freeze({
  "anthropic/claude-sonnet-5": FUNDED_SONNET_5_PRICE.version,
  ...WORKERS_AI_PRICING_VERSIONS,
  [GOOGLE_GEMINI_38_FLASH_MODEL_ID]: GOOGLE_GEMINI_38_FLASH_PRICE.version,
  [MOONSHOT_KIMI_K31_PRO_MODEL_ID]: MOONSHOT_KIMI_K31_PRO_PRICE.version,
  [ALIBABA_QWEN_37_PLUS_MODEL_ID]: ALIBABA_QWEN_37_PLUS_PRICE.version,
});
export interface FundedPricingReview {
  canonicalModelId: keyof typeof FUNDED_PRICING_VERSIONS;
  version: string;
  reviewedAt: string;
  validThrough: string;
}
export type FundedPricingReviews = readonly Readonly<FundedPricingReview>[];
// The historical bundle still attests its unchanged rates. Gemma requires a
// new model-specific review because its price version has changed.
const BUNDLED_WORKERS_PRICING_MODEL_IDS = [
  "@cf/deepseek-ai/deepseek-v4-flash-0731",
  "@cf/zai-org/glm-5.3",
  "@cf/moonshotai/kimi-k2.7-code",
  "@cf/openai/gpt-oss-120b",
  "@cf/deepseek-ai/deepseek-v4-pro-0813",
  "@cf/qwen/qwen3.8-27b",
  "@cf/openai/gpt-oss-20b",
] as const satisfies readonly (keyof typeof WORKERS_AI_PRICE_SNAPSHOTS)[];
function canonicalTime(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error("Invalid funded AI pricing review timestamp");
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) {
    throw new Error("Invalid funded AI pricing review timestamp");
  }
  return time;
}
export function validateFundedPricingReview(review: FundedPricingReview): void {
  if (!Object.hasOwn(FUNDED_PRICING_VERSIONS, review.canonicalModelId)
    || review.version !== FUNDED_PRICING_VERSIONS[review.canonicalModelId]) {
    throw new Error("Invalid funded AI pricing review version");
  }
  const end = canonicalTime(review.validThrough);
  const duration = end - canonicalTime(review.reviewedAt);
  const rateExpiresAt = FUNDED_PRICING_CATALOG[review.canonicalModelId]?.rateExpiresAt;
  if (duration <= 0 || duration > FUNDED_PRICING_REVIEW_MAX_MS
    || (rateExpiresAt !== undefined && end > Date.parse(rateExpiresAt))) {
    throw new Error("Invalid funded AI pricing review window");
  }
}
export function readFundedPricingReviews(env: NodeJS.ProcessEnv): FundedPricingReviews {
  const models: readonly (readonly [string, keyof typeof FUNDED_PRICING_VERSIONS])[] = [
    ["SONNET", "anthropic/claude-sonnet-5"],
    ["GEMINI_38_FLASH", GOOGLE_GEMINI_38_FLASH_MODEL_ID],
    ...Object.entries(WORKERS_AI_PRICE_SNAPSHOTS).map(([id, price]) =>
      [price.prefix, id as keyof typeof WORKERS_AI_PRICE_SNAPSHOTS] as const),
  ];
  const reviews: Readonly<FundedPricingReview>[] = [];
  for (const [prefix, canonicalModelId] of models) {
    const version = env[`MATRIX_FUNDED_${prefix}_PRICING_REVIEW_VERSION`];
    const reviewedAt = env[`MATRIX_FUNDED_${prefix}_PRICING_REVIEWED_AT`];
    const validThrough = env[`MATRIX_FUNDED_${prefix}_PRICING_VALID_THROUGH`];
    // Keep the historical expired snapshot when no operator review is supplied.
    // Never create a rolling process-start validity window.
    if (version === undefined && reviewedAt === undefined && validThrough === undefined) continue;
    if (version === undefined || reviewedAt === undefined || validThrough === undefined) {
      throw new Error("Incomplete funded AI pricing review");
    }
    const review = { canonicalModelId, version, reviewedAt, validThrough };
    validateFundedPricingReview(review);
    reviews.push(Object.freeze(review));
  }
  const bundleVersion = env.MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION || undefined;
  const bundleReviewedAt = env.MATRIX_FUNDED_WORKERS_PRICING_REVIEWED_AT || undefined;
  const bundleValidThrough = env.MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH || undefined;
  if (bundleVersion !== undefined || bundleReviewedAt !== undefined || bundleValidThrough !== undefined) {
    if (bundleVersion !== "cloudflare-2026-10-15-workers-eight" || !bundleReviewedAt || !bundleValidThrough) {
      throw new Error("Invalid bundled Workers AI pricing review");
    }
    for (const canonicalModelId of BUNDLED_WORKERS_PRICING_MODEL_IDS) {
      const price = WORKERS_AI_PRICE_SNAPSHOTS[canonicalModelId];
      if (reviews.some(review => review.canonicalModelId === canonicalModelId)) {
        throw new Error("Duplicate funded AI pricing review");
      }
      const review = { canonicalModelId, version: price.version,
        reviewedAt: bundleReviewedAt, validThrough: bundleValidThrough };
      validateFundedPricingReview(review);
      reviews.push(Object.freeze(review));
    }
  }
  return Object.freeze(reviews);
}
