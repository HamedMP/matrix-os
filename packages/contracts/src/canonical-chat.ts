import { CanonicalChatModelSelectionSchema } from "#canonical-chat-selection";
export { CanonicalChatModelSelectionSchema } from "#canonical-chat-selection";
import { BotSetupQuestionSchema, BotProposalActivitySchema, BotConnectionRequestedSchema } from "#bot-creation-draft";
import { RoutineChatReceiptPartSchema } from "#routine-chat-receipt";
import { BrowserApprovalLifecycleSchema, BrowserGrantViewSchema } from "#browser-chat-approval";
import { CanonicalChatCommandPreviewSchema } from "#command-preview";
export { CanonicalChatCommandPreviewSchema } from "#command-preview";
import { ImportedChatProvenancePartSchema, ImportedChatReferencePartSchema } from "#canonical-chat-import-parts";
import { z } from "zod/v4";
import { OrganizationDriveContextReferenceSchema } from "#organization-drive-context";
import { ChatSubagentSchema } from "#chat-subagent";
import { ChatRunContextSchema, isChatAgentDriver } from "#chat-agent-context";
import { IsoTimestampSchema, ProviderModelReferenceSchema } from "#contract-primitives";
import { UserInputQuestionListSchema, MAX_AGENT_ATTACHMENT_BYTES, ProtectedToolOutputSchema } from "#agent-thread-contracts";
import {
  CanonicalChatExecutionRootRefSchema,
  CanonicalProviderDriverKindSchema,
  canonicalBoundedText,
  canonicalEncodedByteLength,
  canonicalReferenceId,
  canonicalSafeErrorText,
  canonicalSafeLabel,
  canonicalOwnerRelativePath,
} from "#canonical-chat-primitives";
import { FileResourceRefSchema } from "#file-preview";

const SAFE_ID_BODY = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();

function prefixedId(prefix: string) {
  return z.string()
    .min(prefix.length + 1)
    .max(prefix.length + 128)
    .startsWith(prefix)
    .refine((value) => SAFE_ID_BODY.test(value.slice(prefix.length)), {
      message: "Invalid identifier",
    });
}

export const CanonicalChatIdSchema = prefixedId("chat_");
export const CanonicalChatTurnIdSchema = prefixedId("cturn_");
export const CanonicalChatRunIdSchema = prefixedId("run_");
export const CanonicalChatMessageIdSchema = prefixedId("msg_");
export const CanonicalChatRequestIdSchema = prefixedId("req_");
/** Lowercase SHA-256 digest of one normalized integration action. */
export const CanonicalChatActionDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const CanonicalProviderInstanceIdSchema = canonicalReferenceId(128);
export const CanonicalChatAttachmentKindSchema = z.enum(["file", "image", "diff", "structured_ref"]);
export const CanonicalChatModelReferenceSchema = ProviderModelReferenceSchema;
const CanonicalChatRelativePathSchema = z.string()
  .min(1)
  .max(4096)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\\u0000\r\n]+$/);

export const CanonicalOwnerScopeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("personal"),
    ownerId: canonicalReferenceId(160),
  }).strict(),
  z.object({
    type: z.literal("organization"),
    ownerId: canonicalReferenceId(160),
  }).strict(),
]);

export const CanonicalChatAttentionSchema = z.enum([
  "none",
  "approval_required",
  "input_required",
  "failed",
]);

export const CanonicalChatInvocationSchema = z.object({
  kind: z.enum(["skill", "command"]),
  descriptorId: canonicalReferenceId(80),
  invocation: z.string().min(2).max(81).regex(/^\/[a-z][a-z0-9_-]{0,79}$/),
  arguments: canonicalBoundedText(4_000, 16 * 1024).optional(),
}).strict();

export const CanonicalChatResourceKindSchema = z.enum([
  "file",
  "folder",
  "project",
  "task",
  "app",
  "terminal_session",
  "agent",
  "chat",
  "organization_drive",
]);

