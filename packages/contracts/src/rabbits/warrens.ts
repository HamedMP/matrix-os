import { z } from "zod/v4";
import { CanonicalChatRequestIdSchema } from "#canonical-chat";
import { RabbitIdSchema } from "#rabbits/ids";

export const WarrenIdSchema = z.string().regex(/^wrn_[a-z0-9]{16,40}$/);
export const WarrenCardIdSchema = z.string().regex(/^wcd_[a-z0-9]{16,40}$/);
export const WarrenMemoryIdSchema = z.string().regex(/^wmm_[a-z0-9]{16,40}$/);

/** R.6 board columns. */
export const WARREN_COLUMNS = ["up_next", "doing", "waiting_on_people", "done_today"] as const;
export const WarrenColumnSchema = z.enum(WARREN_COLUMNS);
export type WarrenColumn = z.infer<typeof WarrenColumnSchema>;

/** Spec caps: 32 warrens, 24 members, 200 open cards, 200 memory items per warren; memory context ≤ 4 KB. */
export const WARREN_CAPS = { warrens: 32, members: 24, openCards: 200, memory: 200, contextBytes: 4096 } as const;

export const WarrenMemberSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rabbit"), ref: RabbitIdSchema }).strict(),
  z.object({ kind: z.literal("person"), ref: z.string().trim().min(1).max(80) }).strict(),
]);
export type WarrenMember = z.infer<typeof WarrenMemberSchema>;

const Name = z.string().trim().min(1).max(60);
const Revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const At = z.iso.datetime({ offset: true });

export const WarrenCardSchema = z.object({
  cardId: WarrenCardIdSchema,
  title: z.string().min(1).max(200),
  column: WarrenColumnSchema,
  rank: z.number(),
  assignee: WarrenMemberSchema.nullable(),
  revision: Revision,
  updatedAt: At,
}).strict();
export type WarrenCard = z.infer<typeof WarrenCardSchema>;

export const WarrenMemoryItemSchema = z.object({ itemId: WarrenMemoryIdSchema, text: z.string().min(1).max(500), createdAt: At }).strict();

export const WarrenSummarySchema = z.object({
  warrenId: WarrenIdSchema, name: Name, revision: Revision,
  rabbitIds: z.array(RabbitIdSchema).max(WARREN_CAPS.members), people: z.number().int().min(0),
}).strict();
export type WarrenSummary = z.infer<typeof WarrenSummarySchema>;

export const WarrenSchema = WarrenSummarySchema.extend({
  members: z.array(WarrenMemberSchema).max(WARREN_CAPS.members),
  /** Open cards plus cards finished today (Done keeps 30 days server-side). */
  cards: z.array(WarrenCardSchema).max(WARREN_CAPS.openCards + 100),
  memory: z.array(WarrenMemoryItemSchema).max(WARREN_CAPS.memory),
}).strict();
export type Warren = z.infer<typeof WarrenSchema>;

export const WarrenListResponseSchema = z.object({ warrens: z.array(WarrenSummarySchema).max(WARREN_CAPS.warrens) }).strict();
export const WarrenResponseSchema = z.object({ warren: WarrenSchema }).strict();
export const WarrenCreateRequestSchema = z.object({ clientRequestId: CanonicalChatRequestIdSchema, name: Name }).strict();
export const WarrenMemberRequestSchema = z.object({ baseRevision: Revision, member: WarrenMemberSchema }).strict();
export const WarrenCardCreateRequestSchema = z.object({
  title: z.string().trim().min(1).max(200), column: WarrenColumnSchema.default("up_next"), assignee: WarrenMemberSchema.nullable().optional(),
}).strict();
/** A move or rename, revision-checked on the card. */
export const WarrenCardPatchRequestSchema = z.object({
  baseRevision: Revision,
  column: WarrenColumnSchema.optional(),
  rank: z.number().finite().optional(),
  title: z.string().trim().min(1).max(200).optional(),
}).strict().refine((value) => value.column !== undefined || value.rank !== undefined || value.title !== undefined, { message: "An update is required" });
export const WarrenMemoryCreateRequestSchema = z.object({ text: z.string().trim().min(1).max(500) }).strict();

/** Warren memory added to a member rabbit's run context, newest first, capped at 4 KB (fenced as owner data). */
export function warrenContext(entries: ReadonlyArray<{ warren: string; text: string }>): string {
  const lines: string[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const entry of entries) {
    const line = `- ${entry.warren.replace(/[<>]/g, "")}: ${entry.text.replace(/[<>]/g, "").replace(/\s+/g, " ").trim()}`;
    const size = encoder.encode(line).length + 1;
    if (bytes + size > WARREN_CAPS.contextBytes - 64) break;
    lines.push(line);
    bytes += size;
  }
  return lines.length ? `<owner-text kind="warren-memory">\n${lines.join("\n")}\n</owner-text>` : "";
}
