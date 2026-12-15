import { z } from "zod/v4";

/**
 * Free-plan region capacity (spec 2793 R-WL-1, R-WL-3; Figma 81.1 `3209:183576`).
 * The platform answers whether a region still admits free computers and, when it
 * does not, what the waitlist would look like for this owner.
 */

/** `eu-de`, `us-east`: two lower-case letters, a dash, then a short name. */
export const GROWTH_REGION_ID_PATTERN = /^[a-z]{2}-[a-z0-9-]{1,30}$/;
export const GrowthRegionIdSchema = z.string().regex(GROWTH_REGION_ID_PATTERN);
export type GrowthRegionId = z.infer<typeof GrowthRegionIdSchema>;

/** The region seeded from the current env cap; the only metal region today. */
export const DEFAULT_FREE_REGION_ID = "eu-de";

/** Below this many claims in the last 7 days the ETA reads "We'll let you know" (R-WL-3). */
export const WAITLIST_ETA_MIN_SAMPLES = 20;
/** The waitlist stops taking entries beyond this many per region (spec §11). */
export const WAITLIST_MAX_ENTRIES_PER_REGION = 10_000;

/** An ETA is either a band computed from real claims or an honest "we'll email you". */
export const WaitlistEtaSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("band"),
    band: z.enum(["under_1_day", "under_3_days", "under_1_week", "over_1_week"]),
    samples: z.number().int().min(WAITLIST_ETA_MIN_SAMPLES).max(1_000_000),
  }),
  z.strictObject({ kind: z.literal("email") }),
]);
export type WaitlistEta = z.infer<typeof WaitlistEtaSchema>;

export const FreeRegionStateSchema = z.enum(["open", "full", "closed"]);
export type FreeRegionState = z.infer<typeof FreeRegionStateSchema>;

export const FreeCapacitySchema = z.strictObject({
  region: z.strictObject({
    id: GrowthRegionIdSchema,
    label: z.string().min(1).max(64),
  }),
  state: FreeRegionStateSchema,
  /** The position this owner would take if they joined now; absent when the region is open. */
  wouldBePosition: z.number().int().min(1).max(WAITLIST_MAX_ENTRIES_PER_REGION + 1).optional(),
  eta: WaitlistEtaSchema,
  /** True when the region's waitlist itself is full ("Waitlist full, check back"). */
  waitlistFull: z.boolean(),
  /** The owner's verified primary email, shown read-only (R-WL-1); null when unverified. */
  accountEmail: z.email().max(254).nullable(),
  computedAt: z.iso.datetime(),
});
export type FreeCapacity = z.infer<typeof FreeCapacitySchema>;

export const FreeCapacityQuerySchema = z.strictObject({
  region: GrowthRegionIdSchema.optional(),
});

/** Days per ETA band, from the median wait of recent claims. */
export type WaitlistEtaBand = Extract<WaitlistEta, { kind: "band" }>["band"];

export function etaBandForMedianWaitHours(hours: number): WaitlistEtaBand {
  if (hours < 24) return "under_1_day";
  if (hours < 72) return "under_3_days";
  if (hours < 168) return "under_1_week";
  return "over_1_week";
}

/** Human copy for an ETA ("Usually under 3 days · Europe"); never a number without samples. */
export function describeWaitlistEta(eta: WaitlistEta, regionLabel: string): string {
  // Invites arrive in the app (Q14: no mail provider yet), so the copy does not promise email.
  if (eta.kind === "email") return "We'll let you know";
  const label = {
    under_1_day: "Usually under a day",
    under_3_days: "Usually under 3 days",
    under_1_week: "Usually under a week",
    over_1_week: "Usually more than a week",
  }[eta.band];
  return `${label} · ${regionLabel}`;
}
