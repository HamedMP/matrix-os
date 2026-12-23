import { codexToolOutput, coarseToolOutputText } from "./codex-tool-output.mjs";
import { CODEX_FAILURE_REASONS, codexTerminalFailureReason, type CodexFailureReason } from "./codex-terminal-failure.mjs";
import { z } from "zod/v4";
import {
  AgentThreadEventSchema,
  AgentAttachmentSchema,
  ChatSubagentSchema,
  AgentToolPreviewSchema,
  AgentToolDetailSchema,
  CanonicalChatToolOutputTextSchema,
  ProtectedToolOutputSchema,
  ApprovalIdSchema,
  CorrelationIdSchema,
  RequestIdSchema,
  SafeDisplayStringSchema,
  UserInputQuestionSchema,
  type AgentThreadEvent,
} from "@matrix-os/contracts";
import { safePublishedText } from "../chat/safe-activity-projection.js";
import { AiTokenUsageSchema, type AiTokenUsage } from "../ai-analytics.js";

const MAX_CODEX_JSON_LINE_BYTES = 64 * 1024;
const MAX_ASSISTANT_DELTA_CHARS = 4_000;
const MAX_FILE_CHANGES = 200;

const CodexItemIdSchema = z.string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/)
  .refine((value) => !value.includes(".."));
const CodexProviderThreadIdSchema = z.string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/);
const CodexTextSchema = z.string().max(64 * 1024);
const CodexStatusSchema = z.enum(["in_progress", "completed", "failed", "declined"]);

const AgentMessageItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("agent_message"),
  text: CodexTextSchema,
}).passthrough();
const CommandItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("command_execution"),
  command: CodexTextSchema,
  aggregated_output: CodexTextSchema,
  exit_code: z.number().int().nullable(),
  status: CodexStatusSchema,
}).passthrough();
const FileChangeItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("file_change"),
  changes: z.array(z.object({
    path: z.string().min(1).max(4096),
    kind: z.enum(["add", "delete", "update"]),
  }).passthrough()).max(MAX_FILE_CHANGES),
  status: z.enum(["in_progress", "completed", "failed"]),
}).passthrough();
const McpToolItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("mcp_tool_call"),
  server: CodexItemIdSchema,
  tool: CodexItemIdSchema,
  status: z.enum(["in_progress", "completed", "failed"]),
  result: z.unknown().nullable().optional(),
  error: z.unknown().nullable().optional(),
}).passthrough();
const CollabToolItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("collab_tool_call"),
  status: z.enum(["in_progress", "completed", "failed", "interrupted"]),
}).passthrough();
const WebSearchItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("web_search"),
}).passthrough();
const TodoListItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.literal("todo_list"),
}).passthrough();
const IgnoredItemSchema = z.object({
  id: CodexItemIdSchema,
  type: z.enum(["reasoning", "error"]),
}).passthrough();

const CodexItemSchema = z.discriminatedUnion("type", [
  AgentMessageItemSchema,
  CommandItemSchema,
  FileChangeItemSchema,
  McpToolItemSchema,
  CollabToolItemSchema,
  WebSearchItemSchema,
  TodoListItemSchema,
  IgnoredItemSchema,
]);

const CodexExecEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thread.started"), thread_id: CodexProviderThreadIdSchema }).passthrough(),
  z.object({ type: z.literal("turn.started") }).passthrough(),
  z.object({ type: z.literal("turn.completed"), usage: z.unknown().optional() }).passthrough(),
  z.object({ type: z.literal("turn.aborted") }).passthrough(),
  z.object({ type: z.literal("turn.failed") }).passthrough(),
  z.object({ type: z.literal("item.started"), item: CodexItemSchema }).passthrough(),
  z.object({ type: z.literal("item.updated"), item: CodexItemSchema }).passthrough(),
  z.object({ type: z.literal("item.completed"), item: CodexItemSchema }).passthrough(),
  z.object({ type: z.literal("error") }).passthrough(),
]);
const MatrixCodexRecordSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("matrix.codex.subagent.activity"), activityId: CodexItemIdSchema, subagent: ChatSubagentSchema.extend({
    name: ChatSubagentSchema.shape.name.catch("Subagent"),
    task: ChatSubagentSchema.shape.task.catch(undefined),
    result: ChatSubagentSchema.shape.result.catch(undefined),
    activity: ChatSubagentSchema.shape.activity.catch(undefined),
    parentName: ChatSubagentSchema.shape.parentName.catch(undefined),
    role: ChatSubagentSchema.shape.role.catch(undefined),
  }) }).strict(),
  z.object({
    type: z.literal("matrix.codex.approval.resolved"),
    approvalId: ApprovalIdSchema,
    decision: z.literal("cancel"),
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.approval.requested"),
    approvalId: ApprovalIdSchema,
    correlationId: CorrelationIdSchema,
    title: SafeDisplayStringSchema,
    safeDescription: SafeDisplayStringSchema,
    actionKind: z.enum(["command", "file_change", "provider"]),
    risk: z.enum(["medium", "high"]),
    allowedDecisions: z.array(z.enum(["approve", "approve_for_session", "decline", "cancel"]))
      .min(1).max(4),
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.user_input.requested"),
    requestId: RequestIdSchema,
    correlationId: CorrelationIdSchema,
    title: SafeDisplayStringSchema,
    safeDescription: SafeDisplayStringSchema,
    questions: z.array(UserInputQuestionSchema).min(1).max(8),
    autoResolutionMs: z.number().int().min(60_000).max(240_000).optional(),
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.assistant.delta"),
    messageId: CodexItemIdSchema.optional(),
    delta: CodexTextSchema,
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.assistant.completed"),
    messageId: CodexItemIdSchema,
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.artifact.available"),
    providerItemId: CodexItemIdSchema,
    outputIndex: z.number().int().min(0).max(7),
    attachmentId: CodexItemIdSchema,
    ownerReference: AgentAttachmentSchema.shape.path.unwrap(),
    label: SafeDisplayStringSchema,
    mimeType: z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9.+/-]+$/),
    sizeBytes: z.number().int().min(0).max(10 * 1024 * 1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.tool.started"),
    toolCallId: CodexItemIdSchema,
    displayName: SafeDisplayStringSchema,
    kind: z.enum(["command", "file_change", "tool", "agent", "search", "plan", "reasoning", "phase", "image_generation"]),
    // Display metadata is optional evidence. A rejected field must not erase
    // the tool identity and leave an orphan completion in Chat.
    preview: AgentToolPreviewSchema.optional().catch(undefined),
    previewKind: z.enum(["command", "path", "text"]).optional().catch(undefined),
    detail: AgentToolDetailSchema.optional().catch(undefined),
    protectedPreview: ProtectedToolOutputSchema.optional().catch(undefined),
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.tool.output"),
    toolCallId: CodexItemIdSchema,
    text: CanonicalChatToolOutputTextSchema,
    protectedOutput: ProtectedToolOutputSchema.optional(),
    truncated: z.boolean(),
  }).strict(),
  z.object({
    type: z.literal("matrix.codex.tool.completed"),
    toolCallId: CodexItemIdSchema,
    outcome: z.enum(["success", "failed", "cancelled"]),
    preview: AgentToolPreviewSchema.optional().catch(undefined),
    previewKind: z.enum(["command", "path", "text"]).optional().catch(undefined),
    detail: AgentToolDetailSchema.optional().catch(undefined),
    protectedPreview: ProtectedToolOutputSchema.optional().catch(undefined),
  }).strict(),
]);

export interface CodexEventContext {
  threadId: string;
  now: () => Date;
  nextEventId: () => string;
}

export interface CodexEventParseResult {
  events: AgentThreadEvent[];
  providerThreadId?: string;
  outcome?: "completed" | "failed" | "aborted";
  failureReason?: CodexFailureReason;
  tokenUsage?: AiTokenUsage;
}

const CodexTokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  output_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  cached_input_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  reasoning_output_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).passthrough();

function codexTokenUsage(value: unknown): AiTokenUsage | undefined {
  const parsed = CodexTokenUsageSchema.safeParse(value);
  if (!parsed.success) return undefined;
  return AiTokenUsageSchema.parse({
    inputTokens: parsed.data.input_tokens,
    outputTokens: parsed.data.output_tokens,
    ...(parsed.data.cached_input_tokens === undefined
      ? {} : { cachedInputTokens: parsed.data.cached_input_tokens }),
    ...(parsed.data.reasoning_output_tokens === undefined
      ? {} : { reasoningOutputTokens: parsed.data.reasoning_output_tokens }),
  });
}

function event(context: CodexEventContext, input: Record<string, unknown>): AgentThreadEvent {
  return AgentThreadEventSchema.parse({
    ...input,
    eventId: context.nextEventId(),
    threadId: context.threadId,
    occurredAt: context.now().toISOString(),
  });
}

function assistantEvents(
  context: CodexEventContext,
  item: z.infer<typeof AgentMessageItemSchema>,
): AgentThreadEvent[] {
  if (item.text.trim().length === 0) return [];
  const codePoints = Array.from(item.text);
  const events: AgentThreadEvent[] = [];
  for (let offset = 0; offset < codePoints.length; offset += MAX_ASSISTANT_DELTA_CHARS) {
    events.push(event(context, {
      type: "assistant.text.delta",
      messageId: item.id,
      delta: codePoints.slice(offset, offset + MAX_ASSISTANT_DELTA_CHARS).join(""),
    }));
  }
  events.push(event(context, { type: "assistant.text.completed", messageId: item.id }));
  return events;
}

function appServerRecordEvents(
  context: CodexEventContext,
  record: z.infer<typeof MatrixCodexRecordSchema>,
): AgentThreadEvent[] {
  if (record.type === "matrix.codex.subagent.activity") {
    return [event(context, { type: "subagent.activity", activityId: record.activityId, subagent: record.subagent })];
  }
  if (record.type === "matrix.codex.approval.resolved") {
    return [event(context, { type: "approval.resolved", approvalId: record.approvalId, decision: record.decision })];
  }
  if (record.type === "matrix.codex.approval.requested") {
    return [event(context, {
      type: "approval.requested",
      approval: {
        approvalId: record.approvalId,
        threadId: context.threadId,
        title: record.title,
        safeDescription: record.safeDescription,
        actionKind: record.actionKind,
        risk: record.risk,
        allowedDecisions: record.allowedDecisions,
        correlationId: record.correlationId,
      },
    })];
  }
  if (record.type === "matrix.codex.user_input.requested") {
    return [event(context, {
      type: "user_input.requested",
      request: {
        requestId: record.requestId,
        threadId: context.threadId,
        title: record.title,
        safeDescription: record.safeDescription,
        required: true,
        questions: record.questions,
        ...(record.autoResolutionMs ? { autoResolutionMs: record.autoResolutionMs } : {}),
        correlationId: record.correlationId,
      },
    })];
  }
  if (record.type === "matrix.codex.assistant.delta") {
    const codePoints = Array.from(record.delta);
    const events: AgentThreadEvent[] = [];
    for (let offset = 0; offset < codePoints.length; offset += MAX_ASSISTANT_DELTA_CHARS) {
      events.push(event(context, {
        type: "assistant.text.delta",
        messageId: record.messageId ?? "codex_app_server",
        delta: codePoints.slice(offset, offset + MAX_ASSISTANT_DELTA_CHARS).join(""),
      }));
    }
    return events;
  }
  if (record.type === "matrix.codex.assistant.completed") {
    return [event(context, {
      type: "assistant.text.completed",
      messageId: record.messageId,
    })];
  }
  if (record.type === "matrix.codex.artifact.available") {
    return [event(context, {
      type: "assistant.attachment",
      attachment: {
        id: record.attachmentId,
        kind: record.mimeType.startsWith("image/") ? "image" : "file",
        label: record.label,
        path: record.ownerReference,
        mimeType: record.mimeType,
        sizeBytes: record.sizeBytes,
      },
    })];
  }
  if (record.type === "matrix.codex.tool.started") {
    return [event(context, {
      type: "tool.started",
      toolCallId: record.toolCallId,
      displayName: record.displayName,
      kind: record.kind,
      ...(record.protectedPreview ? { protectedPreview: record.protectedPreview } : {}),
      ...(record.preview && record.previewKind ? { preview: record.preview, previewKind: record.previewKind } : {}),
      ...(record.detail ? { detail: record.detail } : {}),
    })];
  }
  if (record.type === "matrix.codex.tool.output") {
    return [event(context, {
      type: "tool.output",
      toolCallId: record.toolCallId,
      text: coarseToolOutputText(record.text),
      ...(record.protectedOutput ? { protectedOutput: record.protectedOutput } : {}),
      truncated: record.truncated,
    })];
  }
  return [event(context, {
    type: "tool.completed",
    toolCallId: record.toolCallId,
    outcome: record.outcome,
    ...(record.preview && record.previewKind ? { preview: record.preview, previewKind: record.previewKind } : {}),
    ...(record.detail ? { detail: record.detail } : {}),
    ...(record.protectedPreview ? { protectedPreview: record.protectedPreview } : {}),
  })];
}

