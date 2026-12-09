import { z } from "zod/v4";

/**
 * Credit state for 81.8 (spec 2793 R-CR-5, R-CR-6). Integer micro-USD; the
 * owner's own numbers only. `growth.credit` on the event stream carries the
 * same shape.
 */
const Microusd = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const CreditStateSchema = z.strictObject({
  /** Promotional (starter, referral) credit left across the owner's computers. */
  promotionalRemainingMicrousd: Microusd,
  /** The promotional credit granted so far; the 15 % threshold is of this. */
  promotionalGrantedMicrousd: Microusd,
  addonRemainingMicrousd: Microusd,
  /** True only when every add-on grant the ledger holds has no expiry. */
  addonNeverExpires: z.boolean(),
  /** Null when the free plan has no daily cap (paid plans, or Q1 off). */
  dailyCapMicrousd: Microusd.nullable(),
  spentTodayMicrousd: Microusd,
  /** Next UTC midnight: when the daily cap resets. */
  resetAt: z.iso.datetime(),
  computedAt: z.iso.datetime(),
});
export type CreditState = z.infer<typeof CreditStateSchema>;

export const LOW_CREDIT_FLOOR_MICROUSD = 1_000_000;
export const LOW_CREDIT_FRACTION = 0.15;
export const ADD_CREDIT_MICROUSD = 10_000_000;

export const DailyLimitActionSchema = z.enum(["wait", "add_credit", "own_key", "upgrade_starter"]);
export type DailyLimitAction = z.infer<typeof DailyLimitActionSchema>;
