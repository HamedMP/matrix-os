import { z } from "zod/v4";
import { StoreListingIdSchema } from "./listing.js";

/**
 * Figma 79.19: a publisher's view of one live listing over a window of days. Install totals and the
 * rating also come with the publisher listing itself; this adds the daily series, where installs came
 * from and the latest ratings. Counts only, never who installed (R-OR-1 privacy).
 */
export const StoreListingAnalyticsSchema = z.strictObject({
  listingId: StoreListingIdSchema,
  days: z.number().int().min(1).max(90),
  installs: z.strictObject({
    total: z.number().int().min(0),
    /** Change against the previous window, as a fraction (0.18 = +18%); null without a previous window. */
    change: z.number().min(-1).max(100).nullable(),
  }),
  daily: z.array(z.strictObject({ date: z.iso.date(), installs: z.number().int().min(0) })).max(90),
  sources: z.array(z.strictObject({ label: z.string().min(1).max(60), share: z.number().min(0).max(1) })).max(8),
  latestRatings: z.array(z.strictObject({
    stars: z.number().int().min(1).max(5),
    text: z.string().max(280).nullable(),
    at: z.iso.datetime(),
  })).max(5),
});
export type StoreListingAnalytics = z.infer<typeof StoreListingAnalyticsSchema>;

/** R-PS-3: analytics cover the last 30 days unless another window is asked for. */
export const STORE_ANALYTICS_DEFAULT_DAYS = 30;
/** R-PS-3: a source with fewer installs than this in the window is folded into "Other". */
export const STORE_ANALYTICS_SOURCE_MIN = 5;
/** The window as it arrives in a query string: whole days, 1 to 90. */
export const StoreAnalyticsDaysSchema = z.string().regex(/^[1-9]\d?$/).transform(Number).pipe(z.int().min(1).max(90));
