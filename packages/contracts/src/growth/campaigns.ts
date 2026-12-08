import { z } from "zod/v4";

/**
 * Promotion campaigns and the free AI policy (spec 2793 R-CR-1..4, ENG-275).
 * Money is integer micro-USD. Every patch carries the revision it was based on.
 */
// Includes ids issued by the legacy environment-configured promotions.
export const CAMPAIGN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;
export const CampaignIdSchema = z.string().regex(CAMPAIGN_ID_PATTERN);
const MicrousdSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const CampaignAudienceSchema = z.enum(["free", "paid", "referral"]);
export const CampaignStateSchema = z.enum(["active", "paused", "ended"]);

export const CampaignSchema = z.strictObject({
  campaignId: CampaignIdSchema,
  audience: CampaignAudienceSchema,
  amountMicrousd: MicrousdSchema.min(1),
  budgetMicrousd: MicrousdSchema,
  maxClaims: z.number().int().min(0).max(10_000_000),
  claimedCount: z.number().int().min(0),
  claimedMicrousd: MicrousdSchema,
  state: CampaignStateSchema,
  validFrom: z.iso.datetime(),
  validUntil: z.iso.datetime().nullable(),
  /** Null means the credit never expires. */
  creditTtlDays: z.number().int().min(1).max(3650).nullable(),
  revision: z.number().int().min(1),
});
export type Campaign = z.infer<typeof CampaignSchema>;

export const CampaignCreateSchema = z.strictObject({
  campaignId: CampaignIdSchema,
  audience: CampaignAudienceSchema,
  amountMicrousd: z.number().int().min(1).max(1_000_000_000),
  budgetMicrousd: MicrousdSchema,
  maxClaims: z.number().int().min(0).max(10_000_000),
  validFrom: z.iso.datetime().optional(),
  validUntil: z.iso.datetime().nullable().optional(),
  creditTtlDays: z.number().int().min(1).max(3650).nullable().optional(),
});
export type CampaignCreate = z.infer<typeof CampaignCreateSchema>;

/** Budget and claim cap may only grow below what is already claimed by the DB CHECKs. */
export const CampaignPatchSchema = z.strictObject({
  baseRevision: z.number().int().min(1),
  state: CampaignStateSchema.optional(),
  budgetMicrousd: MicrousdSchema.optional(),
  maxClaims: z.number().int().min(0).max(10_000_000).optional(),
  validUntil: z.iso.datetime().nullable().optional(),
});
export type CampaignPatch = z.infer<typeof CampaignPatchSchema>;

export const FreeAiPolicySchema = z.strictObject({
  /** Null keeps today's behaviour (Q1): no per-owner daily cap on promotional credit. */
  dailyOwnerCapMicrousd: MicrousdSchema.nullable(),
  starterCampaignId: CampaignIdSchema.nullable(),
  revision: z.number().int().min(1),
});
export type FreeAiPolicy = z.infer<typeof FreeAiPolicySchema>;

export const FreeAiPolicyPatchSchema = z.strictObject({
  baseRevision: z.number().int().min(1),
  dailyOwnerCapMicrousd: MicrousdSchema.nullable().optional(),
  starterCampaignId: CampaignIdSchema.nullable().optional(),
});

/** Figma 81.4/81.8 values (Q1 accepted): $5 starter, $1.00 per UTC day. */
export const FIGMA_FREE_STARTER_MICROUSD = 5_000_000;
export const FIGMA_FREE_DAILY_CAP_MICROUSD = 1_000_000;
export const FREE_STARTER_CAMPAIGN_ID = "free-starter";
