import { z } from "zod/v4";
import { CanonicalChatIdSchema, CanonicalChatMessageIdSchema, CanonicalChatModelSelectionSchema, CanonicalChatRequestIdSchema } from "#canonical-chat";
import { CanonicalChatRecordSchema } from "#canonical-chat-api";

/** Spec 2783 Stack A: fork, rewind and their Undo. Every schema is strict. */
export const CanonicalForkChatRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  /** Omitted (row menu Fork): through the latest committed, visible message. */
  throughMessageId: CanonicalChatMessageIdSchema.optional(),
  selection: CanonicalChatModelSelectionSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
}).strict();
export type CanonicalForkChatRequest = z.infer<typeof CanonicalForkChatRequestSchema>;

export const CanonicalForkChatResponseSchema = z.object({
  record: CanonicalChatRecordSchema,
  parent: z.object({ chatId: CanonicalChatIdSchema, title: z.string().max(200) }).strict(),
  copiedMessages: z.number().int().min(0).max(5_000),
}).strict();
export type CanonicalForkChatResponse = z.infer<typeof CanonicalForkChatResponseSchema>;

export const CanonicalRewindChatRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  throughMessageId: CanonicalChatMessageIdSchema,
  restoreFiles: z.boolean().default(false),
  /**
   * The person confirmed "Stop and rewind": a run still going is cancelled first, and the rewind then applies to the
   * chat as the cancel left it. Without it a running chat answers 409 `chat_busy`.
   */
  cancelActiveRun: z.boolean().default(false),
}).strict();
export type CanonicalRewindChatRequest = z.input<typeof CanonicalRewindChatRequestSchema>;

export const CanonicalChatRewindIdSchema = z.string().regex(/^rwd_[A-Za-z0-9]{8,64}$/);
export const CanonicalChatRewindSchema = z.object({
  id: CanonicalChatRewindIdSchema,
  chatId: CanonicalChatIdSchema,
  throughMessageId: CanonicalChatMessageIdSchema,
  throughSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  hiddenMessages: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  revisionAfter: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  status: z.enum(["applied", "undone"]),
  filesRestored: z.boolean(),
  createdAt: z.string().datetime(),
}).strict();
export type CanonicalChatRewind = z.infer<typeof CanonicalChatRewindSchema>;

export const CanonicalRewindChatResponseSchema = z.object({
  rewind: CanonicalChatRewindSchema,
  record: CanonicalChatRecordSchema,
}).strict();
export type CanonicalRewindChatResponse = z.infer<typeof CanonicalRewindChatResponseSchema>;

export const CanonicalUndoRewindRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();
export type CanonicalUndoRewindRequest = z.infer<typeof CanonicalUndoRewindRequestSchema>;

/** The newest applied rewind of a chat, so a reload still offers its Undo until the next turn. */
export const CanonicalChatRewindStateSchema = z.object({ latest: CanonicalChatRewindSchema.nullable() }).strict();

/** "Fork · <title>", bounded to the chat title limit. */
export function forkChatTitle(parentTitle: string): string {
  const title = `Fork · ${parentTitle}`;
  return title.length > 200 ? `${title.slice(0, 199)}…` : title;
}

/** Copy limits (spec 2783 "Resource management"). Over either, the fork answers 413 "Fork from an earlier reply". */
export const FORK_MAX_MESSAGES = 5_000;
export const FORK_MAX_PART_BYTES = 32 * 1024 * 1024;
