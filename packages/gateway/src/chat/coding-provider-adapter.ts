import { codexChatRunnerModelOptions } from "./codex-chat-speed.js";
import { createCodexRoutineSources } from "./codex-routine-source.js";
import { createPiRoutineSources } from "./pi-routine-source.js";
import { createOpenCodeRoutineSources } from "./opencode-routine-source.js";
import type { NativeRoutineCliPort } from "./claude-routine-execution.js";
import { createCodexBrowserRunScope } from "./codex-browser-run-scope.js";
import type { SharedBrowserBroker } from "../shared-browser/broker.js";
import { sealToolOutput } from "../coding-agents/protected-tool-output.mjs";
import { coarseToolOutputText } from "../coding-agents/codex-tool-output.mjs";
import { ChatInputNotDeliveredError } from "./input-delivery-error.js";
import { ChatSteerNotDeliveredError } from "./steer-delivery-error.js";
import { BackgroundProjectionDetached } from "./background-run-control.js";
import { createHash } from "node:crypto";
import { boundedOperation } from "../bounded-operation.js";
import type { CodingAbortScope } from "../coding-agents/thread-abort.js";
import type { CodingAgentProviderAdapter } from "../coding-agents/provider-adapter.js";
import {
  AgentModeSchema,
  CanonicalChatSafeErrorSchema,
  canonicalAgentFailure,
  CanonicalChatToolOutputTextSchema,
  type CanonicalChatAgentActivityKind,
  type AgentThreadEvent,
  type AgentThreadSnapshot,
  type CreateAgentThreadRequest,
} from "@matrix-os/contracts";
import {
  CodingAgentTurnError,
  type CodingAgentThreadStore,
  type CodingAgentTurnStore,
} from "../coding-agents/thread-store.js";
import type { AiTokenUsage } from "../ai-analytics.js";
import { projectCodingActivity } from "./coding-activity-projection.js";
import { createAssistantTextStreamProjector, sanitizeAssistantText } from "./safe-activity-projection.js";
import { createAssistantCredentialEmitter } from "./assistant-credential-emitter.js";
import { CodingChatStateSchema, recoveryState, recoverCodingRun, type CodingChatState } from "./coding-run-recovery.js";
import { recordCodexRunnerLink } from "./send-timing.js";
import { withMatrixMcpChatRun } from "./matrix-mcp-launch.js";
import {
  CanonicalProviderRunEventSchema,
  parseCanonicalProviderRunInput,
  type CanonicalChatProviderAdapter,
  type CanonicalProviderRunEvent,
  type CanonicalProviderRunInput,
} from "./provider-adapter.js";

import { MAX_BUFFERED_EVENTS, MAX_BUFFERED_EVENT_BYTES, ThreadEventInbox } from "./thread-event-inbox.js";
const MAX_RECENT_EVENT_IDS = MAX_BUFFERED_EVENTS * 2;
const MAX_ACTIVE_TOOL_ACTIVITIES = 128;
const MAX_ACTIVE_STEER_RUNS = 64;

type CodingThreads = Pick<
  CodingAgentThreadStore & CodingAgentTurnStore,
  "createThread" | "acceptTurn" | "steerTurn" | "getThread" | "latestTurnRequestId" | "abortThread" | "submitApproval" | "submitInput" | "registerEventSink"
>;

type CodingState = CodingChatState;

function driverKind(providerId: string): "codex" | "claude_code" | "opencode" | "pi" {
  if (providerId === "codex") return "codex";
  if (providerId === "claude") return "claude_code";
  if (providerId === "opencode") return "opencode";
  if (providerId === "pi") return "pi";
  throw new Error("Unsupported canonical coding Provider");
}

function chatModelOptions(input: CanonicalProviderRunInput, providerId: string) {
  const options = input.selection.options ?? [];
  return providerId === "codex" ? codexChatRunnerModelOptions(options) : options;
}

function legacyRequestId(runId: string): string {
  return `req_${runId.slice("run_".length)}`;
}

function principal(ownerId: string) {
  return { userId: ownerId, source: "configured-container" as const };
}

