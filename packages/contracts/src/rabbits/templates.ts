import { z } from "zod/v4";
import { RabbitLookSchema } from "#rabbits/look";

export const RABBIT_TEMPLATE_GROUPS = ["coding", "planning", "releases", "support", "ops", "everyday"] as const;
export const RabbitTemplateIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/);

/** 34.1 card: what it does and what starts it. Schedules always start off. */
export const RabbitTemplateSummarySchema = z.object({
  templateId: RabbitTemplateIdSchema,
  version: z.number().int().min(1),
  group: z.enum(RABBIT_TEMPLATE_GROUPS),
  name: z.string().min(1).max(60),
  description: z.string().min(1).max(120),
  /** The trigger it would use ("GitHub PR opened", "Daily 09:00 · off"). */
  trigger: z.string().min(1).max(40),
  icon: z.string().regex(/^[a-z-]{1,32}$/),
  career: z.string().min(1).max(40),
  look: RabbitLookSchema,
  technical: z.boolean(),
}).strict();
export type RabbitTemplateSummary = z.infer<typeof RabbitTemplateSummarySchema>;
export const RabbitTemplateListResponseSchema = z.object({ templates: z.array(RabbitTemplateSummarySchema).max(64) }).strict();
