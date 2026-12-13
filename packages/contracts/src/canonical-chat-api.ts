import { MemoryIdSchema } from "#memory";
import { BotCreationSnapshotSchema } from "#bot-creation-draft";
import { ChatRunContextSchema } from "#chat-agent-context";
import { BrowserApprovalIntentSchema, browserCanonicalDecision } from "#browser-chat-approval";
import { z } from "zod/v4";
import {
  CanonicalChatMessagePartSchema,
  CanonicalChatMessageSchema,
  CanonicalChatMessageIdSchema,
  CanonicalChatApprovalDecisionSchema,
  CanonicalChatActionDigestSchema,
  CanonicalChatModelSelectionSchema,
  CanonicalChatRequestIdSchema,
  CanonicalChatRunActivitySchema,
  CanonicalChatRunIdSchema,
  CanonicalChatRunSchema,
  CanonicalChatSchema,
  CanonicalChatTurnSchema,
} from "#canonical-chat";
import {
  CanonicalChatExecutionRootRefSchema,
  canonicalReferenceId,
} from "#canonical-chat-primitives";
import {
  CanonicalChatActiveRunProjectionSchema,
  CanonicalChatProviderBindingSchema,
} from "#canonical-chat-surface";
import { IsoTimestampSchema } from "#contract-primitives";
import { SafeClientErrorSchema } from "#safe-client-error";

export const CanonicalChatApiCursorSchema = z.string()
  .min(9)
  .max(512)
  .regex(/^chatcur_[A-Za-z0-9_-]+$/);

export const CanonicalChatEventCursorSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const CanonicalChatOutboxEventTypeSchema = z.enum([
  "chat.created",
  "chat.updated",
  "chat.user_state_updated",
  "turn.accepted",
  "queue.enqueued",
  "queue.updated",
  "queue.cancelled",
  "queue.reordered",
  "queue.claimed",
  "run.steer_requested",
  "run.steered",
  "run.steer_failed",
  "run.activity",
  "run.message",
  "chat.terminal_bound",
  "run.completed",
  "run.failed",
  "run.aborted",
  "chat.deleted",
  "migration.completed",
  "bot.created",
  "interaction.requested",
  "interaction.resolved",
  "bot.task.updated",
  "bot.authority.changed",
  "bot.memory.remembered",
  "chat.memory.remembered",
]);

export const CanonicalChatMemoryRememberedPayloadSchema = z.object({
  chatId: CanonicalChatSchema.shape.id,
  memoryId: MemoryIdSchema,
}).strict();
export type CanonicalChatMemoryRememberedPayload = z.infer<typeof CanonicalChatMemoryRememberedPayloadSchema>;

export const CanonicalChatStreamEventSchema = z.object({
  cursor: CanonicalChatEventCursorSchema,
  chatId: CanonicalChatSchema.shape.id,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  eventType: CanonicalChatOutboxEventTypeSchema,
  createdAt: IsoTimestampSchema,
  memoryId: MemoryIdSchema.optional(),
}).strict().refine((event) => (event.eventType === "chat.memory.remembered") === (event.memoryId !== undefined), {
  path: ["memoryId"], message: "Invalid memory event metadata",
});

export const CanonicalChatStreamServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat.stream.attached") }).strict(),
  z.object({
    type: z.literal("chat.event"),
    event: CanonicalChatStreamEventSchema,
  }).strict(),
  z.object({
    type: z.literal("chat.replay.end"),
    nextCursor: CanonicalChatEventCursorSchema.optional(),
  }).strict(),
  z.object({
    type: z.literal("chat.replay.gap"),
    reason: z.literal("cursor_unavailable"),
  }).strict(),
  z.object({
    type: z.literal("chat.stream.error"),
    error: SafeClientErrorSchema,
  }).strict(),
  z.object({
    type: z.literal("chat.stream.closing"),
    reason: z.literal("server_shutdown"),
  }).strict(),
]);

export const CanonicalCreateChatRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  title: CanonicalChatSchema.shape.title.optional(),
  projectId: canonicalReferenceId(160).optional(),
  currentSelection: CanonicalChatModelSelectionSchema.optional(),
}).strict();

export const ProjectFolderTargetPathSchema = z.string().min(1).max(4096).refine(path =>
  !path.startsWith("/") && !path.includes("\\") && !path.includes("\0") && !path.split("/").includes("..")
);

