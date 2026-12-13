import { BotCreationSnapshotSchema } from "#bot-creation-draft";
import { z } from "zod/v4";
import { OrganizationDriveContextReferenceSchema } from "#organization-drive-context";
import { canonicalBoundedText, canonicalSafeLabel, canonicalEncodedByteLength } from "#canonical-chat-primitives";
import { ResolvedChatAgentRecipeSchema } from "#chat-agent-recipe";

export const ChatAgentIdSchema = z.string().regex(/^bot_[a-z0-9]{8,64}$/);
export function isChatAgentDriver(kind: string): kind is "hermes" | "codex" | "matrix_bot" | "matrix_pi" {
  return kind === "hermes" || kind === "codex" || kind === "matrix_bot" || kind === "matrix_pi";
}
export const ChatContextSnapshotSchema = z.object({
  chatId: z.string().regex(/^chat_[A-Za-z0-9_-]{1,120}$/),
  // Match persisted Chat titles, including existing 200-character titles.
  title: canonicalBoundedText(200, 1024),
  throughSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  text: z.string().max(16_000),
  truncated: z.boolean(),
}).strict();

const ProjectSetupMarkdownKindSchema = z.enum(["guidance", "skill"]);
export type ProjectSetupMarkdownKind = z.infer<typeof ProjectSetupMarkdownKindSchema>;

/** Written only by the gateway after owner-scoped resolution, never accepted from a client. */
export const ChatRunContextSchema = z.object({
  version: z.literal(1),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  botCreation: BotCreationSnapshotSchema.optional(),
  botChatSources: z.object({
    botId: ChatAgentIdSchema,
    sources: z.array(z.object({
      chatId: ChatContextSnapshotSchema.shape.chatId, throughSeq: ChatContextSnapshotSchema.shape.throughSeq,
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    }).strict()).min(1).max(3),
  }).strict().optional(),
  routineCreation: z.literal("matrix").optional(),
  projectSetupDraft: z.object({
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    mode: z.literal("interview").optional(),
    // An empty list means the admitted turn received all eligible Markdown.
    withheldMarkdown: z.array(ProjectSetupMarkdownKindSchema).max(2).optional(),
  }).strict().refine(setup => setup.mode === "interview" || setup.withheldMarkdown === undefined).optional(),
  agent: z.object({
    id: ChatAgentIdSchema,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    name: canonicalSafeLabel(80, 320),
    instructions: canonicalBoundedText(8_000, 24 * 1024),
    recipe: ResolvedChatAgentRecipeSchema.optional(),
  }).strict().optional(),
  chats: z.array(ChatContextSnapshotSchema).max(3),
  drives: z.array(OrganizationDriveContextReferenceSchema).min(1).max(3).optional(),
  history: ChatContextSnapshotSchema.optional(),
  /** WS-5 A3: the message this turn replies to, quoted by the gateway from the stored message. */
  reply: z.object({
    messageId: z.string().min(1).max(200),
    role: z.enum(["user", "assistant"]),
    excerpt: z.string().min(1).max(2_000),
  }).strict().optional(),
  /**
   * WS-5 C3: what the owner asked Matrix to remember, pinned first; at most 24 items and about 2K tokens. Present
   * only on the context of one provider call: the gateway resolves it at dispatch and never stores it on a run.
   */
  memory: z.object({
    items: z.array(z.object({
      content: z.string().min(1).max(4096),
      kind: z.enum(["preference", "fact", "instruction", "episode"]),
      pinned: z.boolean(),
    }).strict()).min(1).max(24),
    truncated: z.boolean(),
  }).strict().optional(),
}).strict().refine(value => !value.botChatSources || (!value.botCreation && !value.routineCreation && !value.history && !value.agent && !value.chats.length && !value.drives?.length), {
  message: "Selected private Chat sources belong only to an interactive direct Bot turn",
}).refine(value => !value.botCreation || (!value.routineCreation && !value.history && !value.agent
  && !value.chats.length && !value.drives?.length && !value.projectSetupDraft && !value.memory && !value.reply), {
  message: "Bot creation cannot inherit saved Agent or reference authority",
}).refine((value) => canonicalEncodedByteLength(value) <= 64 * 1024, {
  message: "Resolved Chat context exceeds its byte limit",
});

export type ChatContextSnapshot = z.infer<typeof ChatContextSnapshotSchema>;
export type ChatRunContext = z.infer<typeof ChatRunContextSchema>;
