import { z } from "zod/v4";
import { canonicalReferenceId, canonicalSafeLabel } from "#canonical-chat-primitives";
import { CanonicalChatRequestIdSchema } from "#canonical-chat";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";
import { BotRoutineScheduleSchema } from "#bots/routines";
import { RABBIT_ACTION_CLASSES } from "#rabbits/autonomy";
import { RabbitLookSchema } from "#rabbits/look";
import { RabbitAspirationSchema, RabbitPurposeSchema } from "#rabbits/patch";
import { RabbitSlidersSchema, RabbitTraitChipsSchema } from "#rabbits/traits";

export const RABBIT_TEMPLATE_MAX_BYTES = 64 * 1024;
export const RABBIT_TEMPLATE_MAX_TRIGGERS = 16;
export const RabbitTemplateSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/);

const TriggerFields = { name: canonicalSafeLabel(120, 480), enabled: z.literal(false) };
const RabbitTemplateTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("schedule"), ...TriggerFields, schedule: BotRoutineScheduleSchema }),
  z.strictObject({ kind: z.enum(["github_check_failed", "linear_label", "slack_mention", "gmail_filter", "webhook"]), ...TriggerFields }),
]);
export type RabbitTemplateTrigger = z.infer<typeof RabbitTemplateTriggerSchema>;

/** Portable character and inactive trigger definitions. Authority is bound separately. */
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
  triggers: z.array(RabbitTemplateTriggerSchema).max(RABBIT_TEMPLATE_MAX_TRIGGERS),
});
export type RabbitTemplateV1 = z.infer<typeof RabbitTemplateV1Schema>;

/** UTF-8 bytes of this JSON identify exactly one portable template version. */
export function canonicalRabbitTemplateJson(template: RabbitTemplateV1): string {
  return JSON.stringify(template, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  });
}

export const RabbitTemplateVersionSchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  template: RabbitTemplateV1Schema,
});
export type RabbitTemplateVersion = z.infer<typeof RabbitTemplateVersionSchema>;

const TemplateExpirySchema = z.iso.datetime({ offset: true }).nullable();
const TemplateAudienceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("public") }),
  z.strictObject({ kind: z.literal("team"), organizationId: canonicalReferenceId(128) }),
]);

export const RabbitTemplateLinkSchema = z.strictObject({
  slug: RabbitTemplateSlugSchema,
  version: RabbitTemplateVersionSchema,
  audience: TemplateAudienceSchema,
  requireSignIn: z.boolean(),
  expiresAt: TemplateExpirySchema,
  revokedAt: TemplateExpirySchema,
}).refine((share) => share.audience.kind !== "team" || share.requireSignIn, { message: "Team shares require sign-in" });
export type RabbitTemplateLink = z.infer<typeof RabbitTemplateLinkSchema>;

export const RabbitTemplatePublishInputSchema = z.strictObject({
  clientRequestId: CanonicalChatRequestIdSchema,
  audience: TemplateAudienceSchema,
  requireSignIn: z.boolean().optional(),
  expiresAt: TemplateExpirySchema.optional(),
}).refine((share) => share.audience.kind !== "team" || share.requireSignIn !== false, { message: "Team shares require sign-in" });

export const RabbitTemplateMachinePublishSchema = RabbitTemplatePublishInputSchema.safeExtend({
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  version: RabbitTemplateVersionSchema,
});
export const RabbitTemplatePublishResponseSchema = z.strictObject({ link: RabbitTemplateLinkSchema });

export const RabbitTemplateMachineResolveSchema = z.strictObject({
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  slug: RabbitTemplateSlugSchema,
});
export const RabbitTemplateResolveResponseSchema = z.strictObject({ version: RabbitTemplateVersionSchema });

export const RABBIT_TEMPLATE_LINK_PREFIX = "https://matrix-os.com/t/";
export const RabbitTemplateImportLinkInputSchema = z.strictObject({
  clientRequestId: CanonicalChatRequestIdSchema,
  url: z.string().max(RABBIT_TEMPLATE_LINK_PREFIX.length + 64).refine((url) =>
    url.startsWith(RABBIT_TEMPLATE_LINK_PREFIX) && RabbitTemplateSlugSchema.safeParse(url.slice(RABBIT_TEMPLATE_LINK_PREFIX.length)).success),
});