/** The folder is resolved on the selected computer before canonical Chat creation. */
export const CanonicalCreateChatTargetRequestSchema = CanonicalCreateChatRequestSchema.extend({
  folderPath: ProjectFolderTargetPathSchema.optional(),
}).refine(input => input.folderPath === undefined || input.projectId === undefined);

export const CanonicalUpdateChatProjectRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  projectId: canonicalReferenceId(160).nullable(),
}).strict();

export const CanonicalUpdateChatLifecycleRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  lifecycle: z.enum(["active", "archived"]),
}).strict();
export type CanonicalUpdateChatLifecycleRequest = z.infer<typeof CanonicalUpdateChatLifecycleRequestSchema>;

export const CanonicalDeleteArchivedChatRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

export const CanonicalSideChatTurnRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  text: z.string().trim().min(1).max(8_000),
}).strict();
export const CanonicalSideChatSnapshotSchema = z.object({
  threadId: z.string().regex(/^side_[a-f0-9]{32}$/).nullable(),
  messages: z.array(z.object({
    seq: z.number().int().min(1), role: z.enum(["user", "assistant"]),
    content: z.string().max(64_000), createdAt: IsoTimestampSchema,
  }).strict()).max(200),
  /** WS-5 A5: the side chat reads the main chat only up to this message ("forked from turn N"). */
  forkedFrom: z.object({ seq: z.number().int().min(1), turn: z.number().int().min(1) }).strict().optional(),
}).strict();
/**
 * WS-5 A5: create the side chat or choose its anchor. `forkedFromMessageId` cuts the main chat context at
 * that message, `null` reads the whole chat, and leaving it out keeps the current anchor. Each anchor keeps
 * its own side conversation; choosing another one never deletes messages.
 */
export const CanonicalCreateSideChatRequestSchema = z.object({
  forkedFromMessageId: CanonicalChatMessageIdSchema.nullable().optional(),
}).strict();
export type CanonicalCreateSideChatRequest = z.infer<typeof CanonicalCreateSideChatRequestSchema>;
export type CanonicalSideChatTurnRequest = z.infer<typeof CanonicalSideChatTurnRequestSchema>;
export type CanonicalSideChatSnapshot = z.infer<typeof CanonicalSideChatSnapshotSchema>;

export const CanonicalUpdateChatTitleRequestSchema = z.object({
  expectedTitleVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  title: z.string().trim().min(1).max(160),
}).strict();

/** Transitional write contract for released clients; retains their revision guard. */
export const LegacyUpdateChatTitleRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  title: CanonicalUpdateChatTitleRequestSchema.shape.title,
}).strict();
export type LegacyUpdateChatTitleRequest = z.infer<typeof LegacyUpdateChatTitleRequestSchema>;

export const CanonicalUpdateChatUserStateRequestSchema = z.object({
  pinned: z.boolean(),
}).strict();

const USER_INPUT_PART_TYPES = new Set([
  "text",
  "attachment_reference",
  "invocation_reference",
  "resource_reference",
]);

export const CanonicalChatUserInputPartSchema = CanonicalChatMessagePartSchema
  .refine((part) => USER_INPUT_PART_TYPES.has(part.type), {
    message: "Part is not accepted as user input",
  });

function validMentionCounts(parts: z.infer<typeof CanonicalChatUserInputPartSchema>[]): boolean {
  const references = parts.flatMap((part) => part.type === "resource_reference" ? [part.resource] : []);
  const agents = references.filter((reference) => reference.kind === "agent");
  const chats = references.filter((reference) => reference.kind === "chat");
  const drives = references.filter((reference) => reference.kind === "organization_drive");
  return agents.length <= 1 && chats.length <= 3 && drives.length <= 3
    && new Set(drives.map((entry) => JSON.stringify(entry.drive))).size === drives.length
    && new Set(chats.map((chat) => chat.id)).size === chats.length;
}

const MentionAwareInputPartsSchema = z.array(CanonicalChatUserInputPartSchema).min(1).max(64)
  .refine(validMentionCounts, { message: "Use one Agent and up to three distinct Chats and drive references" });

export const CanonicalCreateChatTurnRequestSchema = z.object({
  botCreation: BotCreationSnapshotSchema.optional(),
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  parts: MentionAwareInputPartsSchema,
  selection: CanonicalChatModelSelectionSchema,
  interactionMode: canonicalReferenceId(80),
  permissionMode: canonicalReferenceId(80),
  executionRoot: CanonicalChatExecutionRootRefSchema.optional(),
  routineCreation: z.literal("matrix").optional(),
  /** WS-5 A3: reply to an earlier message; the gateway resolves the quoted excerpt itself. */
  replyTo: z.object({ messageId: CanonicalChatMessageIdSchema }).strict().optional(),
}).strict();

