import { z } from "zod/v4";
import { canonicalSafeLabel } from "#canonical-chat-primitives";
import { RabbitLookSchema } from "#rabbits/look";
import { RabbitSummarySchema } from "#rabbits/profile";
import { RabbitGraphRefSchema } from "#rabbits/relationships";
import { RabbitSlidersSchema, RabbitTraitChipsSchema } from "#rabbits/traits";
import { RabbitRoleSchema, RabbitWorkHoursSchema, RabbitWorkIdentitySchema } from "#rabbits/work";

const Revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const RabbitAspirationSchema = z.string().trim().min(1).max(120);
export const RabbitPronounsSchema = z.string().trim().min(1).max(32).regex(/^[\p{L}/ -]+$/u);
/** Stored as data and fenced in instructions; never sets tools, grants or autonomy. */
export const RabbitPurposeSchema = z.string().trim().min(1).max(1000)
  .refine((value) => new TextEncoder().encode(value).length <= 1024, { message: "Purpose is too long" });

/** R.2 detail. Character and environment are canonical in `rabbit_profiles`. */
export const RabbitProfileSchema = RabbitSummarySchema.extend({
  pronouns: RabbitPronounsSchema.nullable(),
  purpose: RabbitPurposeSchema.nullable(),
  aspirations: z.array(RabbitAspirationSchema).max(8),
  traitChips: RabbitTraitChipsSchema,
  sliders: RabbitSlidersSchema,
  autonomy: z.enum(["ask_all", "ask_risky", "act_report", "full"]),
  /** FR-16 per-action overrides (validated by RabbitActionOverridesSchema on write). */
  actionOverrides: z.record(z.string(), z.object({ rule: z.enum(["allow", "ask", "deny"]), thresholdMicroUsd: z.number().int().min(0).optional() }).strict()),
  pausedUntil: z.iso.datetime({ offset: true }).nullable(),
  // Defaults let clients read profiles from computers running an older host bundle.
  /** When the rabbit's routines may start; null is no limit. Chats the owner starts are never limited. */
  workHours: RabbitWorkHoursSchema.nullable().default(null),
  /** Who the rabbit reports to: its reports_to relationship, or null. Edited through PATCH, never here. */
  reportsTo: RabbitGraphRefSchema.nullable().default(null),
}).strict();
export type RabbitProfile = z.infer<typeof RabbitProfileSchema>;
export const RabbitProfileResponseSchema = z.object({ profile: RabbitProfileSchema }).strict();

/** FR-4: optimistic edits carry the revision they were made against. */
export const RabbitPatchRequestSchema = z.object({
  baseRevision: Revision,
  pronouns: RabbitPronounsSchema.nullable().optional(),
  career: canonicalSafeLabel(40, 160).optional(),
  role: RabbitRoleSchema.nullable().optional(),
  workIdentity: RabbitWorkIdentitySchema.nullable().optional(),
  purpose: RabbitPurposeSchema.nullable().optional(),
  aspirations: z.array(RabbitAspirationSchema).max(8).optional(),
  traitChips: RabbitTraitChipsSchema.optional(),
  sliders: RabbitSlidersSchema.optional(),
  look: RabbitLookSchema.optional(),
  /** null removes the limit. */
  workHours: RabbitWorkHoursSchema.nullable().optional(),
  /** Replaces the rabbit's reports_to relationship; null removes it. */
  reportsTo: RabbitGraphRefSchema.nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 1, { message: "An update is required" });
export type RabbitPatchRequest = z.infer<typeof RabbitPatchRequestSchema>;

/** Pause until a time; omitted means until resumed (stored as the far-future sentinel). */
export const RabbitPauseRequestSchema = z.object({ baseRevision: Revision, until: z.iso.datetime({ offset: true }).optional() }).strict();
export const RabbitRevisionRequestSchema = z.object({ baseRevision: Revision }).strict();
export const RABBIT_PAUSED_INDEFINITELY = "9999-12-31T00:00:00.000Z";

/**
 * R.10 "Grant and continue", first half: the standing Allow is saved against the profile's `baseRevision`
 * (RabbitRevisionRequestSchema). `added` lists the classes this call allowed; empty when they were allowed already.
 * The pending call itself is then approved through its interaction, like "Grant once".
 */
export const RabbitNeedGrantResponseSchema = z.object({
  profile: RabbitProfileSchema,
  added: z.array(z.string().regex(/^[a-z_]{1,32}$/)).max(4),
}).strict();

/** A conflict answers with the server's current profile so the client can offer "Use mine / Use theirs". */
export const RabbitConflictBodySchema = z.object({
  code: z.literal("conflict"),
  message: z.string().max(200),
  current: RabbitProfileSchema,
}).strict();
