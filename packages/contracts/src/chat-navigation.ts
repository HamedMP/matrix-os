import { z } from "zod/v4";
import { CanonicalChatRunIdSchema, CanonicalChatSchema } from "#canonical-chat";
import { ChatAgentIdSchema } from "#chat-agent-context";
import { canonicalReferenceId } from "#canonical-chat-primitives";
import { CanonicalChatActiveRunProjectionSchema, CanonicalChatProviderBindingSchema } from "#canonical-chat-surface";
import { CanonicalChatLatestSuccessfulCompletionSchema, CanonicalChatReadStateSchema, CanonicalChatImportSourceSchema } from "#canonical-chat-api";
import { IsoTimestampSchema } from "#contract-primitives";
import { CanonicalChatSafeErrorSchema } from "#canonical-chat";
import { canonicalChatSafeFailureReason } from "#canonical-chat-content";

export const CHAT_NAVIGATION_MAX_ITEMS = 1000;
export const CHAT_NAVIGATION_MAX_BYTES = 2 * 1024 * 1024;
export const CHAT_CURRENT_ACTION_HEADER = "X-Matrix-Chat-Current-Action";

/** Navigation carries a run-scoped category and a verified count only. */
export const CanonicalChatNavigationActionSchema = z.object({
  runId: CanonicalChatRunIdSchema,
  kind: z.enum(["starting", "running", "command", "file_change", "web_search", "approval", "input"]),
  fileCount: z.number().int().min(1).max(10_000).optional(),
}).strict().refine(action => action.fileCount === undefined || action.kind === "approval");
export type CanonicalChatNavigationAction = z.infer<typeof CanonicalChatNavigationActionSchema>;

/** A failure line fits one list subline (Inbox, Figma 97.9). */
export const CHAT_NAVIGATION_FAILURE_SUMMARY_MAX = 80;
const GENERIC_FAILURE_SUMMARY = canonicalChatSafeFailureReason("run_failed")!;

/**
 * The failure line for a run error: the Chat failure notice's reviewed copy for its bounded code (and a reviewed detail
 * such as a usage-limit reset), never the error's own text. Copy longer than a subline becomes the generic line.
 */
export function chatNavigationFailureSummary(code: unknown, reviewedDetail?: unknown): string {
  const reason = canonicalChatSafeFailureReason(code, reviewedDetail);
  return reason !== undefined && reason.length <= CHAT_NAVIGATION_FAILURE_SUMMARY_MAX ? reason : GENERIC_FAILURE_SUMMARY;
}

/**
 * The latest run's failure. Unknown codes (a newer gateway) and odd summaries decode to the generic failure instead of
 * rejecting the whole snapshot; renderers still show only `chatNavigationFailureReason`.
 */
export const CanonicalChatNavigationFailureSchema = z.object({
  code: CanonicalChatSafeErrorSchema.shape.code.catch("run_failed"),
  summary: z.string().min(1).max(CHAT_NAVIGATION_FAILURE_SUMMARY_MAX).catch(GENERIC_FAILURE_SUMMARY),
}).strict();
export type CanonicalChatNavigationFailure = z.infer<typeof CanonicalChatNavigationFailureSchema>;

/** What a renderer shows: the summary only when it is reviewed copy for its code, the generic line otherwise. */
export function chatNavigationFailureReason(failure: { code: string; summary: string } | null | undefined): string | undefined {
  if (!failure) return undefined;
  const reviewed = chatNavigationFailureSummary(failure.code, failure.summary);
  return reviewed === failure.summary ? reviewed : GENERIC_FAILURE_SUMMARY;
}
/** This is a display projection, never a full Chat or an authorization token. */
export const CanonicalChatNavigationItemSchema = z.object({
  chat: CanonicalChatSchema.pick({ id: true, title: true, titleVersion: true, activityAt: true,
    lifecycle: true, archivedAt: true, attention: true, revision: true, messageCount: true, userState: true,
    createdAt: true, updatedAt: true }),
  importSource: CanonicalChatImportSourceSchema.optional(),
  projectId: canonicalReferenceId(160).optional(),
  providerBinding: CanonicalChatProviderBindingSchema.pick({ driverKind: true }).optional(),
  activeRun: CanonicalChatActiveRunProjectionSchema.optional(),
  currentAction: CanonicalChatNavigationActionSchema.optional(),
  latestSuccessfulCompletion: CanonicalChatLatestSuccessfulCompletionSchema.optional(),
  /**
   * When the agent last replied (attention "until the agent replies"): the time of its last turn outcome, a turn end,
   * a question or approval request, a limit stop or an error. Null before any reply; never a read, a user message or
   * a heartbeat. Additive and opt-in on the wire (`X-Matrix-Chat-Last-Reply: 1`): released clients parse strictly.
   */
  lastReplyAt: IsoTimestampSchema.nullable().optional(),
  /**
   * The latest run's failure (Inbox failure subline): set only while the chat's newest run failed, so a later completed,
   * stopped or working run clears it to null. Fixed app copy, never provider text. Additive and opt-in on the wire
   * (`X-Matrix-Chat-Failure: 1`): released clients parse strictly.
   */
  lastFailure: CanonicalChatNavigationFailureSchema.nullable().optional(),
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