export const CanonicalChatQueuedTurnIdSchema = canonicalReferenceId(128)
  .refine((value) => value.startsWith("qturn_"), {
    message: "Invalid queued Turn identifier",
  });

/** Original admission identity, before Agent/Bot execution settings are applied.
 * Hash this exact preimage with SHA-256 in the caller's runtime. Revision and
 * request key fence the write separately and are intentionally excluded.
 */
export function canonicalChatTurnRequestIdentity(input: Pick<CanonicalCreateChatTurnRequest,
  "parts" | "selection" | "interactionMode" | "permissionMode" | "executionRoot" | "routineCreation" | "botCreation"> & { replyTo?: { messageId: string } }): string {
  // The reply target is part of the request: reusing a request id with another reply target is a different request.
  // Omitted when absent, so identities stored before replies existed still match.
  return JSON.stringify({ parts: input.parts, selection: input.selection,
    interactionMode: input.interactionMode, permissionMode: input.permissionMode,
    executionRoot: input.executionRoot ?? null,
    ...(input.botCreation ? { botCreation: input.botCreation } : {}),
    ...(input.routineCreation ? { routineCreation: input.routineCreation } : {}),
    ...(input.replyTo ? { replyTo: input.replyTo.messageId } : {}) });
}

export const CanonicalQueueChatTurnRequestSchema = CanonicalCreateChatTurnRequestSchema;

export const CanonicalUpdateQueuedChatTurnRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  parts: MentionAwareInputPartsSchema,
}).strict();

export const CanonicalSteerQueuedChatTurnRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  expectedTurnId: CanonicalChatTurnSchema.shape.id,
}).strict();

export const CanonicalSteerChatRunRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  expectedTurnId: CanonicalChatTurnSchema.shape.id,
  parts: z.array(CanonicalChatUserInputPartSchema).min(1).max(64).refine((parts) => !parts.some(
    (part) => part.type === "resource_reference" && ["agent", "chat", "organization_drive"].includes(part.resource.kind),
  ), { message: "Queue Agent, Chat and company drive references as a new turn" }),
}).strict();

export const CanonicalChatRunSteeringResponseSchema = z.object({
  runId: CanonicalChatRunIdSchema,
  turnId: CanonicalChatTurnSchema.shape.id,
  message: CanonicalChatMessageSchema,
  steering: z.enum(["accepted", "already_accepted"]),
}).strict().superRefine((response, ctx) => {
  if (response.message.runId !== response.runId
    || response.message.turnId !== response.turnId
    || response.message.role !== "user"
    || response.message.state !== "committed") {
    ctx.addIssue({ code: "custom", message: "Steering relationship mismatch" });
  }
});

export const CanonicalChatQueuedTurnSchema = z.object({
  context: ChatRunContextSchema.optional(),
  routineCreation: z.literal("matrix").optional(),
  id: CanonicalChatQueuedTurnIdSchema,
  chatId: CanonicalChatSchema.shape.id,
  clientRequestId: CanonicalChatRequestIdSchema,
  position: z.number().int().min(1).max(20),
  parts: z.array(CanonicalChatUserInputPartSchema).min(1).max(64),
  selection: CanonicalChatModelSelectionSchema,
  interactionMode: canonicalReferenceId(80),
  permissionMode: canonicalReferenceId(80),
  executionRoot: CanonicalChatExecutionRootRefSchema.optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict();

export const CanonicalChatQueueAdmissionResponseSchema = z.object({
  queuedTurn: CanonicalChatQueuedTurnSchema,
  queueDepth: z.number().int().min(0).max(20),
  alreadyClaimed: z.boolean().optional(),
}).strict();

export const CanonicalChatQueueUpdateResponseSchema = z.object({
  queuedTurn: CanonicalChatQueuedTurnSchema,
}).strict();

export const CanonicalCancelQueuedChatTurnRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

export const CanonicalChatQueueCancellationResponseSchema = z.object({
  queuedTurnId: CanonicalChatQueuedTurnIdSchema,
  queueDepth: z.number().int().min(0).max(20),
  cancellation: z.enum(["cancelled", "already_cancelled"]),
}).strict();

export const CanonicalReorderQueuedChatTurnsRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  queuedTurnIds: z.array(CanonicalChatQueuedTurnIdSchema).max(20),
}).strict().refine((input) => new Set(input.queuedTurnIds).size === input.queuedTurnIds.length, {
  message: "Queued Turn identifiers must be unique",
});

