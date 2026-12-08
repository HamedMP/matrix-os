import { z } from "zod/v4";
import { GrowthRegionIdSchema, WaitlistEtaSchema, WAITLIST_MAX_ENTRIES_PER_REGION } from "#growth/capacity";
import { HoldViewSchema } from "#growth/holds";

/**
 * The free-plan waitlist (spec 2793 R-WL-2, R-WL-4; Figma 81.1 `3209:183576`).
 * Joining needs a signed-in owner with a verified primary email; each owner
 * holds at most one active entry per region.
 */

/** R-WL-4: a fixed enum with no preselection (Figma's "Most recent" placeholder is a design bug). */
export const WAITLIST_USE_CASES = ["coding", "automation", "personal_assistant", "team", "other"] as const;
export const WaitlistUseCaseSchema = z.enum(WAITLIST_USE_CASES);
export type WaitlistUseCase = z.infer<typeof WaitlistUseCaseSchema>;

export const WAITLIST_USE_CASE_LABELS: Record<WaitlistUseCase, string> = {
  coding: "Coding",
  automation: "Automation",
  personal_assistant: "Personal assistant",
  team: "My team",
  other: "Something else",
};

export const WaitlistEntryStatusSchema = z.enum(["waiting", "invited", "claimed", "expired", "removed"]);
export type WaitlistEntryStatus = z.infer<typeof WaitlistEntryStatusSchema>;

export const WaitlistJoinRequestSchema = z.strictObject({
  region: GrowthRegionIdSchema,
  useCase: WaitlistUseCaseSchema,
});
export type WaitlistJoinRequest = z.infer<typeof WaitlistJoinRequestSchema>;

export const WaitlistLeaveQuerySchema = z.strictObject({
  region: GrowthRegionIdSchema,
});

export const WaitlistEntrySchema = z.strictObject({
  id: z.uuid(),
  region: z.strictObject({ id: GrowthRegionIdSchema, label: z.string().min(1).max(64) }),
  useCase: WaitlistUseCaseSchema,
  status: WaitlistEntryStatusSchema,
  /** 1-based position among waiting entries in the region; absent once invited or done. */
  position: z.number().int().min(1).max(WAITLIST_MAX_ENTRIES_PER_REGION).optional(),
  eta: WaitlistEtaSchema,
  joinedAt: z.iso.datetime(),
  /** Present once invited: the in-app path to 81.2 when no email was sent (R-WL-5, Q14). */
  hold: HoldViewSchema.optional(),
});
export type WaitlistEntry = z.infer<typeof WaitlistEntrySchema>;

export const MyWaitlistSchema = z.strictObject({
  entries: z.array(WaitlistEntrySchema).max(16),
});
export type MyWaitlist = z.infer<typeof MyWaitlistSchema>;