function permissions(
  permissionMode: string,
  providerId: "codex" | "claude" | "opencode" | "pi",
  setupDraft = false,
  mode?: string,
): Pick<CreateAgentThreadRequest, "approvalPolicy" | "sandboxMode"> {
  if (setupDraft) return { approvalPolicy: "never", sandboxMode: "read_only" };
  if (providerId === "pi" || providerId === "opencode") {
    if (permissionMode !== "supervised") {
      throw new Error(`Unsupported ${providerId === "pi" ? "Pi" : "OpenCode"} permission mode`);
    }
    // Supervised OpenCode and Pi ask the owner before shell and file changes
    // (opencode-permissions.ts, pi-permissions.ts); Plan mode still changes nothing.
    if (mode === "review") return { approvalPolicy: "on_request", sandboxMode: "read_only" };
    return { approvalPolicy: "on_request", sandboxMode: "workspace_write" };
  }
  if (!["full_access", "auto", "auto_accept_edits", "supervised"].includes(permissionMode)) {
    throw new Error("Unsupported canonical coding Provider permission mode");
  }
  // Plan mode plans first and asks before changing anything: read-only whatever access the chat has saved.
  if (mode === "review") return { approvalPolicy: "on_request", sandboxMode: "read_only" };
  if (permissionMode === "full_access") return { approvalPolicy: "never", sandboxMode: "full_access" };
  if (permissionMode === "auto" || permissionMode === "auto_accept_edits") {
    return { approvalPolicy: "on_failure", sandboxMode: "workspace_write" };
  }
  if (permissionMode === "supervised") return { approvalPolicy: "on_request", sandboxMode: "workspace_write" };
  throw new Error("Unsupported canonical coding Provider permission mode");
}

function safeResourceId(path: string): string {
  return `file_${createHash("sha256").update(path).digest("hex").slice(0, 32)}`;
}

interface ToolActivity {
  label: string;
  kind?: CanonicalChatAgentActivityKind;
  preview?: string;
  previewKind?: "command" | "path" | "text";
  detail?: string;
  protectedPreview?: Extract<AgentThreadEvent, { type: "tool.started" }>["protectedPreview"];
}

function activityKind(kind: string): CanonicalChatAgentActivityKind | undefined {
  if (kind === "command") return "command";
  if (kind === "file_change") return "file_change";
  if (kind === "mcp_tool") return "mcp_tool";
  if (kind === "dynamic_tool") return "dynamic_tool";
  if (kind === "agent" || kind === "delegation") return "delegation";
  if (kind === "search" || kind === "web_search") return "web_search";
  if (kind === "plan") return "plan";
  if (kind === "phase") return "phase";
  if (kind === "reasoning") return "reasoning";
  if (kind === "image" || kind === "image_inspection") return "image_inspection";
  if (kind === "image_generation") return "image_generation";
  return undefined;
}

function failedActivitySummary(kind: CanonicalChatAgentActivityKind): string {
  if (kind === "command") return "Command failed.";
  if (kind === "delegation") return "Delegated work failed.";
  if (kind === "web_search") return "Web search failed.";
  return "Activity failed.";
}