export const CanonicalChatResourceReferenceSchema = z.object({
  kind: CanonicalChatResourceKindSchema,
  drive: OrganizationDriveContextReferenceSchema.optional(),
  id: canonicalReferenceId(160),
  label: canonicalSafeLabel(280, 1_120),
  path: CanonicalChatRelativePathSchema.optional(),
  revision: canonicalReferenceId(160).optional(),
}).strict().superRefine((resource, context) => {
  if ((resource.kind === "organization_drive") !== (resource.drive !== undefined) || (resource.drive && resource.id !== resource.drive.scopeId)) {
    context.addIssue({ code: "custom", path: ["drive"], message: "Drive references require matching organization scope identity" });
  }
  if (resource.path && resource.kind !== "file" && resource.kind !== "folder") {
    context.addIssue({ code: "custom", path: ["path"], message: "Only file and folder resources may include a path" });
  }
});

export const CanonicalChatCollaborationSchema = z.object({
  mode: z.enum(["private", "shared"]),
  membership: z.object({
    role: z.enum(["owner", "editor", "viewer"]),
    memberCount: z.number().int().min(1).max(10_000),
  }).strict().optional(),
}).strict().superRefine((collaboration, ctx) => {
  if (collaboration.mode === "shared" && collaboration.membership === undefined) {
    ctx.addIssue({ code: "custom", path: ["membership"], message: "Shared Chat requires membership" });
  }
});

export const CanonicalChatUserStateSchema = z.object({
  readThroughSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  pinned: z.boolean(),
  muted: z.boolean(),
}).strict();

export const CanonicalChatShellStateSchema = z.object({
  lastSurface: z.enum(["global", "project"]),
  inspectorOpen: z.boolean(),
}).strict();

export const CanonicalChatForkProvenanceSchema = z.object({
  parentChatId: CanonicalChatIdSchema,
  throughMessageId: CanonicalChatMessageIdSchema,
}).strict();

