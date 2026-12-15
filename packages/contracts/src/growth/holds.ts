import { z } from "zod/v4";
import { GrowthRegionIdSchema } from "#growth/capacity";

/**
 * Waitlist holds and claims (spec 2793 R-WL-5..7; Figma 81.2 `3209:183623`).
 * A hold reserves a free computer for 48 h. The claim link carries a 32-byte
 * token (43 base64url characters); a signed-in owner can also claim their own
 * hold in-app by region.
 */
export const CLAIM_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;
export const ClaimTokenSchema = z.string().regex(CLAIM_TOKEN_REGEX);

export const HoldStateSchema = z.enum(["held", "claimed", "used", "expired"]);
export type HoldState = z.infer<typeof HoldStateSchema>;

export const HoldViewSchema = z.strictObject({
  region: z.strictObject({ id: GrowthRegionIdSchema, label: z.string().min(1).max(64) }),
  state: HoldStateSchema,
  expiresAt: z.iso.datetime(),
  /** Platform time at the read, for client countdown offset. */
  serverNow: z.iso.datetime().optional(),
  /** Starter credit from the active campaign (A3); absent until campaigns are on. */
  starterCreditMicrousd: z.number().int().min(0).max(1_000_000_000).optional(),
  /** WS-15's configured sleep threshold, in minutes. */
  sleepAfterMinutes: z.number().int().min(1).max(10_080).optional(),
});
export type HoldView = z.infer<typeof HoldViewSchema>;

export const HoldClaimRequestSchema = z.union([
  z.strictObject({ token: ClaimTokenSchema }),
  z.strictObject({ region: GrowthRegionIdSchema }),
]);
export type HoldClaimRequest = z.infer<typeof HoldClaimRequestSchema>;

/** After a claim the client starts the existing free provisioning (L4.3); there is no payment step. */
export const HoldClaimResponseSchema = z.strictObject({
  state: z.literal("claimed"),
  region: GrowthRegionIdSchema,
  next: z.literal("provision_free"),
});
export type HoldClaimResponse = z.infer<typeof HoldClaimResponseSchema>;

/** Remaining time as "47 h 12 min"; never negative. */
export function formatHoldRemaining(expiresAt: string, nowMs: number): string {
  const remaining = Math.max(0, Date.parse(expiresAt) - nowMs);
  const totalMinutes = Math.floor(remaining / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours} h ${minutes} min` : `${minutes} min`;
}