function toolStarted(
  context: CodexEventContext,
  itemId: string,
  displayName: string,
  kind: string,
  details: { preview?: string; previewKind?: "command" | "path" | "text"; detail?: string } = {},
): AgentThreadEvent {
  return event(context, {
    type: "tool.started",
    toolCallId: itemId,
    displayName,
    kind,
    ...details,
  });
}

function toolCompleted(
  context: CodexEventContext,
  itemId: string,
  outcome: "success" | "failed" | "cancelled",
): AgentThreadEvent {
  return event(context, {
    type: "tool.completed",
    toolCallId: itemId,
    outcome,
  });
}

function toolOutcome(
  status: z.infer<typeof CodexStatusSchema> | z.infer<typeof CollabToolItemSchema>["status"],
): "success" | "failed" | "cancelled" {
  if (status === "completed") return "success";
  if (status === "declined" || status === "interrupted") return "cancelled";
  return "failed";
}

function safeFileChangeEvent(
  context: CodexEventContext,
  change: z.infer<typeof FileChangeItemSchema>["changes"][number],
): AgentThreadEvent | null {
  const parsed = AgentThreadEventSchema.safeParse({
    type: "file.changed",
    eventId: context.nextEventId(),
    threadId: context.threadId,
    occurredAt: context.now().toISOString(),
    path: change.path,
    changeKind: change.kind === "add" ? "created" : change.kind === "delete" ? "deleted" : "updated",
  });
  return parsed.success ? parsed.data : null;
}

function startedItemEvents(
  context: CodexEventContext,
  item: z.infer<typeof CodexItemSchema>,
): AgentThreadEvent[] {
  if (item.type === "command_execution") {
    const preview = safePublishedText(item.command, { homePath: "/home/matrix/home", maxChars: 1_000 });
    return [toolStarted(context, item.id, "Run command", "command", preview
      ? { preview, previewKind: "command" }
      : {})];
  }
  if (item.type === "mcp_tool_call") {
    return [toolStarted(context, item.id, `Use ${item.server}.${item.tool}`, "tool")];
  }
  if (item.type === "collab_tool_call") return [toolStarted(context, item.id, "Coordinate agents", "agent")];
  if (item.type === "web_search") return [toolStarted(context, item.id, "Search web", "search")];
  if (item.type === "todo_list") return [toolStarted(context, item.id, "Update plan", "plan")];
  if (item.type === "reasoning") return [toolStarted(context, item.id, "Thinking", "reasoning")];
  return [];
}