export const CanonicalChatQueueReorderResponseSchema = z.object({
  queuedTurns: z.array(CanonicalChatQueuedTurnSchema).max(20),
}).strict();

export const CanonicalCancelChatRunRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
}).strict();

export const CanonicalSubmitChatInputRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  answer: z.string().trim().min(1).max(32_000).refine(value => new TextEncoder().encode(value).byteLength <= 32 * 1024).optional(),
  structuredAnswers: z.record(canonicalReferenceId(128), z.array(z.string().trim().min(1).max(400).refine(value => new TextEncoder().encode(value).byteLength <= 700)).min(1).max(11))
    .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= 8).optional(),
}).strict().refine(value => value.answer !== undefined || value.structuredAnswers !== undefined)
  .refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 40 * 1024);
export const CanonicalChatInputSubmissionResponseSchema = z.object({
  requestId: canonicalReferenceId(128),
  submission: z.enum(["accepted", "already_submitted"]),
}).strict();
export type CanonicalSubmitChatInputRequest = z.infer<typeof CanonicalSubmitChatInputRequestSchema>;
export type CanonicalChatInputSubmissionResponse = z.infer<typeof CanonicalChatInputSubmissionResponseSchema>;

export const CanonicalSubmitChatApprovalRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  decision: CanonicalChatApprovalDecisionSchema,
  actionDigest: CanonicalChatActionDigestSchema.optional(),
  browserApproval: BrowserApprovalIntentSchema.optional(),
}).strict().superRefine((request, context) => {
  if (request.browserApproval && (!request.actionDigest || request.decision !== browserCanonicalDecision(request.browserApproval.decision))) {
    context.addIssue({ code: "custom", path: ["browserApproval"], message: "Browser decision must match its exact action and scope" });
  }
});

const PreviewDriveActionSchema = z.object({
  service: z.literal("google_drive"),
  action: z.literal("list_files"),
  label: z.string().min(1).max(100).refine(value => value.trim() === value && value.trim().length > 0),
  params: z.object({ maxResults: z.number().int().min(1).max(3) }).strict(),
}).strict();

/** Pure canonical preimage; callers hash this with SHA-256 in their own runtime. */
export function previewDriveActionCanonical(input: unknown): string | null {
  const parsed = PreviewDriveActionSchema.safeParse(input);
  if (!parsed.success) return null;
  const { service, action, label, params } = parsed.data;
  return `matrix-preview-drive-action:v1\0${JSON.stringify([service, action, label, params.maxResults])}`;
}

/** Match Platform and Gateway turn-intent body hashes after strict API parsing. */
export function canonicalPreviewDriveTurnBody(input: unknown): string {
  return JSON.stringify(CanonicalCreateChatTurnRequestSchema.parse(input));
}

export const CanonicalRetryChatTurnRequestSchema = z.object({
  clientRequestId: CanonicalChatRequestIdSchema,
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

export const CanonicalAcknowledgeChatCompletionRequestSchema = z.object({}).strict();

export const CanonicalChatLatestSuccessfulCompletionSchema = z.object({
  runId: CanonicalChatRunIdSchema,
  completedAt: IsoTimestampSchema,
  unacknowledged: z.boolean(),
}).strict();

export const CanonicalChatReadStateSchema = z.object({
  unread: z.boolean(),
  markedUnread: z.boolean(),
  version: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  readThroughSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  latestIncomingSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

export const CanonicalUpdateChatReadStateRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("mark_unread") }).strict(),
  z.object({
    type: z.literal("mark_read"),
    throughSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    baseVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }).strict(),
]);
export type CanonicalChatReadState = z.infer<typeof CanonicalChatReadStateSchema>;
export type CanonicalUpdateChatReadStateRequest = z.infer<typeof CanonicalUpdateChatReadStateRequestSchema>;

export const CanonicalChatImportSourceSchema = z.object({ harness: z.enum(["claude", "codex", "chatgpt", "claude_ai", "gemini"]) }).strict();
export type CanonicalChatImportSource = z.infer<typeof CanonicalChatImportSourceSchema>;

