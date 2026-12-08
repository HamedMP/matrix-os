import { z } from "zod/v4";

/**
 * Things Brain learned from sources (spec 7B-L2, table brain_entities). Every entity starts as a
 * candidate; nothing is confirmed before the owner says "Looks right" (O-4). Extraction is
 * deterministic and local (S-7): no model sees source content.
 */
export const BRAIN_ENTITY_KINDS = ["person", "subscription", "important_date", "recurring"] as const;
export const BrainEntityKindSchema = z.enum(BRAIN_ENTITY_KINDS);
export type BrainEntityKind = z.infer<typeof BrainEntityKindSchema>;

export const BrainEntityStatusSchema = z.enum(["candidate", "confirmed", "dismissed"]);
export type BrainEntityStatus = z.infer<typeof BrainEntityStatusSchema>;

export const BRAIN_ENTITY_EVIDENCE_MAX = 8;
export const BrainEvidenceKindSchema = z.enum(["receipt", "renewal", "invoice", "usage", "sent_mail", "calendar", "note"]);
export type BrainEvidenceKind = z.infer<typeof BrainEvidenceKindSchema>;

/** A pointer to the source item behind a fact; never the item's content. */
export const BrainEvidenceSchema = z.object({
  itemId: z.string().min(1).max(200),
  kind: BrainEvidenceKindSchema,
  at: z.iso.datetime(),
});
export type BrainEvidence = z.infer<typeof BrainEvidenceSchema>;

/** ISO 4217 code; amounts are never converted or summed across currencies (A-1). */
export const BrainCurrencySchema = z.string().regex(/^[A-Z]{3}$/);
export const BrainCadenceSchema = z.enum(["weekly", "monthly", "yearly", "unknown"]);
export type BrainCadence = z.infer<typeof BrainCadenceSchema>;

export const BrainSubscriptionDataSchema = z.object({
  name: z.string().min(1).max(120),
  domain: z.string().min(1).max(253),
  /** Minor units (cents), so totals stay exact. */
  amountMinor: z.number().int().nonnegative().nullable(),
  currency: BrainCurrencySchema.nullable(),
  cadence: BrainCadenceSchema,
  nextRenewal: z.iso.date().nullable(),
  /** Only with a usage signal; otherwise null and the app shows "—" (A-1). */
  lastUsedAt: z.iso.datetime().nullable(),
});
export const BrainPersonDataSchema = z.object({
  name: z.string().min(1).max(120),
  email: z.string().max(254).nullable(),
  relation: z.string().max(80).nullable(),
  sentCount: z.number().int().nonnegative(),
});
export const BrainImportantDateDataSchema = z.object({
  label: z.string().min(1).max(120),
  person: z.string().max(120).nullable(),
  kind: z.enum(["birthday", "anniversary", "other"]),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  year: z.number().int().min(1900).max(2100).nullable(),
});
export const BrainRecurringDataSchema = z.object({
  title: z.string().min(1).max(200),
  cadence: BrainCadenceSchema,
  weekday: z.number().int().min(0).max(6).nullable(),
  nextAt: z.iso.datetime().nullable(),
});

const base = {
  id: z.string().uuid(),
  status: BrainEntityStatusSchema,
  evidence: z.array(BrainEvidenceSchema).max(BRAIN_ENTITY_EVIDENCE_MAX),
  revision: z.number().int().positive(),
};
export const BrainEntitySchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("subscription"), data: BrainSubscriptionDataSchema }),
  z.object({ ...base, kind: z.literal("person"), data: BrainPersonDataSchema }),
  z.object({ ...base, kind: z.literal("important_date"), data: BrainImportantDateDataSchema }),
  z.object({ ...base, kind: z.literal("recurring"), data: BrainRecurringDataSchema }),
]);
export type BrainEntity = z.infer<typeof BrainEntitySchema>;

export const BrainEntityListQuerySchema = z.object({
  kind: BrainEntityKindSchema.optional(),
  status: BrainEntityStatusSchema.optional(),
  /** Page size; the next page starts at `nextCursor` of the previous answer. */
  limit: z.coerce.number().int().min(1).max(500).default(500),
  cursor: z.string().min(1).max(600).optional(),
});
export const BrainEntityListSchema = z.object({
  entities: z.array(BrainEntitySchema).max(500),
  /** Opaque; null on the last page. */
  nextCursor: z.string().max(600).nullable(),
});

export const BrainEntityDecisionSchema = z.object({ baseRevision: z.number().int().positive() });

/** An owner correction to a candidate or confirmed entity; `data` is validated against the entity's kind. */
export const BrainEntityUpdateSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  baseRevision: z.number().int().positive(),
});

/** Subscription totals per currency, never summed across currencies (A-1). */
export const BrainSubscriptionTotalsSchema = z.array(z.object({
  currency: BrainCurrencySchema,
  monthlyMinor: z.number().int().nonnegative(),
  yearlyMinor: z.number().int().nonnegative(),
})).max(32);
export type BrainSubscriptionTotals = z.infer<typeof BrainSubscriptionTotalsSchema>;