function normalizeEvent(
  event: AgentThreadEvent,
  toolActivities: Map<string, ToolActivity>,
  providerId: "codex" | "claude" | "opencode" | "pi",
  toolOutputKey?: Buffer,
): CanonicalProviderRunEvent[] {
  // External supervision can terminate a run after its runner died before publishing tool completion.
  // Settle every observed activity before the terminal event reaches any renderer.
  const settled = event.type === "thread.error" || event.type === "thread.completed"
    ? [...toolActivities.keys()].flatMap((toolCallId) => normalizeEvent({
      type: "tool.completed", eventId: event.eventId, threadId: event.threadId, occurredAt: event.occurredAt,
      toolCallId, outcome: event.type === "thread.error" || event.outcome === "failed" ? "failed" : "cancelled",
    }, toolActivities, providerId, toolOutputKey)) : [];
  if (event.type === "assistant.text.delta") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "assistant.delta",
      messageId: event.messageId,
      delta: event.delta,
    })];
  }
  if (event.type === "assistant.attachment") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "assistant.attachment",
      attachment: event.attachment,
    })];
  }
  if (event.type === "subagent.activity") {
    const status = event.subagent.status;
    return [CanonicalProviderRunEventSchema.parse({
      type: "agent.activity", activityId: event.activityId, kind: "delegation",
      label: event.subagent.name, subagent: event.subagent,
      status: status === "waiting" ? "running" : status === "unknown" ? "partial" : status,
    })];
  }
  // OpenCode reports finished tools, start and end together: its own times date the steps (bounded to the run
  // by the orchestrator). Live-streaming providers keep receipt time.
  const observed = providerId === "opencode" ? { observedAt: event.occurredAt } : {};
  if (event.type === "tool.started") {
    const toolActivity = {
      ...projectCodingActivity(event),
      kind: activityKind(event.kind),
    };
    if (!toolActivities.has(event.toolCallId) && toolActivities.size >= MAX_ACTIVE_TOOL_ACTIVITIES) {
      const oldest = toolActivities.keys().next().value;
      if (oldest !== undefined) toolActivities.delete(oldest);
    }
    toolActivities.set(event.toolCallId, toolActivity);
    return [CanonicalProviderRunEventSchema.parse(toolActivity.kind ? {
      type: "agent.activity",
      activityId: event.toolCallId,
      kind: toolActivity.kind,
      label: toolActivity.label,
      status: "running",
      ...(toolActivity.preview ? { preview: toolActivity.preview, previewKind: toolActivity.previewKind } : {}),
      ...(toolActivity.detail ? { detail: toolActivity.detail } : {}),
      ...(toolActivity.protectedPreview ? { protectedPreview: toolActivity.protectedPreview } : {}),
      ...observed,
    } : {
      type: "tool.progress",
      toolCallId: event.toolCallId,
      label: toolActivity.label,
      status: "running",
      ...observed,
    })];
  }
  if (event.type === "tool.output") {
    const text = CanonicalChatToolOutputTextSchema.safeParse(event.text);
    if (!text.success) return [];
    // Codex must seal before journaling; never recover unsealed legacy Codex text.
    // Other coding harnesses retain their existing thread contract, but seal at
    // this boundary before canonical activities/outbox persistence.
    const protectedOutput = event.protectedOutput ?? (providerId !== "codex" && toolOutputKey
      ? sealToolOutput(toolOutputKey, event.toolCallId, text.data) : undefined);
    return [{ type: "tool.output", toolCallId: event.toolCallId,
      text: coarseToolOutputText(text.data), truncated: event.truncated ?? false,
      ...(protectedOutput ? { protectedOutput } : {}) }];
  }
  if (event.type === "tool.completed") {
    const initial = toolActivities.get(event.toolCallId);
    const { label: _label, ...completedDetails } = projectCodingActivity(event);
    const toolActivity = initial ? { ...initial, ...completedDetails } : undefined;
    toolActivities.delete(event.toolCallId);
    return [CanonicalProviderRunEventSchema.parse(toolActivity?.kind ? {
      type: "agent.activity",
      activityId: event.toolCallId,
      kind: toolActivity.kind,
      label: toolActivity.label,
      status: event.outcome === "success" ? "completed" : event.outcome,
      ...(event.outcome === "failed" ? { summary: failedActivitySummary(toolActivity.kind) } : {}),
      ...(toolActivity.preview ? { preview: toolActivity.preview, previewKind: toolActivity.previewKind } : {}),
      ...(toolActivity.detail ? { detail: toolActivity.detail } : {}),
      ...(toolActivity.protectedPreview ? { protectedPreview: toolActivity.protectedPreview } : {}),
      ...observed,
    } : {
      type: "tool.progress",
      toolCallId: event.toolCallId,
      label: toolActivity?.label ?? "Tool",
      status: event.outcome === "success" ? "completed" : event.outcome,
      ...observed,
    })];
  }
  if (event.type === "terminal.bound") {
    const terminalSessionId = event.terminalRef
      ? `${event.terminalRef.workspaceId}:${event.terminalRef.tabId}`
      : event.terminalSessionId;
    if (!terminalSessionId) return [];
    return [CanonicalProviderRunEventSchema.parse({
      type: "terminal.bound",
      terminalSessionId,
      terminalSessionCreatedAt: event.terminalSessionCreatedAt ?? event.occurredAt,
    })];
  }
  if (event.type === "review.ready") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "review.ready", reviewId: event.reviewId, summary: event.summary,
    })];
  }
  if (event.type === "file.changed") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "resource.changed",
      resourceId: safeResourceId(event.path),
      resourceKind: "file",
      changeKind: event.changeKind,
    })];
  }
  if (event.type === "approval.requested") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "approval.requested",
      approvalId: event.approval.approvalId,
      title: event.approval.title,
      risk: event.approval.risk,
      allowedDecisions: event.approval.allowedDecisions,
    })];
  }
  if (event.type === "approval.resolved") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "approval.resolved",
      approvalId: event.approvalId,
      decision: event.decision,
    })];
  }
  if (event.type === "user_input.requested") {
    return [CanonicalProviderRunEventSchema.parse({
      type: "input.requested", requestId: event.request.requestId, title: event.request.title,
      questions: event.request.questions, safeDescription: event.request.safeDescription, expiresAt: event.request.expiresAt,
    })];
  }
  if (event.type === "user_input.answered") {
    return [CanonicalProviderRunEventSchema.parse({ type: "input.resolved", requestId: event.requestId, reason: event.reason ?? "answered" })];
  }
  if (event.type === "thread.error") {
    return [...settled, CanonicalProviderRunEventSchema.parse({
      type: "run.completed",
      outcome: "failed",
      error: CanonicalChatSafeErrorSchema.parse(
        canonicalAgentFailure(event.error.code.startsWith("agent_") ? event.error.code.slice(6) : undefined) ?? {
        code: "run_failed",
        safeMessage: "The coding Provider Run failed.",
        retryable: true,
        recoveryActions: ["retry"],
        },
      ),
      // Codex's typed `usageLimitExceeded` is the only verified account limit here; it names no window or reset.
      // OpenCode and Pi runners report every failure as `provider_run_failed`: they attest no account limit.
      ...(providerId === "codex" && event.error.code === "agent_usage_limit"
        ? { accountLimit: { window: "unknown", resetsAt: null } } : {}),
    })];
  }
  if (event.type === "thread.completed") {
    return [...settled, CanonicalProviderRunEventSchema.parse({ type: "run.completed", outcome: event.outcome })];
  }
  return [];
}

