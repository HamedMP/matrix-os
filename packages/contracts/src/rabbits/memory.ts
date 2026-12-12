import { z } from "zod/v4";

export const RabbitMemoryItemIdSchema = z.string().regex(/^mem_[A-Za-z0-9_-]{8,64}$/);

/** FR-5: memories timeline item; pin and edit are rabbit additions on top of bot memory. */
export const RabbitMemoryItemSchema = z.object({
  itemId: RabbitMemoryItemIdSchema,
  kind: z.enum(["preference", "fact", "episode"]),
  content: z.string().min(1).max(4096),
  /** Where it came from: a chat message, a web page, or neither. */
  source: z.enum(["chat", "web", "other"]),
  confirmed: z.boolean(),
  pinned: z.boolean(),
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  updatedAt: z.iso.datetime({ offset: true }),
}).strict();
export type RabbitMemoryItem = z.infer<typeof RabbitMemoryItemSchema>;

export const RabbitMemoryListResponseSchema = z.object({ items: z.array(RabbitMemoryItemSchema).max(50) }).strict();
export const RabbitMemoryPinRequestSchema = z.object({ baseRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).strict();
export const RabbitMemoryEditRequestSchema = z.object({
  baseRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  content: z.string().trim().min(1).max(4000),
}).strict();
export const RabbitMemoryItemResponseSchema = z.object({ item: RabbitMemoryItemSchema }).strict();

/** Derived life events (FR-5); A6 adds shipped and merged-count milestones from evidence. */
export const RabbitLifeEventSchema = z.object({
  kind: z.enum(["hatched", "first_week"]),
  at: z.iso.datetime({ offset: true }),
  label: z.string().min(1).max(120),
}).strict();
export type RabbitLifeEvent = z.infer<typeof RabbitLifeEventSchema>;

export function deriveLifeEvents(input: { createdAt: string; now: Date }): RabbitLifeEvent[] {
  const created = Date.parse(input.createdAt);
  const events: RabbitLifeEvent[] = [{ kind: "hatched", at: new Date(created).toISOString(), label: "Hatched" }];
  const week = created + 7 * 24 * 60 * 60 * 1000;
  if (week <= input.now.getTime()) events.unshift({ kind: "first_week", at: new Date(week).toISOString(), label: "First week on the team" });
  return events;
}
