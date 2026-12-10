import { z } from "zod/v4";
import { StoreListingIdSchema } from "./listing.js";

/**
 * Figma 79.19: a publisher's view of one live listing over a window of days. Install totals and the
 * rating also come with the publisher listing itself; this adds the daily series, where installs came
 * from and the latest ratings. Counts only, never who installed (R-OR-1 privacy).
 */
/**
 * Where an install started (R-PS-3), as the computer reports it and the platform stores it:
 * - `search`: a search result; `category`: a category page or browse list;
 * - `made_for_you`: the Made for you row; `link`: a share link to the listing;
 * - `org`: the organization's store; `other`: anywhere else, or not known.
 * Coarse on purpose: no query, no category name, no org id.
 */
export const STORE_INSTALL_SOURCES = ["search", "category", "made_for_you", "link", "org", "other"] as const;
export const StoreInstallSourceSchema = z.enum(STORE_INSTALL_SOURCES);
export type StoreInstallSource = z.infer<typeof StoreInstallSourceSchema>;

/**
 * Day semantics: a day is a UTC calendar day. An install belongs to the UTC date on which the
 * platform recorded it. `daily` has exactly `days` entries, oldest first, one per consecutive UTC
 * date ending on today's UTC date; a day without installs is present with `installs: 0`. Each
 * `date` is `YYYY-MM-DD` and names that UTC date: label it as written (or format it with
 * `timeZone: "UTC"`), never by converting it to the reader's local time. `timeZone` says so in the
 * report; the platform always sends it.
 */
export const StoreListingAnalyticsSchema = z.strictObject({
  listingId: StoreListingIdSchema,
  days: z.number().int().min(1).max(90),
  timeZone: z.literal("UTC").optional(),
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
/**
 * The only windows a report can be asked for, in UTC days ending today. A fixed few, so that no
 * window can be chosen to differ from another by one particular day.
 */
export const STORE_ANALYTICS_WINDOWS = [7, 30, 90] as const;
/**
 * R-PS-3: a source is named for a finished Monday to Sunday UTC week inside the window only when
 * it had at least this many installs in that week. Everything else is "Other": weeks not finished
 * or cut by the window, and sources under the minimum. `sources` therefore runs behind `daily`
 * (today's installs are "Other" until their week ends), and a 7 day report names no source. It is
 * what keeps two overlapping reports from giving away where a single install came from.
 */
export const STORE_ANALYTICS_SOURCE_MIN = 5;
/** The window as it arrives in a query string: one of STORE_ANALYTICS_WINDOWS. */
export const StoreAnalyticsDaysSchema = z.enum(["7", "30", "90"]).transform(Number);