export const CanonicalChatSchema = z.object({
  id: CanonicalChatIdSchema,
  ownerScope: CanonicalOwnerScopeSchema,
  title: canonicalBoundedText(200, 1024),
  titleVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  activityAt: IsoTimestampSchema.optional(),
  lifecycle: z.enum(["active", "archived"]),
  archivedAt: IsoTimestampSchema.optional(),
  attention: CanonicalChatAttentionSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  messageCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  collaboration: CanonicalChatCollaborationSchema.optional(),
  userState: CanonicalChatUserStateSchema.optional(),
  shellState: CanonicalChatShellStateSchema.optional(),
  forkProvenance: CanonicalChatForkProvenanceSchema.optional(),
  lastMessagePreview: canonicalBoundedText(280, 1_120).optional(),
  currentSelection: CanonicalChatModelSelectionSchema.optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict();

export const CanonicalChatTurnSchema = z.object({
  id: CanonicalChatTurnIdSchema,
  chatId: CanonicalChatIdSchema,
  clientRequestId: CanonicalChatRequestIdSchema,
  baseMessageSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  inputMessageId: CanonicalChatMessageIdSchema,
  status: z.enum(["accepted", "running", "completed", "failed", "aborted"]),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict();

export const CanonicalChatRunSchema = z.object({
  id: CanonicalChatRunIdSchema,
  chatId: CanonicalChatIdSchema,
  turnId: CanonicalChatTurnIdSchema,
  attempt: z.number().int().min(1).max(100),
  driverKind: CanonicalProviderDriverKindSchema,
  instanceId: CanonicalProviderInstanceIdSchema,
  selection: CanonicalChatModelSelectionSchema,
  interactionMode: canonicalReferenceId(80),
  permissionMode: canonicalReferenceId(80),
  executionRoot: CanonicalChatExecutionRootRefSchema.optional(),
  executionRootFingerprint: z.string().length(64).regex(/^[a-f0-9]{64}$/).optional(),
  status: z.enum([
    "accepted",
    "running",
    "waiting_for_approval",
    "waiting_for_input",
    "completed",
    "failed",
    "aborted",
  ]),
  outcome: z.enum(["completed", "failed", "aborted"]).optional(),
  startedAt: IsoTimestampSchema.optional(),
  completedAt: IsoTimestampSchema.optional(),
  historyBoundarySeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  context: ChatRunContextSchema.optional(),
  capabilitySnapshot: z.object({
    revision: canonicalReferenceId(160),
    rootChat: z.boolean(),
    attachments: z.array(CanonicalChatAttachmentKindSchema).max(8),
    resources: z.array(CanonicalChatResourceKindSchema).max(7),
    tools: z.array(canonicalReferenceId(80)).max(128),
    approvals: z.boolean(),
    userInput: z.boolean(),
    resume: z.boolean(),
    cancellation: z.boolean(),
    steering: z.enum(["none", "same_run"]).optional(),
    worktrees: z.enum(["none", "optional", "required"]),
    interactionModes: z.array(canonicalReferenceId(80)).max(16),
    permissionModes: z.array(canonicalReferenceId(80)).max(16),
  }).strict(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict().superRefine((run, ctx) => {
  if (run.context?.agent && !isChatAgentDriver(run.driverKind)) {
    ctx.addIssue({ code: "custom", path: ["context", "agent"], message: "Saved Agent harness is unsupported" });
  }
  if (run.instanceId !== run.selection.instanceId) {
    ctx.addIssue({ code: "custom", path: ["selection", "instanceId"], message: "Run Instance mismatch" });
  }
  if ((run.executionRoot === undefined) !== (run.executionRootFingerprint === undefined)) {
    ctx.addIssue({
      code: "custom",
      path: ["executionRootFingerprint"],
      message: "Execution root and fingerprint must be stored together",
    });
  }
  if (new Set(run.capabilitySnapshot.attachments).size !== run.capabilitySnapshot.attachments.length) {
    ctx.addIssue({ code: "custom", path: ["capabilitySnapshot", "attachments"], message: "Duplicate attachment capability" });
  }
  if (new Set(run.capabilitySnapshot.tools).size !== run.capabilitySnapshot.tools.length) {
    ctx.addIssue({ code: "custom", path: ["capabilitySnapshot", "tools"], message: "Duplicate tool capability" });
  }
  for (const key of ["resources", "interactionModes", "permissionModes"] as const) {
    if (new Set(run.capabilitySnapshot[key]).size !== run.capabilitySnapshot[key].length) {
      ctx.addIssue({ code: "custom", path: ["capabilitySnapshot", key], message: "Duplicate capability" });
    }
  }
  if (!run.capabilitySnapshot.interactionModes.includes(run.interactionMode)) {
    ctx.addIssue({ code: "custom", path: ["interactionMode"], message: "Interaction mode is not in the Run snapshot" });
  }
  if (!run.capabilitySnapshot.permissionModes.includes(run.permissionMode)) {
    ctx.addIssue({ code: "custom", path: ["permissionMode"], message: "Permission mode is not in the Run snapshot" });
  }
  const terminal = run.status === "completed" || run.status === "failed" || run.status === "aborted";
  if (terminal !== (run.outcome !== undefined)) {
    ctx.addIssue({
      code: "custom",
      path: ["outcome"],
      message: "Run outcome must be present exactly for terminal states",
    });
  }
  if (run.outcome !== undefined && run.outcome !== run.status) {
    ctx.addIssue({
      code: "custom",
      path: ["outcome"],
      message: "Run outcome must match terminal status",
    });
  }
  if (run.status !== "accepted" && run.startedAt === undefined) {
    ctx.addIssue({ code: "custom", path: ["startedAt"], message: "Started Run requires startedAt" });
  }
  if (terminal !== (run.completedAt !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["completedAt"], message: "Terminal Run requires completedAt" });
  }
});

export const CanonicalChatApprovalDecisionSchema = z.enum([
  "approve",
  "approve_for_session",
  "decline",
  "cancel",
]);

export const CanonicalChatMessagePartSchema = z.discriminatedUnion("type", [
  RoutineChatReceiptPartSchema,
  ImportedChatProvenancePartSchema,
  ImportedChatReferencePartSchema,
  z.object({
    type: z.literal("text"),
    text: canonicalBoundedText(32_000, 96 * 1024),
  }).strict(),
  z.object({
    type: z.literal("tool_request"),
    toolCallId: canonicalReferenceId(128),
    name: canonicalSafeLabel(120, 480),
    label: canonicalSafeLabel(240, 960),
    inputPreview: canonicalSafeLabel(1_000, 4_000).optional(),
  }).strict(),
  z.object({
    type: z.literal("tool_result"),
    toolCallId: canonicalReferenceId(128),
    outcome: z.enum(["success", "failed", "cancelled"]),
    text: canonicalBoundedText(16_000, 64 * 1024).optional(),
    truncated: z.boolean(),
  }).strict(),
  z.object({
    type: z.literal("attachment_reference"),
    attachmentId: canonicalReferenceId(128),
    kind: CanonicalChatAttachmentKindSchema,
    label: canonicalSafeLabel(240, 960),
    mimeType: z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9.+/-]+$/).optional(),
    sizeBytes: z.number().int().min(0).max(MAX_AGENT_ATTACHMENT_BYTES).optional(),
    ownerReference: canonicalOwnerRelativePath().optional(),
    resource: FileResourceRefSchema.optional(),
  }).strict(),
  z.object({
    type: z.literal("approval_request"),
    approvalId: canonicalReferenceId(128),
    actionDigest: CanonicalChatActionDigestSchema.optional(),
    title: canonicalSafeLabel(160, 640),
    description: canonicalSafeLabel(1_000, 4_000),
    risk: z.enum(["low", "medium", "high"]),
    allowedDecisions: z.array(CanonicalChatApprovalDecisionSchema)
      .min(1)
      .max(4),
  }).strict(),
  z.object({
    type: z.literal("approval_result"),
    approvalId: canonicalReferenceId(128),
    decision: CanonicalChatApprovalDecisionSchema,
  }).strict(),
  z.object({
    type: z.literal("status"),
    tone: z.enum(["info", "success", "warning", "error"]),
    label: canonicalSafeLabel(240, 960),
    detail: canonicalSafeLabel(1_000, 4_000).optional(),
  }).strict(),
  z.object({
    type: z.literal("summary"),
    text: canonicalBoundedText(16_000, 64 * 1024),
    source: z.enum(["assistant", "compaction", "user"]),
  }).strict(),
  z.object({
    type: z.literal("invocation_reference"),
    invocation: CanonicalChatInvocationSchema,
  }).strict(),
  z.object({
    type: z.literal("resource_reference"),
    resource: CanonicalChatResourceReferenceSchema,
  }).strict(),
]);

/** Assistant output may cross a storage/part boundary on whitespace. Input
 * parts retain their original nonblank schema at every user boundary. */
export const CanonicalChatAssistantTextPartSchema = z.object({
  type: z.literal("text"),
  text: z.string().min(1).max(32_000).refine(text => textEncoder.encode(text).byteLength <= 96 * 1024),
}).strict();
export const CanonicalChatStoredMessagePartSchema = z.union([
  CanonicalChatMessagePartSchema, CanonicalChatAssistantTextPartSchema,
]);

export const CHAT_FOLLOW_UP_MAX_LENGTH = 360;

const suggestionText = z.string().trim().min(1).max(CHAT_FOLLOW_UP_MAX_LENGTH)
  .refine(text => !/^[/@]/.test(text) && !/[<>\u0000-\u0008\u000b-\u001f\u007f]/u.test(text));

export const ChatFollowUpSuggestionPartSchema = z.object({
  type: z.literal("follow_up_suggestion"),
  text: suggestionText,
  // Gateway projection only. HTTP and SSE omit the marker from client responses.
  grounded: z.literal(true).optional(),
}).strict();

const CanonicalChatResponseMessagePartSchema = z.union([
  CanonicalChatStoredMessagePartSchema, ChatFollowUpSuggestionPartSchema,
]);

export function chatMessageContentParts(parts: CanonicalChatMessage["parts"]): CanonicalChatMessagePart[] {
  return parts.filter(part => part.type !== "follow_up_suggestion");
}

export const CanonicalChatMessageSchema = z.object({
  id: CanonicalChatMessageIdSchema,
  chatId: CanonicalChatIdSchema,
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  role: z.enum(["user", "assistant", "tool", "system"]),
  state: z.enum(["pending", "committed", "failed"]),
  actorId: canonicalReferenceId(160).optional(),
  purpose: z.enum(["discussion", "ai_request", "assistant", "system"]).optional(),
  turnId: CanonicalChatTurnIdSchema.optional(),
  runId: CanonicalChatRunIdSchema.optional(),
  parts: z.array(CanonicalChatResponseMessagePartSchema).min(1).max(64),
  createdAt: IsoTimestampSchema,
}).strict().superRefine((message, ctx) => {
  if (canonicalEncodedByteLength(message) > 128 * 1024) {
    ctx.addIssue({ code: "custom", path: ["parts"], message: "Message exceeds encoded byte limit" });
  }
  if (message.parts.some(part => part.type === "routine_receipt") && (message.role !== "system" || message.state !== "committed" || message.runId !== undefined || message.turnId !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["parts"], message: "Routine receipts require a committed server system message" });
  }
  const suggestions = message.parts.filter(part => part.type === "follow_up_suggestion");
  if (suggestions.length && (suggestions.length > 1 || message.role !== "assistant" || message.state !== "committed"
    || !message.runId || !message.turnId || !message.parts.some(part => part.type === "text" && part.text.trim()))) {
    ctx.addIssue({ code: "custom", path: ["parts"], message: "A follow-up draft requires a committed assistant reply" });
  }
  if (message.role === "user") {
    message.parts.forEach((part, index) => {
      if (!CanonicalChatMessagePartSchema.safeParse(part).success) {
        ctx.addIssue({ code: "custom", path: ["parts", index], message: "Invalid user message part" });
      }
    });
    if (message.state !== "committed") {
      ctx.addIssue({ code: "custom", path: ["state"], message: "Canonical user messages must be committed" });
    }
    const textParts = message.parts.filter(
      (part): part is Extract<CanonicalChatMessagePart, { type: "text" }> => part.type === "text",
    );
    const totalCharacters = textParts.reduce((total, part) => total + part.text.length, 0);
    const totalBytes = textParts.reduce((total, part) => total + textEncoder.encode(part.text).byteLength, 0);
    if (totalCharacters > 24_000 || totalBytes > 96 * 1024) {
      ctx.addIssue({ code: "custom", path: ["parts"], message: "User message exceeds aggregate limit" });
    }
    message.parts.forEach((part, index) => {
      if (part.type === "text"
        && (part.text.length > 24_000 || textEncoder.encode(part.text).byteLength > 96 * 1024)) {
        ctx.addIssue({ code: "custom", path: ["parts", index, "text"], message: "User message exceeds limit" });
      }
    });
  }
  if (message.parts.filter((part) => part.type === "attachment_reference").length > 8) {
    ctx.addIssue({ code: "custom", path: ["parts"], message: "Message exceeds attachment limit" });
  }
  message.parts.forEach((part, index) => {
    if (part.type === "tool_result" && part.outcome === "failed" && part.text !== undefined
      && !canonicalSafeErrorText(16_000, 64 * 1024).safeParse(part.text).success) {
      ctx.addIssue({ code: "custom", path: ["parts", index, "text"], message: "Failed tool result is not safe" });
    }
  });
});

const CanonicalChatRunActivityBaseSchema = z.object({
  id: canonicalReferenceId(128),
  chatId: CanonicalChatIdSchema,
  runId: CanonicalChatRunIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  occurredAt: IsoTimestampSchema,
});

export const CanonicalChatSafeErrorSchema = z.object({
  code: z.enum([
    "chat_not_found",
    "chat_busy",
    "chat_conflict",
    "chat_unavailable",
    "project_required",
    "project_unavailable",
    "provider_unavailable",
    "provider_instance_locked",
    "model_unavailable",
    "capability_mismatch",
    "agent_full_access_required",
    "run_not_found",
    "run_not_resumable",
    "run_unavailable",
    "history_window_required",
    "migration_in_progress",
    "run_failed",
    "insufficient_credit",
    "credit_reserved",
    "budget_exceeded",
    "resource_unavailable",
    "authorization_failed",
    "service_unavailable",
  ]),
  safeMessage: canonicalSafeErrorText(180, 720),
  retryable: z.boolean(),
  recoveryActions: z.array(z.enum([
    "retry",
    "select_provider",
    "open_setup_terminal",
    "fork_chat",
    "start_new_chat",
    "return_to_project",
  ])).max(5).optional(),
}).strict().superRefine((error, ctx) => {
  if (error.code === "provider_instance_locked") {
    const actions = new Set(error.recoveryActions ?? []);
    if (!actions.has("fork_chat") || !actions.has("start_new_chat")) {
      ctx.addIssue({
        code: "custom",
        path: ["recoveryActions"],
        message: "Locked Provider errors require Fork and New Chat recovery",
      });
    }
  }
});

export const CanonicalChatAgentActivityKindSchema = z.enum([
  "phase",
  "reasoning",
  "plan",
  "command",
  "file_change",
  "mcp_tool",
  "dynamic_tool",
  "delegation",
  "web_search",
  "image_inspection",
  "image_generation",
]);

export const CanonicalChatAgentActivityStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "cancelled",
  "partial",
]);

export const CanonicalChatAgentActivityPayloadSchema = z.object({
  activityId: canonicalReferenceId(128),
  kind: CanonicalChatAgentActivityKindSchema,
  subagent: ChatSubagentSchema.optional(),
  label: canonicalSafeLabel(240, 960),
  status: CanonicalChatAgentActivityStatusSchema,
  summary: canonicalSafeLabel(1_000, 4_000).optional(),
  preview: CanonicalChatCommandPreviewSchema.optional(),
  protectedPreview: ProtectedToolOutputSchema.optional(),
  previewKind: z.enum(["command", "path", "text"]).optional(),
  detail: canonicalSafeLabel(2_000, 8_000).optional(),
}).strict().superRefine((activity, context) => {
  if (activity.subagent && activity.kind !== "delegation") {
    context.addIssue({ code: "custom", path: ["subagent"], message: "Child evidence belongs to delegation activity" });
  }
  if ((activity.preview === undefined) !== (activity.previewKind === undefined)) {
    context.addIssue({
      code: "custom",
      path: activity.preview === undefined ? ["preview"] : ["previewKind"],
      message: "Activity preview and kind must be provided together",
    });
  }
});

export const CanonicalChatToolOutputTextSchema = canonicalSafeErrorText(4_000, 16 * 1024);

export const CanonicalChatRunActivitySchema = z.discriminatedUnion("type", [
  CanonicalChatRunActivityBaseSchema.extend({ type: z.literal("bot.draft.proposed"), ...BotProposalActivitySchema.shape }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({ type: z.literal("bot.setup.question"), ...BotSetupQuestionSchema.shape }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({ type: z.literal("bot.connection.requested"), ...BotConnectionRequestedSchema.shape }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("run.status"),
    status: z.enum([
      "accepted",
      "running",
      "waiting_for_approval",
      "waiting_for_input",
      "completed",
      "failed",
      "aborted",
    ]),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("turn.status"),
    turnId: CanonicalChatTurnIdSchema,
    status: z.enum(["accepted", "running", "completed", "failed", "aborted"]),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("assistant.delta"),
    messageId: CanonicalChatMessageIdSchema,
    delta: canonicalBoundedText(4_000, 16 * 1024),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("tool.output"),
    toolCallId: canonicalReferenceId(128),
    text: CanonicalChatToolOutputTextSchema,
    protectedOutput: ProtectedToolOutputSchema.optional(),
    truncated: z.boolean(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("tool.progress"),
    toolCallId: canonicalReferenceId(128),
    label: canonicalSafeLabel(240, 960),
    status: z.enum(["queued", "running", "completed", "failed", "cancelled"]),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("agent.activity"),
    ...CanonicalChatAgentActivityPayloadSchema.shape,
    /** One row per step, updated in place: occurredAt stays its start; this records when it settled (3b.3 duration). */
    settledAt: z.iso.datetime().optional(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("review.ready"),
    reviewId: canonicalReferenceId(128),
    summary: z.object({
      changedFileCount: z.number().int().min(0).max(10_000),
      additions: z.number().int().min(0).max(1_000_000),
      deletions: z.number().int().min(0).max(1_000_000),
      partial: z.boolean(),
    }).strict(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("terminal.bound"),
    terminalSessionId: canonicalReferenceId(128),
    terminalSessionCreatedAt: z.iso.datetime(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("run.error"),
    error: CanonicalChatSafeErrorSchema,
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("approval.requested"),
    approvalId: canonicalReferenceId(128),
    actionDigest: CanonicalChatActionDigestSchema.optional(),
    title: canonicalSafeLabel(160, 640),
    risk: z.enum(["low", "medium", "high"]),
    safeDescription: z.string().min(1).max(4_000).optional(),
    allowedDecisions: z.array(CanonicalChatApprovalDecisionSchema).min(1).max(4),
    browserApproval: BrowserApprovalLifecycleSchema.optional(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("approval.resolved"),
    approvalId: canonicalReferenceId(128),
    decision: CanonicalChatApprovalDecisionSchema,
    browserApproval: BrowserApprovalLifecycleSchema.optional(),
    browserGrant: BrowserGrantViewSchema.optional(),
    reason: z.enum(["expired"]).optional(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("input.requested"),
    requestId: canonicalReferenceId(128),
    title: canonicalSafeLabel(160, 640),
    safeDescription: canonicalSafeLabel(600, 2_400).optional(),
    questions: UserInputQuestionListSchema.optional(),
    expiresAt: z.iso.datetime().optional(),
    asynchronous: z.boolean().optional(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("input.submitted"),
    requestId: canonicalReferenceId(128),
    clientRequestId: CanonicalChatRequestIdSchema,
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("input.resolved"),
    requestId: canonicalReferenceId(128),
    reason: z.enum(["answered", "cancelled", "expired"]).optional(),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("resource.changed"),
    resourceId: canonicalReferenceId(160),
    resourceKind: z.enum(["file", "folder", "project", "task", "app", "terminal_session"]),
    changeKind: z.enum(["created", "updated", "deleted", "renamed"]),
  }).strict(),
  CanonicalChatRunActivityBaseSchema.extend({
    type: z.literal("message.committed"),
    messageId: CanonicalChatMessageIdSchema,
    seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  }).strict(),
]);

export type CanonicalOwnerScope = z.infer<typeof CanonicalOwnerScopeSchema>;
export type CanonicalChatModelSelection = z.infer<typeof CanonicalChatModelSelectionSchema>;
export type CanonicalChatAttachmentKind = z.infer<typeof CanonicalChatAttachmentKindSchema>;
export type CanonicalChatResourceKind = z.infer<typeof CanonicalChatResourceKindSchema>;
export type CanonicalChatInvocation = z.infer<typeof CanonicalChatInvocationSchema>;
export type CanonicalChatResourceReference = z.infer<typeof CanonicalChatResourceReferenceSchema>;
export type CanonicalChatCollaboration = z.infer<typeof CanonicalChatCollaborationSchema>;
export type CanonicalChatUserState = z.infer<typeof CanonicalChatUserStateSchema>;
export type CanonicalChatShellState = z.infer<typeof CanonicalChatShellStateSchema>;
export type CanonicalChatForkProvenance = z.infer<typeof CanonicalChatForkProvenanceSchema>;
export type CanonicalChat = z.infer<typeof CanonicalChatSchema>;
export type CanonicalChatTurn = z.infer<typeof CanonicalChatTurnSchema>;
export type CanonicalChatRun = z.infer<typeof CanonicalChatRunSchema>;
export type CanonicalChatMessagePart = z.infer<typeof CanonicalChatMessagePartSchema>;
export type CanonicalChatMessage = z.infer<typeof CanonicalChatMessageSchema>;
export type CanonicalChatRunActivity = z.infer<typeof CanonicalChatRunActivitySchema>;
export type CanonicalChatApprovalDecision = z.infer<typeof CanonicalChatApprovalDecisionSchema>;
export type CanonicalChatSafeError = z.infer<typeof CanonicalChatSafeErrorSchema>;
export type CanonicalChatAgentActivityKind = z.infer<typeof CanonicalChatAgentActivityKindSchema>;
export type CanonicalChatAgentActivityStatus = z.infer<typeof CanonicalChatAgentActivityStatusSchema>;

export { canonicalChatToolDetail } from "#canonical-chat-tool-details";
export { canonicalChatToolActivities, canonicalChatToolActivityState, type CanonicalToolActivity } from "#canonical-chat-tool-activities";
