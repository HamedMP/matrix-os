import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";

/**
 * Owner-only shared-app activity (spec 2712). The owner's gateway reads it
 * from the platform with its machine credential; members and viewers never
 * receive it.
 */
export const APP_SHARE_PEOPLE_PAGE_MAX = 100;
export const APP_SHARE_REFERRERS_MAX = 10;
export const APP_SHARE_PUBLIC_UNIQUE_DAILY_CAP = 10_000;

export const AppShareActivityAppSlugSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
export const AppShareActivitySourceSchema = z.enum(["org", "invited", "public"]);
export const AppShareActivityRangeSchema = z.enum(["7", "30", "90"]);

export const AppShareActivityQuerySchema = z.strictObject({
  range: AppShareActivityRangeSchema.default("30"),
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
});

export const AppShareActivityPeopleQuerySchema = z.strictObject({
  cursor: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional(),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number)
    .pipe(z.number().int().min(1).max(APP_SHARE_PEOPLE_PAGE_MAX)).optional(),
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
});

export const AppShareActivityDeleteQuerySchema = z.strictObject({
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
});

const Count = z.number().int().min(0);
const BySource = z.strictObject({ org: Count, invited: Count, public: Count });

export const AppShareActivityResponseSchema = z.strictObject({
  rangeDays: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  /** One entry per UTC day, oldest first, zero-filled. */
  series: z.array(BySource.extend({ day: z.iso.date() })).max(90),
  totals: BySource,
  unique: z.strictObject({
    /** Named people with an open in the range whose access is still active. */
    org: Count,
    invited: Count,
    /** Sum of daily unique visitors: daily salts make visitors unlinkable across days. */
    public: Count,
    /** At least one day reached the daily cap, so `public` is a lower bound ("10,000+"). */
    publicCapped: z.boolean(),
  }),
  /** Public and private-link views by referring host; "Direct" and "Other" are buckets. */
  referrers: z.array(z.strictObject({ host: z.string().min(1).max(253), views: Count }))
    .max(APP_SHARE_REFERRERS_MAX),
});

export const AppSharePersonSchema = z.strictObject({
  source: AppShareActivitySourceSchema.exclude(["public"]),
  /** Organization display name or the invited email address; null when no longer resolvable. */
  displayName: z.string().min(1).max(254).nullable(),
  opens: Count,
  lastOpenedAt: z.iso.datetime(),
});

export const AppShareActivityPeopleResponseSchema = z.strictObject({
  people: z.array(AppSharePersonSchema).max(APP_SHARE_PEOPLE_PAGE_MAX),
  nextCursor: z.string().min(1).max(512).optional(),
});

export type AppShareActivityResponse = z.infer<typeof AppShareActivityResponseSchema>;
export type AppShareActivityPeopleResponse = z.infer<typeof AppShareActivityPeopleResponseSchema>;
