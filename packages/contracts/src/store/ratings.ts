import { z } from "zod/v4";
import { StoreCursorSchema } from "./catalog.js";

export const StoreRatingSetSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("rate"), rating: z.number().int().min(1).max(5), review: z.string().trim().max(500).nullable() }),
]);
export type StoreRatingSet = z.infer<typeof StoreRatingSetSchema>;

export const StoreRatingSummarySchema = z.strictObject({ average: z.number().min(0).max(5), count: z.number().int().min(0) });

export const StoreReviewPageSchema = z.strictObject({
  rating: StoreRatingSummarySchema,
  items: z.array(z.strictObject({ rating: z.number().int().min(1).max(5), review: z.string().max(500), updatedAt: z.iso.datetime() })).max(20),
  nextCursor: StoreCursorSchema.nullable(),
});
export type StoreReviewPage = z.infer<typeof StoreReviewPageSchema>;

export const StoreInstallRecordSchema = z.strictObject({
  listingId: z.string().regex(/^[a-z0-9][a-z0-9:_-]{0,95}$/),
  source: z.enum(["search", "category", "made_for_you", "link", "org", "other"]),
});