export const CanonicalChatRecordSchema = z.object({
  importSource: CanonicalChatImportSourceSchema.optional(),
  readState: CanonicalChatReadStateSchema.optional(),
  chat: CanonicalChatSchema,
  projectId: canonicalReferenceId(160).optional(),
  providerBinding: CanonicalChatProviderBindingSchema.optional(),
  activeRun: CanonicalChatActiveRunProjectionSchema.optional(),
  latestSuccessfulCompletion: CanonicalChatLatestSuccessfulCompletionSchema.optional(),
}).strict().superRefine((record, ctx) => {
  if (record.providerBinding !== undefined
    && record.chat.currentSelection?.instanceId !== record.providerBinding.instanceId) {
    ctx.addIssue({
      code: "custom",
      path: ["chat", "currentSelection", "instanceId"],
      message: "Bound Chat selection must use its immutable Provider Instance",
    });
  }
});

export const CanonicalChatListResponseSchema = z.object({
  items: z.array(CanonicalChatRecordSchema).max(100),
  nextCursor: CanonicalChatApiCursorSchema.optional(),
}).strict();

export const CANONICAL_CHAT_DETAIL_TURN_LIMIT = 100;

export const CanonicalChatDetailResponseSchema = z.object({
  record: CanonicalChatRecordSchema,
  messages: z.array(CanonicalChatMessageSchema).max(200),
  turns: z.array(CanonicalChatTurnSchema).max(CANONICAL_CHAT_DETAIL_TURN_LIMIT),
  runs: z.array(CanonicalChatRunSchema).max(100),
  activities: z.array(CanonicalChatRunActivitySchema).max(500),
  queuedTurns: z.array(CanonicalChatQueuedTurnSchema).max(20).optional(),
  terminalSessionIds: z.array(canonicalReferenceId(128)).max(100).optional(),
  nextCursor: CanonicalChatApiCursorSchema.optional(),
}).strict().superRefine((detail, ctx) => {
  const chatId = detail.record.chat.id;
  for (const [key, values] of [
    ["messages", detail.messages],
    ["turns", detail.turns],
    ["runs", detail.runs],
    ["activities", detail.activities],
  ] as const) {
    values.forEach((value, index) => {
      if (value.chatId !== chatId) {
        ctx.addIssue({ code: "custom", path: [key, index, "chatId"], message: "Chat mismatch" });
      }
    });
  }
});

export const CanonicalChatTurnAdmissionResponseSchema = z.object({
  record: CanonicalChatRecordSchema,
  message: CanonicalChatMessageSchema,
  turn: CanonicalChatTurnSchema,
  run: CanonicalChatRunSchema,
  admission: z.enum(["accepted", "already_accepted"]),
}).strict().superRefine((response, ctx) => {
  const chatId = response.record.chat.id;
  if (response.message.chatId !== chatId
    || response.turn.chatId !== chatId
    || response.run.chatId !== chatId) {
    ctx.addIssue({ code: "custom", message: "Admission Chat mismatch" });
  }
  if (response.message.turnId !== response.turn.id
    || response.turn.inputMessageId !== response.message.id
    || response.run.turnId !== response.turn.id) {
    ctx.addIssue({ code: "custom", message: "Admission relationship mismatch" });
  }
});

export const CanonicalChatRunCancellationResponseSchema = z.object({
  run: CanonicalChatRunSchema,
  cancellation: z.enum(["aborted", "already_terminal"]),
}).strict();

export const CanonicalChatApprovalSubmissionResponseSchema = z.object({
  approvalId: canonicalReferenceId(128),
  decision: CanonicalChatApprovalDecisionSchema,
  submission: z.literal("accepted"),
}).strict();

export const CanonicalChatApprovalOutcomeResponseSchema = z.object({
  decision: CanonicalChatApprovalDecisionSchema,
  reason: z.literal("expired").optional(),
}).strict();
export type CanonicalChatApprovalOutcomeResponse = z.infer<typeof CanonicalChatApprovalOutcomeResponseSchema>;

export const CanonicalChatRunAdmissionResponseSchema = z.object({
  record: CanonicalChatRecordSchema,
  turn: CanonicalChatTurnSchema,
  run: CanonicalChatRunSchema,
  admission: z.enum(["accepted", "already_accepted"]),
}).strict().superRefine((response, ctx) => {
  const chatId = response.record.chat.id;
  if (response.turn.chatId !== chatId || response.run.chatId !== chatId
    || response.run.turnId !== response.turn.id) {
    ctx.addIssue({ code: "custom", message: "Run admission relationship mismatch" });
  }
});