function attachments(input: CanonicalProviderRunInput) {
  return input.parts.flatMap((part) => {
    if (part.type === "attachment_reference") {
      return [{
        id: part.attachmentId,
        kind: part.kind,
        label: part.label,
        ...(part.mimeType ? { mimeType: part.mimeType } : {}),
        ...(part.sizeBytes === undefined ? {} : { sizeBytes: part.sizeBytes }),
        ...(part.ownerReference ? { path: part.ownerReference } : {}),
      }];
    }
    if (part.type === "resource_reference") {
      return [{
        id: part.resource.id,
        kind: "structured_ref" as const,
        label: part.resource.label,
        ...(part.resource.path ? { path: part.resource.path } : {}),
      }];
    }
    return [];
  });
}

async function* normalizedEvents(
  initial: AgentThreadEvent[],
  inbox: ThreadEventInbox,
  providerId: "codex" | "claude" | "opencode" | "pi",
  toolOutputKey?: Buffer,
): AsyncGenerator<CanonicalProviderRunEvent> {
  const recentEventIds = new Set<string>();
  const toolActivities = new Map<string, ToolActivity>();
  let batch: AgentThreadEvent[] | null = initial;
  while (batch !== null) {
    for (const event of inbox.takeCanonical()) yield event;
    for (let index = 0; index < batch.length; index += 1) {
      const event = batch[index]!;
      if (recentEventIds.has(event.eventId)) continue;
      if (recentEventIds.size >= MAX_RECENT_EVENT_IDS) {
        const oldest = recentEventIds.values().next().value;
        if (oldest !== undefined) recentEventIds.delete(oldest);
      }
      recentEventIds.add(event.eventId);
      inbox.lastEventId = event.eventId;
      if (event.type === "assistant.text.delta") {
        let delta = event.delta;
        while (index + 1 < batch.length) {
          const next = batch[index + 1]!;
          if (next.type !== "assistant.text.delta" || next.messageId !== event.messageId
            || delta.length + next.delta.length > 4_000) break;
          index += 1;
          if (recentEventIds.has(next.eventId)) continue;
          if (recentEventIds.size >= MAX_RECENT_EVENT_IDS) {
            const oldest = recentEventIds.values().next().value;
            if (oldest !== undefined) recentEventIds.delete(oldest);
          }
          recentEventIds.add(next.eventId);
          inbox.lastEventId = next.eventId;
          delta += next.delta;
        }
        yield CanonicalProviderRunEventSchema.parse({
          type: "assistant.delta",
          messageId: event.messageId,
          delta,
        });
        continue;
      }
      for (const normalized of normalizeEvent(event, toolActivities, providerId, toolOutputKey)) {
        if (normalized.type === "run.completed") {
          const tokenUsage = inbox.takeTokenUsage();
          yield CanonicalProviderRunEventSchema.parse({
            ...normalized,
            ...(tokenUsage ? {
              tokenUsage,
              ...(providerId === "codex" ? { provider: "openai" } : {}),
            } : {}),
          });
        } else {
          yield normalized;
        }
        if (normalized.type === "run.completed") return;
      }
    }
    batch = await inbox.next();
  }
}

async function* projectAssistantText(
  events: AsyncIterable<CanonicalProviderRunEvent>,
  inbox: ThreadEventInbox,
  endRoutineSource: () => void,
  options: { homePath: string; executionRoot?: string; showPrivatePaths: boolean },
  context: { ownerType: "personal" | "organization"; ownerId: string; chatId: string; runId: string; key?: Buffer; sharedScopeId?: string },
): AsyncGenerator<CanonicalProviderRunEvent> {
  let messageId: string | undefined;
  let projector = createAssistantTextStreamProjector(options);
  const emitter = createAssistantCredentialEmitter(context);
  const flush = () => {
    const projected = projector.flushCaptured();
    return projected.text && messageId ? emitter.emit(projected, messageId) : [];
  };
  for await (const event of events) {
    if (event.type === "assistant.delta") {
      if (messageId && messageId !== event.messageId) {
        for (const tail of flush()) yield tail;
        projector = createAssistantTextStreamProjector(options);
      }
      messageId = event.messageId;
      const projected = projector.pushCaptured(event.delta);
      if (projected.text) for (const delta of emitter.emit(projected, messageId)) yield delta;
      continue;
    }
    if (event.type === "run.completed") {
      for (const tail of flush()) yield tail;
      projector = createAssistantTextStreamProjector(options);
      messageId = undefined;
      // The native journal and private source end travel independently. Fence
      // new decisions before draining queued decisions and source cancellations.
      endRoutineSource();
      for (let pending = inbox.takeCanonical(); pending.length > 0; pending = inbox.takeCanonical()) {
        yield* pending;
      }
    } else if (messageId) {
      // Preserve the native activity order when an ordinary word is complete.
      // Path and credential candidates remain buffered across activity events.
      const delta = projector.flushBoundary(" ");
      if (delta) for (const projected of emitter.emit({ text: delta, captures: [] }, messageId)) yield projected;
    }
    yield event;
  }
}

