import { z } from "zod/v4";

/**
 * Stable client error codes for every WS-16 route (spec 2793 §8). Clients get a
 * code and a generic message; provider names, Postgres errors and Zod issues
 * stay in server logs.
 */
export const GROWTH_ERROR_CODES = [
  "capacity_full",
  "capacity_unavailable",
  "waitlist_full",
  "hold_expired",
  "hold_claim_pending",
  "campaign_exhausted",
  "daily_limit",
  "abuse_paused",
  "resume_refused",
  "import_too_large",
  "import_disk_full",
  "import_invalid_archive",
  "gmail_limited_beta",
  "email_unverified",
  "invalid_request",
  "not_found",
  "conflict",
  "forbidden",
  "rate_limited",
  "unauthorized",
  "unavailable",
] as const;
export const GrowthErrorCodeSchema = z.enum(GROWTH_ERROR_CODES);
export type GrowthErrorCode = z.infer<typeof GrowthErrorCodeSchema>;

export const GrowthErrorBodySchema = z.strictObject({
  error: z.string().min(1).max(120),
  code: GrowthErrorCodeSchema,
});
export type GrowthErrorBody = z.infer<typeof GrowthErrorBodySchema>;

/** Generic copy per code; the only strings a surface may show for a growth error. */
export const GROWTH_ERROR_MESSAGES: Record<GrowthErrorCode, string> = {
  capacity_full: "Free computers in this region are full.",
  capacity_unavailable: "Capacity is unavailable right now. Try again.",
  waitlist_full: "Waitlist full, check back soon.",
  hold_expired: "This invite has expired.",
  hold_claim_pending: "Your invite may still be processing. Try again shortly.",
  campaign_exhausted: "This credit offer has ended.",
  daily_limit: "You've used today's free credit.",
  abuse_paused: "Your free computer is paused.",
  resume_refused: "We couldn't resume your computer.",
  import_too_large: "That file is too large to import.",
  import_disk_full: "Your computer doesn't have room for this import.",
  import_invalid_archive: "That file isn't a valid export.",
  gmail_limited_beta: "Gmail is in limited beta.",
  email_unverified: "Verify your email address first.",
  invalid_request: "Something in that request wasn't valid.",
  not_found: "Not found.",
  conflict: "This changed. Open it again to review the latest version.",
  forbidden: "You can't do that.",
  rate_limited: "Too many requests. Try again in a minute.",
  unauthorized: "Sign in to continue.",
  unavailable: "This is unavailable right now. Try again.",
};

/** Maps any server string to an allowlisted message; unknown codes fall back to the generic one. */
export function growthErrorMessage(code: unknown): string {
  const parsed = GrowthErrorCodeSchema.safeParse(code);
  return parsed.success ? GROWTH_ERROR_MESSAGES[parsed.data] : GROWTH_ERROR_MESSAGES.unavailable;
}