export type CanonicalCreateChatTargetRequest = z.infer<typeof CanonicalCreateChatTargetRequestSchema>;
export type CanonicalCreateChatRequest = z.infer<typeof CanonicalCreateChatRequestSchema>;
export type CanonicalChatEventCursor = z.infer<typeof CanonicalChatEventCursorSchema>;
export type CanonicalChatOutboxEventType = z.infer<typeof CanonicalChatOutboxEventTypeSchema>;
export type CanonicalChatStreamEvent = z.infer<typeof CanonicalChatStreamEventSchema>;
export type CanonicalChatStreamServerFrame = z.infer<typeof CanonicalChatStreamServerFrameSchema>;
export type CanonicalUpdateChatProjectRequest = z.infer<typeof CanonicalUpdateChatProjectRequestSchema>;
export type CanonicalUpdateChatTitleRequest = z.infer<typeof CanonicalUpdateChatTitleRequestSchema>;
export type CanonicalUpdateChatUserStateRequest = z.infer<typeof CanonicalUpdateChatUserStateRequestSchema>;
export type CanonicalCreateChatTurnRequest = z.infer<typeof CanonicalCreateChatTurnRequestSchema>;
export type CanonicalQueueChatTurnRequest = z.infer<typeof CanonicalQueueChatTurnRequestSchema>;
export type CanonicalUpdateQueuedChatTurnRequest = z.infer<
  typeof CanonicalUpdateQueuedChatTurnRequestSchema
>;
export type CanonicalSteerQueuedChatTurnRequest = z.infer<
  typeof CanonicalSteerQueuedChatTurnRequestSchema
>;
export type CanonicalSteerChatRunRequest = z.infer<typeof CanonicalSteerChatRunRequestSchema>;
export type CanonicalChatRunSteeringResponse = z.infer<
  typeof CanonicalChatRunSteeringResponseSchema
>;
export type CanonicalChatQueuedTurn = z.infer<typeof CanonicalChatQueuedTurnSchema>;
export type CanonicalChatQueueAdmissionResponse = z.infer<
  typeof CanonicalChatQueueAdmissionResponseSchema
>;
export type CanonicalChatQueueUpdateResponse = z.infer<
  typeof CanonicalChatQueueUpdateResponseSchema
>;
export type CanonicalCancelQueuedChatTurnRequest = z.infer<
  typeof CanonicalCancelQueuedChatTurnRequestSchema
>;
export type CanonicalChatQueueCancellationResponse = z.infer<
  typeof CanonicalChatQueueCancellationResponseSchema
>;
export type CanonicalReorderQueuedChatTurnsRequest = z.infer<
  typeof CanonicalReorderQueuedChatTurnsRequestSchema
>;
export type CanonicalChatQueueReorderResponse = z.infer<
  typeof CanonicalChatQueueReorderResponseSchema
>;
export type CanonicalCancelChatRunRequest = z.infer<typeof CanonicalCancelChatRunRequestSchema>;
export type CanonicalSubmitChatApprovalRequest = z.infer<typeof CanonicalSubmitChatApprovalRequestSchema>;
export type CanonicalRetryChatTurnRequest = z.infer<typeof CanonicalRetryChatTurnRequestSchema>;
export type CanonicalAcknowledgeChatCompletionRequest = z.infer<
  typeof CanonicalAcknowledgeChatCompletionRequestSchema
>;
export type CanonicalChatLatestSuccessfulCompletion = z.infer<
  typeof CanonicalChatLatestSuccessfulCompletionSchema
>;
export type CanonicalChatRecord = z.infer<typeof CanonicalChatRecordSchema>;
export type CanonicalChatListResponse = z.infer<typeof CanonicalChatListResponseSchema>;
export type CanonicalChatDetailResponse = z.infer<typeof CanonicalChatDetailResponseSchema>;
export type CanonicalChatTurnAdmissionResponse = z.infer<typeof CanonicalChatTurnAdmissionResponseSchema>;
export type CanonicalChatRunCancellationResponse = z.infer<typeof CanonicalChatRunCancellationResponseSchema>;
export type CanonicalChatApprovalSubmissionResponse = z.infer<typeof CanonicalChatApprovalSubmissionResponseSchema>;
export type CanonicalChatRunAdmissionResponse = z.infer<typeof CanonicalChatRunAdmissionResponseSchema>;
