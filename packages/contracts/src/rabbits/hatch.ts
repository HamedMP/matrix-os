import { z } from "zod/v4";
import { CanonicalChatRequestIdSchema } from "#canonical-chat";
import { canonicalSafeLabel } from "#canonical-chat-primitives";
import { RabbitIdSchema } from "#rabbits/ids";
import { RabbitLookSchema } from "#rabbits/look";
import { RabbitAspirationSchema, RabbitPurposeSchema } from "#rabbits/patch";
import { RabbitGraphRefSchema } from "#rabbits/relationships";
import { RabbitTemplateIdSchema } from "#rabbits/templates";
import { RabbitSlidersSchema, RabbitTraitChipsSchema } from "#rabbits/traits";
import { RabbitRoleSchema, RabbitWorkHoursSchema, RabbitWorkIdentitySchema } from "#rabbits/work";

/** FR-6: Purpose → Personality → Skills → Environment → Hatch. */
export const HATCH_STEPS = ["purpose", "personality", "skills", "environment", "hatch"] as const;
export const HatchStepSchema = z.enum(HATCH_STEPS);
export type HatchStep = z.infer<typeof HatchStepSchema>;

/** Who started the draft; other workstreams create drafts only through `rabbits.drafts.create`. */
export const HatchDraftSourceSchema = z.enum(["blank", "template", "chat", "onboarding", "discovery", "import", "growth"]);

export const RabbitAutonomySchema = z.enum(["ask_all", "ask_risky", "act_report", "full"]);
/** FR-10: daily budget in USD with a $0.50 step; stored in micro-USD. */
export const RABBIT_BUDGET_STEP_MICRO_USD = 500_000;
export const RABBIT_DEFAULT_BUDGET_MICRO_USD = 5_000_000;
export const RabbitDailyBudgetSchema = z.number().int().min(0).max(1_000_000_000)
  .refine((value) => value % RABBIT_BUDGET_STEP_MICRO_USD === 0, { message: "Budget moves in $0.50 steps" });

/** Everything optional while drafting; the hatch commit requires a name and a purpose. */
export const HatchDraftPayloadSchema = z.object({
  /** null: the owner cleared it, so Hatch picks a family name. */
  name: canonicalSafeLabel(80, 320).nullable().optional(),
  purpose: RabbitPurposeSchema.optional(),
  aspirations: z.array(RabbitAspirationSchema).max(8).optional(),
  career: canonicalSafeLabel(40, 160).optional(),
  role: RabbitRoleSchema.nullable().optional(),
  workIdentity: RabbitWorkIdentitySchema.nullable().optional(),
  traitChips: RabbitTraitChipsSchema.optional(),
  sliders: RabbitSlidersSchema.optional(),
  look: RabbitLookSchema.optional(),
  voiceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).nullable().optional(),
  skillAreas: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  homeComputerId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).nullable().optional(),
  homeDedicated: z.boolean().optional(),
  autonomy: RabbitAutonomySchema.optional(),
  dailyBudgetMicroUsd: RabbitDailyBudgetSchema.nullable().optional(),
  /** "Works": when the rabbit's routines may start; null or omitted means any time. */
  workHours: RabbitWorkHoursSchema.nullable().optional(),
  /** "Reports to": a person (free text) or one of the owner's rabbits; saved as the rabbit's reports_to relationship. */
  reportsTo: RabbitGraphRefSchema.nullable().optional(),
}).strict().refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= 32 * 1024, { message: "Draft is too large" });
export type HatchDraftPayload = z.infer<typeof HatchDraftPayloadSchema>;

export const HatchDraftIdSchema = z.string().regex(/^hdr_[a-z0-9]{16,40}$/);
const Revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

export const HatchDraftSchema = z.object({
  draftId: HatchDraftIdSchema,
  step: HatchStepSchema,
  source: HatchDraftSourceSchema,
  payload: HatchDraftPayloadSchema,
  revision: Revision,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  hatchedRabbitId: RabbitIdSchema.nullable(),
  /** The owner's own hatch request holding this draft; a reloaded client reuses it to finish the same rabbit. */
  hatchRequestId: CanonicalChatRequestIdSchema.nullable().optional(),
  /** The server-owned template the draft started from; null for any other draft. Set at creation only. */
  templateId: RabbitTemplateIdSchema.nullable().optional(),
}).strict();
export type HatchDraft = z.infer<typeof HatchDraftSchema>;

export const HatchDraftCreateRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  source: HatchDraftSourceSchema.default("blank"),
  payload: HatchDraftPayloadSchema.optional(),
  /** Start from a server-owned template (FR-24); the server fills the payload, never the client. */
  templateId: RabbitTemplateIdSchema.optional(),
}).strict().refine((value) => value.templateId === undefined || (value.source === "template" && value.payload === undefined), {
  message: "A template draft takes its content from the server",
});
export const HatchDraftPatchRequestSchema = z.object({
  baseRevision: Revision,
  step: HatchStepSchema.optional(),
  /** Top-level keys replace the draft's; omitted keys keep their value. */
  payload: HatchDraftPayloadSchema.optional(),
}).strict().refine((value) => value.step !== undefined || value.payload !== undefined, { message: "An update is required" });
/** Start over is revision-checked like a save, so a stale window never erases a newer draft. */
export const HatchDraftDiscardRequestSchema = z.object({ baseRevision: Revision }).strict();
export const HatchCommitRequestSchema = z.object({
  baseRevision: Revision,
  clientRequestId: CanonicalChatRequestIdSchema,
  /** An interactive owner reviewed the settings at this exact draft revision. Omit on retry. */
  confirmSettings: z.literal(true).optional(),
}).strict();
export type HatchCommitRequest = z.infer<typeof HatchCommitRequestSchema>;
export const HatchDraftResponseSchema = z.object({ draft: HatchDraftSchema }).strict();
export const HatchDraftListResponseSchema = z.object({ drafts: z.array(HatchDraftSchema).max(10) }).strict();
/** `GET /api/rabbits/drafts?templateId=…`: only the unfinished drafts started from that template. */
export const HatchDraftListQuerySchema = z.object({ templateId: RabbitTemplateIdSchema.optional() });
export const HatchCommitResponseSchema = z.object({
  rabbitId: RabbitIdSchema,
  draftId: HatchDraftIdSchema,
  operation: z.enum(["created", "replayed"]),
}).strict();
export type HatchCommitResponse = z.infer<typeof HatchCommitResponseSchema>;

export const RABBIT_DRAFT_CAP = 10;
export const RABBIT_DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