function eventsForAcceptedRun(snapshot: AgentThreadSnapshot, requestId: string): AgentThreadEvent[] {
  const index = snapshot.events.items.findIndex((event) =>
    event.type === "turn.accepted" && event.clientRequestId === requestId
  );
  // The live sink is registered before admission and remains authoritative when
  // the bounded snapshot has already evicted this Turn's accepted marker.
  if (index < 0) return [];
  return snapshot.events.items.slice(index);
}

export function createCanonicalCodingChatProviderAdapter(options: {
  providerId: "codex" | "claude" | "opencode" | "pi";
  threads: CodingThreads;
  homePath?: string;
  toolOutputKey?: Buffer;
  nativeInputProvider?: Pick<CodingAgentProviderAdapter, "deferInput">;
  sharedBrowser?: SharedBrowserBroker;
  gatewayPort?: number;
  routineCli?: NativeRoutineCliPort;
}): CanonicalChatProviderAdapter<CodingState> {
  const kind = driverKind(options.providerId);
  const routineSources = options.providerId === "opencode"
    ? createOpenCodeRoutineSources(options.routineCli, options.homePath ?? "/home/matrix/home")
    : options.providerId === "pi" ? createPiRoutineSources(options.routineCli, options.homePath ?? "/home/matrix/home")
    : createCodexRoutineSources(options.providerId === "codex" ? options.routineCli : undefined, options.homePath ?? "/home/matrix/home");
  const browsers = createCodexBrowserRunScope(options.providerId === "codex" && options.sharedBrowser ? { broker: options.sharedBrowser, gatewayPort: options.gatewayPort ?? 4000 } : undefined);
  const activeSteerRuns = new Map<string, {
    ownerId: string;
    chatId: string;
    threadId: string;
    legacyTurnId?: string;
  }>();

  function openRoutineSource(input: CanonicalProviderRunInput, inbox: ThreadEventInbox) {
    const lifetime = new AbortController();
    const routine = routineSources.open(
      { ...input, signal: AbortSignal.any([input.signal, lifetime.signal]) },
      event => inbox.pushCanonical(event),
    );
    return { routine, endRoutineSource: () => lifetime.abort() };
  }

  function registerSteerRun(
    runId: string,
    value: { ownerId: string; chatId: string; threadId: string; legacyTurnId?: string },
  ): () => void {
    if (!activeSteerRuns.has(runId) && activeSteerRuns.size >= MAX_ACTIVE_STEER_RUNS) {
      throw new Error("Canonical coding steering registry exceeded");
    }
    activeSteerRuns.set(runId, value);
    return () => {
      if (activeSteerRuns.get(runId) === value) activeSteerRuns.delete(runId);
    };
  }

  function validate(inputValue: CanonicalProviderRunInput<CodingState>) {
    const input = parseCanonicalProviderRunInput(inputValue);
    const mode = AgentModeSchema.safeParse(input.interactionMode);
    if (!mode.success) throw new Error("Unsupported canonical coding Provider mode");
    return { input, mode: mode.data };
  }

  async function stopUnprojectedRun(input: CanonicalProviderRunInput<CodingState>, threadId: string, scope: CodingAbortScope) {
    try {
      await boundedOperation(() => options.threads.abortThread(
        principal(input.owner.ownerId), threadId, legacyRequestId(input.runId), scope,
      ), 10_000);
    } catch (error) {
      input.onCleanupUnconfirmed?.();
      throw error;
    }
  }

  const adapter: CanonicalChatProviderAdapter<CodingState> = {
    driverKind: kind,
    stateSchemaVersion: 1,
    parseState: (value) => CodingChatStateSchema.parse(value),
    serializeState: (value) => CodingChatStateSchema.parse(value),
    ...(options.providerId === "codex" ? {
      async isBackingRunActive(input: { owner: CanonicalProviderRunInput["owner"]; state: CodingState; signal: AbortSignal }) {
        input.signal.throwIfAborted();
        const state = CodingChatStateSchema.parse(input.state);
        const snapshot = await options.threads.getThread(principal(input.owner.ownerId), state.conversationId);
        input.signal.throwIfAborted();
        return ["queued", "starting", "running", "waiting_for_approval", "waiting_for_input"].includes(snapshot.thread.status);
      },
    } : {}),
    detachOnShutdown: options.providerId === "codex",
    async recover(input) {
      const state = CodingChatStateSchema.parse(input.state);
      const recovered = await recoverCodingRun({ ...input, state, includePending: options.providerId === "codex",
        read: (cursor) => options.threads.getThread(principal(input.owner.ownerId), state.conversationId, cursor),
        ...(typeof options.threads.latestTurnRequestId === "function" ? {
          latestRequestId: () => options.threads.latestTurnRequestId(principal(input.owner.ownerId), state.conversationId),
        } : {}),
      });
      if (!recovered) return null;
      // Recovery reads a complete native transcript. The Chat repository's
      // shared-read projection handles path visibility if this Chat is shared.
      return { ...recovered, messages: recovered.messages.map((message) => ({
        ...message, text: sanitizeAssistantText(message.text, {
          homePath: options.homePath ?? "/home/matrix/home", showPrivatePaths: true,
        }),
      })) };
    },
    async *start(inputValue) {
      const { input, mode } = validate(inputValue);
      const inbox = new ThreadEventInbox(input.signal);
      const buffered: Array<{ threadId: string; events: AgentThreadEvent[]; tokenUsage?: AiTokenUsage }> = [];
      let bufferedEventCount = 0;
      let bufferedEventBytes = 0;
      let targetThreadId: string | undefined;
      let terminalObserved = false;
      let releaseSteerRun: (() => void) | undefined;
      const browserAttempt = browsers.open(input);
      const { routine, endRoutineSource } = openRoutineSource(input, inbox);
      // A Core MCP grant issued while this run launches is bound to this chat (memory switch, sharing).
      const withSource = <T>(work: () => T) => withMatrixMcpChatRun({ ownerId: input.owner.ownerId, chatId: input.chatId },
        () => routine ? routine.withContext(() => browserAttempt.withContext(work)) : browserAttempt.withContext(work));
      let sink: { dispose(): void } | undefined;
      try {
        sink = options.threads.registerEventSink((published) => {
          if (published.ownerId !== input.owner.ownerId) return;
          if (targetThreadId === undefined) {
            const incomingBytes = Buffer.byteLength(JSON.stringify(published.events), "utf8");
            if (bufferedEventCount + published.events.length > MAX_BUFFERED_EVENTS
              || bufferedEventBytes + incomingBytes > MAX_BUFFERED_EVENT_BYTES) {
              inbox.fail(new Error("Canonical coding Provider event buffer exceeded"));
              return;
            }
            bufferedEventCount += published.events.length;
            bufferedEventBytes += incomingBytes;
            buffered.push({
              threadId: published.threadId,
              events: published.events,
              ...(published.tokenUsage ? { tokenUsage: published.tokenUsage } : {}),
            });
          } else if (published.threadId === targetThreadId) {
            inbox.push(published.events, published.tokenUsage);
          }
        });
        const requestId = legacyRequestId(input.continuationId ?? input.runId);
        const created = await withSource(() => options.threads.createThread(principal(input.owner.ownerId), {
          providerId: options.providerId,
          prompt: input.prompt,
          ...(input.projectSlug ? { projectId: input.projectSlug } : {}),
          ...(input.worktreeId ? { worktreeId: input.worktreeId } : {}),
          mode,
          model: input.selection.model,
          modelOptions: chatModelOptions(input, options.providerId),
          ...permissions(input.permissionMode, options.providerId, Boolean(input.context?.projectSetupDraft), mode),
          attachments: attachments(input),
          clientRequestId: requestId,
        }));
        targetThreadId = created.snapshot.thread.id;
        if (options.providerId === "codex") recordCodexRunnerLink(input.runId, targetThreadId);
        releaseSteerRun = registerSteerRun(input.runId, {
          ownerId: input.owner.ownerId,
          chatId: input.chatId,
          threadId: targetThreadId,
        });
        for (const published of buffered) {
          if (published.threadId === targetThreadId) inbox.push(published.events, published.tokenUsage);
        }
        yield { type: "state.updated", state: recoveryState(targetThreadId, input.runId, created.snapshot.events.items) };
        inbox.reconcileWith(async () => {
          const recovered = await options.threads.getThread(principal(input.owner.ownerId), targetThreadId!, inbox.lastEventId);
          return recovered.events.items;
        });
        for await (const event of projectAssistantText(
          normalizedEvents(created.snapshot.events.items, inbox, options.providerId, options.toolOutputKey),
          inbox,
          endRoutineSource,
          { homePath: options.homePath ?? "/home/matrix/home", executionRoot: input.executionRoot, showPrivatePaths: !input.sharedScopeId },
          { ownerType: input.owner.type, ownerId: input.owner.ownerId, chatId: input.chatId, runId: input.runId, key: options.toolOutputKey, sharedScopeId: input.sharedScopeId },
        )) {
          if (event.type === "run.completed") terminalObserved = true;
          yield event;
        }
      } finally {
        releaseSteerRun?.();
        sink?.dispose();
        // for-await consumer failures call return(), not throw(). Settle the
        // accepted native run before returning control to Chat's failure path.
        try {
          if (options.providerId === "codex" && targetThreadId && !terminalObserved && !(input.signal.reason instanceof BackgroundProjectionDetached)) {
            await stopUnprojectedRun(input, targetThreadId, { initialRequestId: legacyRequestId(input.runId) });
          }
        } finally { await routine?.close(); await browserAttempt.close(); }
      }
    },
    async *resume(inputValue) {
      const { input, mode } = validate(inputValue);
      const state = CodingChatStateSchema.parse(input.resumeState);
      const targetThreadId = state.conversationId;
      const inbox = new ThreadEventInbox(input.signal);
      let releaseSteerRun: (() => void) | undefined;
      let admittedTurnId: string | undefined;
      let terminalObserved = false;
      let restartFresh = false;
      const browserAttempt = browsers.open(input);
      const { routine, endRoutineSource } = openRoutineSource(input, inbox);
      // A Core MCP grant issued while this run launches is bound to this chat (memory switch, sharing).
      const withSource = <T>(work: () => T) => withMatrixMcpChatRun({ ownerId: input.owner.ownerId, chatId: input.chatId },
        () => routine ? routine.withContext(() => browserAttempt.withContext(work)) : browserAttempt.withContext(work));
      let sink: { dispose(): void } | undefined;
      try {
        sink = options.threads.registerEventSink((published) => {
          if (published.ownerId === input.owner.ownerId && published.threadId === targetThreadId) {
            inbox.push(published.events, published.tokenUsage);
          }
        });
        const requestId = legacyRequestId(input.continuationId ?? input.runId);
        const accepted = await withSource(() => options.threads.acceptTurn(principal(input.owner.ownerId), targetThreadId, {
          message: input.prompt,
          attachments: attachments(input),
          model: input.selection.model,
          modelOptions: chatModelOptions(input, options.providerId),
          ...permissions(input.permissionMode, options.providerId, Boolean(input.context?.projectSetupDraft), mode),
          clientRequestId: requestId,
        }));
        admittedTurnId = accepted.turnId;
        if (options.providerId === "codex") recordCodexRunnerLink(input.runId, targetThreadId, accepted.turnId);
        releaseSteerRun = registerSteerRun(input.runId, {
          ownerId: input.owner.ownerId,
          chatId: input.chatId,
          threadId: targetThreadId,
          legacyTurnId: accepted.turnId,
        });
        const current = await options.threads.getThread(principal(input.owner.ownerId), targetThreadId);
        yield { type: "state.updated", state: recoveryState(targetThreadId, input.continuationId ?? input.runId, current.events.items) };
        inbox.lastEventId = current.events.items.at(-1)?.eventId;
        inbox.reconcileWith(async () => {
          const recovered = await options.threads.getThread(principal(input.owner.ownerId), targetThreadId, inbox.lastEventId);
          return recovered.events.items;
        });
        for await (const event of projectAssistantText(
          normalizedEvents(eventsForAcceptedRun(current, requestId), inbox, options.providerId, options.toolOutputKey),
          inbox,
          endRoutineSource,
          { homePath: options.homePath ?? "/home/matrix/home", executionRoot: input.executionRoot, showPrivatePaths: !input.sharedScopeId },
          { ownerType: input.owner.type, ownerId: input.owner.ownerId, chatId: input.chatId, runId: input.runId, key: options.toolOutputKey, sharedScopeId: input.sharedScopeId },
        )) {
          if (event.type === "run.completed") terminalObserved = true;
          yield event;
        }
      } catch (error) {
        // A failed initial launch can persist a Chat reference before the
        // provider establishes resumable state. Replace only that stale seam;
        // ordinary admission and capacity failures must continue to fail closed.
        if (error instanceof CodingAgentTurnError && error.code === "thread_not_resumable") {
          // Lost native history requires an explicit new chat, not a silent fork.
          if (error.reason === "history_unavailable") {
            yield { type: "run.completed", outcome: "failed", error: canonicalAgentFailure("history_unavailable")! };
          } else {
            restartFresh = true;
          }
        } else {
          throw error;
        }
      } finally {
        releaseSteerRun?.();
        sink?.dispose();
        try {
          if (options.providerId === "codex" && admittedTurnId && !terminalObserved && !(input.signal.reason instanceof BackgroundProjectionDetached)) {
            await stopUnprojectedRun(input, targetThreadId, { turnId: admittedTurnId });
          }
        } finally { await routine?.close(); await browserAttempt.close(); }
      }
      if (restartFresh) yield* adapter.start(inputValue);
    },
    async steer(input) {
      const active = activeSteerRuns.get(input.runId);
      if (!active || active.ownerId !== input.owner.ownerId) {
        throw new Error("Canonical coding Provider steering Run unavailable");
      }
      await options.threads.steerTurn(
        principal(input.owner.ownerId),
        active.threadId,
        {
          ...(active.legacyTurnId ? { expectedTurnId: active.legacyTurnId } : {}),
          message: input.prompt,
          clientRequestId: input.clientRequestId,
        },
      );
    },
    async cancel(input) {
      const browserCancellation = browsers.cancel({ ownerId: input.owner.ownerId, chatId: input.chatId, runId: input.runId });
      if (!input.state) return await browserCancellation;
      const state = CodingChatStateSchema.parse(input.state);
      await Promise.all([browserCancellation, options.threads.abortThread(
        principal(input.owner.ownerId),
        state.conversationId,
        legacyRequestId(input.runId),
        ...(options.providerId === "codex" ? [{ runRequestId: legacyRequestId(state.runId ?? input.runId) }] : []),
      )]);
    },
    ...(options.nativeInputProvider?.deferInput ? { deferInput: async (input: { owner: CanonicalProviderRunInput["owner"]; chatId: string; runId: string; requestId: string }) => {
      const active = activeSteerRuns.get(input.runId);
      if (!active || active.ownerId !== input.owner.ownerId || active.chatId !== input.chatId) throw new Error("Input Run unavailable");
      const snapshot = await options.threads.getThread(principal(input.owner.ownerId), active.threadId);
      const requested = snapshot.events.items.some(event => event.type === "user_input.requested" && event.request.requestId === input.requestId);
      const resolved = snapshot.events.items.some(event => event.type === "user_input.answered" && event.requestId === input.requestId);
      if (!requested || resolved) throw new Error("Input unavailable");
      await options.nativeInputProvider!.deferInput!({ principal: principal(input.owner.ownerId), thread: snapshot.thread, inputRequestId: input.requestId });
    } } : {}),
    async submitInput(input) {
      const active = activeSteerRuns.get(input.runId);
      if (!active || active.ownerId !== input.owner.ownerId || active.chatId !== input.chatId) {
        throw new ChatInputNotDeliveredError();
      }
      const current = await options.threads.getThread(principal(input.owner.ownerId), active.threadId);
      let correlationId: string | undefined;
      for (const event of current.events.items) {
        if (event.type === "user_input.requested" && event.request.requestId === input.requestId) correlationId = event.request.correlationId;
        if (event.type === "user_input.answered" && event.requestId === input.requestId) correlationId = undefined;
      }
      if (!correlationId) throw new ChatInputNotDeliveredError();
      await options.threads.submitInput(principal(input.owner.ownerId), active.threadId, input.requestId, {
        answer: input.answer ?? Object.values(input.structuredAnswers ?? {}).flat().join("\n"),
        ...(input.structuredAnswers ? { structuredAnswers: input.structuredAnswers } : {}),
        clientRequestId: input.clientRequestId, correlationId,
      });
    },
    async submitApproval(input) {
      if (!input.state) throw new Error("Canonical coding Provider approval state unavailable");
      const state = CodingChatStateSchema.parse(input.state);
      const current = await options.threads.getThread(
        principal(input.owner.ownerId),
        state.conversationId,
      );
      let correlationId: string | null = null;
      for (const event of current.events.items) {
        if (event.type === "approval.requested" && event.approval.approvalId === input.approvalId) {
          correlationId = event.approval.correlationId;
        }
        if (event.type === "approval.resolved" && event.approvalId === input.approvalId) {
          correlationId = null;
        }
      }
      if (!correlationId) throw new Error("Canonical coding Provider approval request unavailable");
      await options.threads.submitApproval(
        principal(input.owner.ownerId),
        state.conversationId,
        input.approvalId,
        { decision: input.decision, clientRequestId: input.clientRequestId, correlationId },
      );
    },
  };
  if (options.providerId === "codex" && options.nativeInputProvider?.deferInput) {
    adapter.submitDeferredInput = async (input) => {
      const active = activeSteerRuns.get(input.runId);
      if (!active || active.ownerId !== input.owner.ownerId || active.chatId !== input.chatId) throw new ChatSteerNotDeliveredError();
      try {
        await adapter.steer!(input);
      } catch (error: unknown) {
        if (error instanceof CodingAgentTurnError && ["thread_not_found", "thread_busy"].includes(error.code)) {
          throw new ChatSteerNotDeliveredError();
        }
        if ((error instanceof CodingAgentTurnError && error.code === "turn_unavailable")
          || (error instanceof Error && ["CodexControlRejectedError", "CodexControlUnavailableError"].includes(error.name))) throw new ChatInputNotDeliveredError();
        throw error;
      }
    };
  }
  return adapter;
}
