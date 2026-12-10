import { z } from "zod/v4";
import { CanonicalChatSchema } from "#canonical-chat";
import { ChatAgentIdSchema } from "#chat-agent-context";
import { canonicalReferenceId } from "#canonical-chat-primitives";
import { CanonicalChatActiveRunProjectionSchema, CanonicalChatProviderBindingSchema } from "#canonical-chat-surface";
import { CanonicalChatLatestSuccessfulCompletionSchema, CanonicalChatReadStateSchema, CanonicalChatImportSourceSchema } from "#canonical-chat-api";
import { IsoTimestampSchema } from "#contract-primitives";

export const CHAT_NAVIGATION_MAX_ITEMS = 1000;
export const CHAT_NAVIGATION_MAX_BYTES = 2 * 1024 * 1024;
/** This is a display projection, never a full Chat or an authorization token. */
export const CanonicalChatNavigationItemSchema = z.object({
  chat: CanonicalChatSchema.pick({ id: true, title: true, titleVersion: true, activityAt: true,
    lifecycle: true, archivedAt: true, attention: true, revision: true, messageCount: true, userState: true,
    createdAt: true, updatedAt: true }),
  importSource: CanonicalChatImportSourceSchema.optional(),
  projectId: canonicalReferenceId(160).optional(),
  providerBinding: CanonicalChatProviderBindingSchema.pick({ driverKind: true }).optional(),
  activeRun: CanonicalChatActiveRunProjectionSchema.optional(),
  latestSuccessfulCompletion: CanonicalChatLatestSuccessfulCompletionSchema.optional(),
  /**
   * When the agent last replied (attention "until the agent replies"): the time of its last turn outcome, a turn end,
   * a question or approval request, a limit stop or an error. Null before any reply; never a read, a user message or
   * a heartbeat. Additive and opt-in on the wire (`X-Matrix-Chat-Last-Reply: 1`): released clients parse strictly.
   */
  lastReplyAt: IsoTimestampSchema.nullable().optional(),
  readState: CanonicalChatReadStateSchema,
  classification: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ordinary") }).strict(),
    z.object({ kind: z.literal("bot"), agentId: ChatAgentIdSchema }).strict(),
  ]),
  persistence: z.enum(["personal", "membership"]),
}).strict();
export const CanonicalChatNavigationResponseSchema = z.object({
  version: z.literal(1),
  items: z.array(CanonicalChatNavigationItemSchema).max(CHAT_NAVIGATION_MAX_ITEMS),
  truncated: z.boolean(),
}).strict().superRefine((snapshot, ctx) => {
  if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > CHAT_NAVIGATION_MAX_BYTES) {
    ctx.addIssue({ code: "custom", message: "Navigation snapshot exceeds its byte budget" });
  }
});
export const CanonicalChatNavigationQuerySchema = z.object({
  version: z.coerce.number().pipe(z.literal(1)).default(1),
  limit: z.coerce.number().int().min(1).max(CHAT_NAVIGATION_MAX_ITEMS).default(CHAT_NAVIGATION_MAX_ITEMS),
  lifecycle: z.enum(["active", "archived"]).optional(),
}).strict();
export const CanonicalChatNavigationPageQuerySchema = z.object({
  group: z.enum(["pinned", "needsYou", "working", "done", "project"]),
  projectId: canonicalReferenceId(160).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().regex(/^navcur_[A-Za-z0-9_-]+$/).max(512).optional(),
}).strict().refine(input => (input.group === "project") === Boolean(input.projectId));
export const CanonicalChatNavigationPageResponseSchema = z.object({
  items: z.array(CanonicalChatNavigationItemSchema).max(100),
  totalCount: z.number().int().nonnegative(),
  nextCursor: z.string().regex(/^navcur_[A-Za-z0-9_-]+$/).max(512).optional(),
}).strict();
export type CanonicalChatNavigationPageQuery = z.infer<typeof CanonicalChatNavigationPageQuerySchema>;
export type CanonicalChatNavigationPageResponse = z.infer<typeof CanonicalChatNavigationPageResponseSchema>;
export type CanonicalChatNavigationItem = z.infer<typeof CanonicalChatNavigationItemSchema>;
export type CanonicalChatNavigationResponse = z.infer<typeof CanonicalChatNavigationResponseSchema>;
export type CanonicalChatNavigationQuery = z.infer<typeof CanonicalChatNavigationQuerySchema>;
