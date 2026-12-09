import { z } from "zod/v4";

export const BrainSourceKindSchema = z.enum(["gmail", "calendar"]);
export type BrainSourceKind = z.infer<typeof BrainSourceKindSchema>;
export const BrainSourceRefSchema = z.union([BrainSourceKindSchema, z.uuid()]);
export type BrainSourceRef = z.infer<typeof BrainSourceRefSchema>;

export const BrainSourceScopesSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("gmail"), headers: z.boolean(), receiptBodies: z.boolean(), frequentContactBodies: z.boolean() }),
  z.strictObject({ kind: z.literal("calendar"), events: z.boolean() }),
]);
export type BrainSourceScopes = z.infer<typeof BrainSourceScopesSchema>;
export const BrainSourceRevisionSchema = z.strictObject({ baseRevision: z.number().int().positive().max(2_147_483_646) });
export const BrainSourceConsentRequestSchema = BrainSourceRevisionSchema.extend({ scopes: BrainSourceScopesSchema });
export const BrainSourceStatusSchema = z.enum([
  "not_connected", "consent_required", "queued", "running", "paused", "slow", "partial", "complete", "failed", "forget_pending", "forgetting",
]);
export const BrainSourceErrorSchema = z.enum(["unavailable", "timeout", "access_not_revoked", "move_pending", "note_unverified"]);
export const BrainSourceSchema = z.strictObject({
  id: z.uuid().nullable(),
  kind: BrainSourceKindSchema,
  status: BrainSourceStatusSchema,
  revision: z.number().int().positive().nullable(),
  scopes: BrainSourceScopesSchema.nullable(),
  items: z.number().int().nonnegative(),
  discovered: z.number().int().nonnegative(),
  lastSyncAt: z.iso.datetime().nullable(),
  error: BrainSourceErrorSchema.nullable(),
});
export type BrainSource = z.infer<typeof BrainSourceSchema>;
export const BrainSourcesProgressSchema = z.strictObject({
  sources: z.array(BrainSourceSchema).max(2),
  complete: z.number().int().nonnegative().max(2),
  total: z.number().int().nonnegative().max(2),
  partial: z.boolean(),
});
export type BrainSourcesProgress = z.infer<typeof BrainSourcesProgressSchema>;

const count = z.number().int().nonnegative();
export const BrainForgetCountsSchema = z.strictObject({
  items: count, people: count, subscriptions: count, dates: count, appRows: count, reminders: count, accessGrant: z.union([z.literal(0), z.literal(1)]),
});
export type BrainForgetCounts = z.infer<typeof BrainForgetCountsSchema>;
export const BrainForgetPreviewSchema = z.strictObject({
  revision: z.number().int().positive(), counts: BrainForgetCountsSchema, nothingLearned: z.boolean(),
});
export const BrainForgetPendingSchema = z.strictObject({
  revision: z.number().int().positive(), undoUntil: z.iso.datetime(),
});
