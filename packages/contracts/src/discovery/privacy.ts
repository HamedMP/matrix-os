import { z } from "zod/v4";
import { FindingIdSchema, NameRevealIdSchema, ParticipantIdSchema } from "./ids.js";
import { DELETE_CONFIRMATION } from "./session.js";
import { DiscoverySettingsSchema } from "./settings.js";

/** R38b People and roles: the labels R12 attribution uses. */
export const ParticipantRowSchema = z.strictObject({
  id: ParticipantIdSchema,
  kind: z.enum(["member", "external"]),
  displayName: z.string().max(120),
  roleLabel: z.string().max(60),
  teamLabel: z.string().max(60),
  labelsRevision: z.number().int().positive(),
  shared: z.number().int().nonnegative(),
});
export type ParticipantRow = z.infer<typeof ParticipantRowSchema>;
export const ParticipantListSchema = z.strictObject({ items: z.array(ParticipantRowSchema).max(5_000) });

export const UpdateParticipantLabelsSchema = z.strictObject({
  baseRevision: z.number().int().positive(),
  roleLabel: z.string().trim().max(60),
  teamLabel: z.string().trim().max(60),
});

export const UpdateSettingsRequestSchema = z.strictObject({
  baseRevision: z.number().int().positive(),
  settings: DiscoverySettingsSchema.omit({ revision: true }),
});

export const ConsentCountsSchema = z.strictObject({
  agreed: z.number().int().nonnegative(),
  declined: z.number().int().nonnegative(),
  withdrawn: z.number().int().nonnegative(),
});

export const PrivacyOverviewSchema = z.strictObject({
  settings: DiscoverySettingsSchema,
  consents: ConsentCountsSchema,
  dataLocation: z.string().max(160),
});
export type PrivacyOverview = z.infer<typeof PrivacyOverviewSchema>;

/** Erase a person (R39) and withdraw (R43) need the typed confirmation. */
export const EraseRequestSchema = z.strictObject({ confirm: z.literal(DELETE_CONFIRMATION) });

export const NAME_REVEAL_REASON_MAX = 300;
export const NameRevealRequestSchema = z.strictObject({ reason: z.string().trim().min(1).max(NAME_REVEAL_REASON_MAX) });

/** What the organiser sees per finding: counts only; never who declined or why. */
export const NameRevealSummarySchema = z.strictObject({
  findingId: FindingIdSchema,
  asked: z.number().int().nonnegative(),
  revealed: z.number().int().nonnegative(),
  declined: z.number().int().nonnegative(),
});

/** What the person sees (78.7c): the request, its reason, and the quote it is about. */
export const MyNameRequestSchema = z.strictObject({
  id: NameRevealIdSchema,
  status: z.enum(["asked", "revealed", "declined"]),
  reason: z.string().max(NAME_REVEAL_REASON_MAX),
  statement: z.string().max(300),
  interviewTitle: z.string().max(120),
  askedAt: z.iso.datetime(),
});
export type MyNameRequest = z.infer<typeof MyNameRequestSchema>;
export const MyNameRequestListSchema = z.strictObject({ items: z.array(MyNameRequestSchema).max(200) });

export const NameRevealDecisionSchema = z.strictObject({ decision: z.enum(["revealed", "declined"]) });

export const NAME_REVEAL_EXPIRY_DAYS = 14;
