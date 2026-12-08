import { z } from "zod/v4";

/**
 * Referrals (spec 2793 R-REF-1..4; Figma 81.13 `3210:187000`). "Give $5, get
 * $5": the friend's credit when their free computer is ready, the referrer's
 * when the friend is activated, both through the `referral` campaign; the
 * referrer is capped at $50 per calendar month. Q17: random codes.
 */
export const REFERRAL_CODE_PATTERN = /^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$/;
export const ReferralCodeSchema = z.string().regex(REFERRAL_CODE_PATTERN);

export const REFERRAL_FRIEND_MICROUSD = 5_000_000;
export const REFERRAL_REFERRER_MICROUSD = 5_000_000;
export const REFERRAL_MONTHLY_CAP_MICROUSD = 50_000_000;

export const ReferralSummarySchema = z.strictObject({
  code: ReferralCodeSchema,
  link: z.url().max(200),
  /** Sign-ups with this code. */
  invited: z.number().int().min(0),
  /** Of those, computer ready. */
  joined: z.number().int().min(0),
  /** Sum of rewards granted to the referrer. */
  earnedMicrousd: z.number().int().min(0),
  friendMicrousd: z.number().int().min(0),
  referrerMicrousd: z.number().int().min(0),
  monthlyCapMicrousd: z.number().int().min(0),
});
export type ReferralSummary = z.infer<typeof ReferralSummarySchema>;

export const ReferralAttachRequestSchema = z.strictObject({ code: ReferralCodeSchema });
export const ReferralAttachResponseSchema = z.strictObject({
  state: z.enum(["attached", "already_attached", "rejected"]),
});
export type ReferralAttachResponse = z.infer<typeof ReferralAttachResponseSchema>;
