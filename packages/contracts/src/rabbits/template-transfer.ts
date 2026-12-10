import { z } from "zod/v4";
import { canonicalReferenceId, canonicalSafeLabel } from "#canonical-chat-primitives";
import { RABBIT_ACTION_CLASSES } from "#rabbits/autonomy";
import { RabbitLookSchema } from "#rabbits/look";
import { RabbitAspirationSchema, RabbitPurposeSchema } from "#rabbits/patch";
import { parseCron, RabbitRoutineDayQuerySchema } from "#rabbits/routine";
import { RabbitSlidersSchema, RabbitTraitChipsSchema } from "#rabbits/traits";

export const RABBIT_TEMPLATE_MAX_BYTES = 64 * 1024;
export const RabbitTemplateSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/);

const TriggerFields = { name: canonicalSafeLabel(80, 320), enabled: z.literal(false) };
const RabbitTemplateTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("schedule"), ...TriggerFields,
    cron: z.string().trim().min(1).max(120).refine((value) => parseCron(value) !== null),
    timeZone: RabbitRoutineDayQuerySchema.shape.tz }),
  z.strictObject({ kind: z.enum(["github_check_failed", "linear_label", "slack_mention", "gmail_filter", "webhook"]), ...TriggerFields }),
]);
export type RabbitTemplateTrigger = z.infer<typeof RabbitTemplateTriggerSchema>;

/** Portable character data only. Destination accounts, grants, schedules and organization are bound separately. */
export const RabbitTemplateV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  character: z.strictObject({
    name: canonicalSafeLabel(80, 320),
    career: canonicalSafeLabel(40, 160),
    purpose: RabbitPurposeSchema,
    aspirations: z.array(RabbitAspirationSchema).max(8),
    look: RabbitLookSchema,
    traitChips: RabbitTraitChipsSchema,
    sliders: RabbitSlidersSchema,
  }),
  autonomyPreference: z.enum(["ask_all", "ask_risky"]),
  approvalRules: z.partialRecord(z.enum(RABBIT_ACTION_CLASSES), z.enum(["ask", "deny"])),
  triggers: z.array(RabbitTemplateTriggerSchema).max(16),
});
export type RabbitTemplateV1 = z.infer<typeof RabbitTemplateV1Schema>;

export const RabbitTemplateVersionSchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  template: RabbitTemplateV1Schema,
});
export type RabbitTemplateVersion = z.infer<typeof RabbitTemplateVersionSchema>;

export const RabbitTemplateLinkSchema = z.strictObject({
  slug: RabbitTemplateSlugSchema,
  version: RabbitTemplateVersionSchema,
  audience: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("public") }),
    z.strictObject({ kind: z.literal("team"), organizationId: canonicalReferenceId(128) }),
  ]),
  requireSignIn: z.boolean(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  revokedAt: z.iso.datetime({ offset: true }).nullable(),
}).refine((share) => share.audience.kind !== "team" || share.requireSignIn, { message: "Team shares require sign-in" });
export type RabbitTemplateLink = z.infer<typeof RabbitTemplateLinkSchema>;