function completedItemEvents(
  context: CodexEventContext,
  item: z.infer<typeof CodexItemSchema>,
): AgentThreadEvent[] {
  if (item.type === "agent_message") return assistantEvents(context, item);
  if (item.type === "command_execution") {
    return [
      ...(item.aggregated_output.length > 0
        ? [event(context, {
            type: "tool.output",
            toolCallId: item.id,
            ...(codexToolOutput(item) ?? { text: "Command produced output.", truncated: true }),
          })]
        : []),
      toolCompleted(context, item.id, toolOutcome(item.status)),
    ];
  }
  if (item.type === "file_change") {
    const changes = item.changes
      .map((change) => safeFileChangeEvent(context, change))
      .filter((change): change is AgentThreadEvent => change !== null);
    return [
      toolStarted(context, item.id, "Update files", "file_change", changes[0]?.type === "file.changed"
        ? { preview: changes[0].path, previewKind: "path" }
        : {}),
      ...changes,
      toolCompleted(context, item.id, item.status === "completed" ? "success" : "failed"),
    ];
  }
  if (item.type === "mcp_tool_call") {
    return [
      ...((item.result !== null && item.result !== undefined) || (item.error !== null && item.error !== undefined)
        ? [event(context, {
            type: "tool.output",
            toolCallId: item.id,
            ...(codexToolOutput(item) ?? { text: "Tool returned a result.", truncated: true }),
          })]
        : []),
      toolCompleted(context, item.id, item.status === "completed" ? "success" : "failed"),
    ];
  }
  if (item.type === "collab_tool_call") {
    return [toolCompleted(context, item.id, toolOutcome(item.status))];
  }
  if (item.type === "web_search" || item.type === "todo_list") {
    return [toolCompleted(context, item.id, "success")];
  }
  if (item.type === "reasoning") return [toolCompleted(context, item.id, "success")];
  return [];
}

export function parseCodexExecJsonLine(
  line: string,
  context: CodexEventContext,
): CodexEventParseResult {
  if (Buffer.byteLength(line, "utf-8") > MAX_CODEX_JSON_LINE_BYTES) return { events: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      console.warn("[coding-agents] Codex event JSON parsing failed");
    }
    return { events: [] };
  }
  const appServerRecord = MatrixCodexRecordSchema.safeParse(raw);
  if (appServerRecord.success) {
    return { events: appServerRecordEvents(context, appServerRecord.data) };
  }
  const parsed = CodexExecEventSchema.safeParse(raw);
  if (!parsed.success) return { events: [] };

  const codexEvent = parsed.data;
  if (codexEvent.type === "thread.started") {
    return { events: [], providerThreadId: codexEvent.thread_id };
  }
  if (codexEvent.type === "turn.started") {
    return { events: [event(context, { type: "thread.status", status: "running" })] };
  }
  if (codexEvent.type === "turn.completed") {
    const tokenUsage = codexTokenUsage(codexEvent.usage);
    return { events: [], outcome: "completed", ...(tokenUsage ? { tokenUsage } : {}) };
  }
  if (codexEvent.type === "turn.aborted") return { events: [], outcome: "aborted" };
  if (codexEvent.type === "turn.failed") {
    const parsedReason = z.enum(CODEX_FAILURE_REASONS).safeParse(codexEvent.failureReason);
    const failureReason = parsedReason.success ? parsedReason.data : codexTerminalFailureReason(codexEvent.error);
    return { events: [], outcome: "failed", ...(failureReason ? { failureReason } : {}) };
  }
  if (codexEvent.type === "item.started") {
    return { events: startedItemEvents(context, codexEvent.item) };
  }
  if (codexEvent.type === "item.completed") {
    return { events: completedItemEvents(context, codexEvent.item) };
  }
  return { events: [] };
}
