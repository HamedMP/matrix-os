import { createThreadStateQueue } from "./thread-state-queue.js";
import { CODING_PREPARATION_TIMEOUT_MS, createCodingRunLifetime, explicitCodingRunTimeout } from "./coding-run-lifetime.js";
import { assertCodingAgentProviderEnabled } from "./codex-harness-admission.js";
import { applyProviderTranscriptRecovery, providerTranscriptUnavailable, prepareProviderObservation, retainedProviderSessions, type ProviderIdleObservation, type ProviderObservationResume } from "./provider-transcript-recovery.js";
import { boundedOperation } from "../bounded-operation.js";
import { deleteProjectThreadState } from "./project-thread-deletion.js";
import { isFailedCodexBootstrap } from "./codex-failed-bootstrap.js";
import { applyBackgroundThreadStop, withBackgroundResumeState, BackgroundThreadStopSchema, type BackgroundThreadStop } from "./background-thread-stop.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import {
  AdoptAgentThreadResponseSchema,
  AgentThreadEventSchema,
  AgentThreadSnapshotSchema,
  AgentThreadSummarySchema,
  AgentTurnIdSchema,
  AgentTurnStatusSchema,
  ApprovalIdSchema,
  CreateAgentTurnRequestSchema,
  CreateAgentTurnResponseSchema,
  IsoTimestampSchema,
  ProviderIdSchema,
  RequestIdSchema,
  SafeClientErrorSchema,
  TerminalRefSchema,
  type AgentThreadEvent,
  type AgentThreadSummary,
  type AdoptAgentThreadRequest,
  type AdoptAgentThreadResponse,
  type ApprovalDecisionRequest,
  type CreateAgentThreadRequest,
  type CreateAgentTurnRequest,
  type CreateAgentTurnResponse,
  type UserInputAnswerRequest,
} from "@matrix-os/contracts";
import {
  MAX_PENDING_TERMINAL_STOPS,
  PendingTerminalStopSchema,
  TerminalStoppedStatusSchema,
  appendPendingTerminalStop,
  consumePendingTerminalStop,
  terminalStopMatchesThread,
  type PendingTerminalStop,
} from "./thread-terminal-stops.js";
import { atomicWriteJson } from "../state-ops.js";
import type { RequestPrincipal } from "../request-principal.js";
import { logCodingAgentWarning } from "./diagnostics.js";
import type { CodingAgentProviderAdmission } from "./codex-harness-admission.js";
import { CodingAgentSteerRequestSchema, matchesSteeringTurn } from "./thread-steering.js";
import { applyThreadAbort, type CodingAbortScope } from "./thread-abort.js";
import {
  CodingAgentProjectWorkspaceError,
  type CodingAgentProjectThreadProjection,
  type CodingAgentProjectWorkspaceQuery,
  type CodingAgentTaskThreadAggregate,
} from "./project-workspace.js";
import {
  CodingAgentThreadRelationError,
  type CodingAgentThreadRelationValidator,
} from "./thread-relations.js";
import {
  CodingAgentProviderResumeStateSchema,
  parseCodingAgentProviderEventBatch,
  parseCodingAgentProviderEvents,
  parseCodingAgentProviderRunResult,
  type CodingAgentProviderAdapter,
  type CodingAgentProviderEventBatch,
  type CodingAgentProviderResumeState,
} from "./provider-adapter.js";
import type { AiTokenUsage } from "../ai-analytics.js";
import { createCodingAgentTurnDispatcher } from "./turn-dispatcher.js";
import { withIdleWorkspaceState, type IdleWorkspaceIdentity } from "./idle-workspace-state.js";
import { safeProviderRunError, safeProviderRunFailureEvents, defaultAbortEvents, terminalStoppedEvents,
  defaultApprovalDecisionEvents, defaultInputAnswerEvents } from "./thread-fallback-events.js";
import {
  deriveThreadProjectionChanges,
  publishThreadProjectionChanges,
  type CodingAgentThreadProjectionPublisher,
} from "./thread-projection.js";

export type {
  CodingAgentThreadProjectionChange,
  CodingAgentThreadProjectionPublisher,
} from "./thread-projection.js";

export type {
  CodingAgentProviderAdapter,
  CodingAgentProviderResumeState,
  CodingAgentProviderRunResult,
} from "./provider-adapter.js";

import { selectThreadNotificationHistory } from "./thread-notification-history.js";

const THREAD_STORE_RELATIVE_PATH = ["system", "coding-agents", "threads.json"] as const;
const THREAD_LIST_LIMIT = 50;
const RECENT_THREAD_LIST_LIMIT = 10;
const EVENT_REPLAY_LIMIT = 200;
const MAX_STORED_THREADS = 200;
const MAX_EVENTS_PER_THREAD = 500;
const MAX_ABORT_REQUEST_IDS = 50;
const MAX_APPROVAL_DECISION_REQUEST_IDS = 50;
const MAX_INPUT_ANSWER_REQUEST_IDS = 50;
// Retain bounded request payloads for dispatch/idempotency. At the shared
// 96 KiB request limit, this caps worst-case turn payload storage below 10 MiB.
const MAX_STORED_TURNS = 100;
const MAX_TURNS_PER_THREAD = 50;
const MAX_INITIAL_RUNS = 100;

const OwnerIdSchema = z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:@-]+$/);
const WorkspaceSessionIdSchema = z.string().min(1).max(160).regex(/^sess_[A-Za-z0-9_-]+$/);
const StoredThreadSchema = AgentThreadSummarySchema.extend({
  ownerId: OwnerIdSchema,
  clientRequestId: RequestIdSchema,
  latestTurnClientRequestId: RequestIdSchema.optional(),
  abortClientRequestIds: z.array(RequestIdSchema).max(MAX_ABORT_REQUEST_IDS).default([]),
  approvalDecisionClientRequestIds: z.array(RequestIdSchema).max(MAX_APPROVAL_DECISION_REQUEST_IDS).default([]),
  inputAnswerClientRequestIds: z.array(RequestIdSchema).max(MAX_INPUT_ANSWER_REQUEST_IDS).default([]),
  activeTurnId: AgentTurnIdSchema.optional(),
  deliveredTurnId: AgentTurnIdSchema.optional(),
  providerResumeState: CodingAgentProviderResumeStateSchema.optional(),
  providerEventOffset: z.number().int().min(0).max(16 * 1024 * 1024).optional(),
}).strict();

const StoredTurnSchema = z.object({
  message: CreateAgentTurnRequestSchema.shape.message.optional(),
  attachments: CreateAgentTurnRequestSchema.shape.attachments,
  model: CreateAgentTurnRequestSchema.shape.model,
  modelOptions: CreateAgentTurnRequestSchema.shape.modelOptions,
  approvalPolicy: CreateAgentTurnRequestSchema.shape.approvalPolicy,
  sandboxMode: CreateAgentTurnRequestSchema.shape.sandboxMode,
  clientRequestId: CreateAgentTurnRequestSchema.shape.clientRequestId,
  ownerId: OwnerIdSchema,
  threadId: AgentThreadSummarySchema.shape.id,
  turnId: AgentTurnIdSchema,
  status: AgentTurnStatusSchema,
  acceptedAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
}).strict().superRefine((turn, context) => {
  if ((turn.status === "accepted" || turn.status === "running") && !turn.message) {
    context.addIssue({ code: "custom", message: "Active turns require a message" });
  }
});

const TerminalTabStoppedReconciliationSchema = z.object({
  ownerId: OwnerIdSchema,
  workspaceSessionId: WorkspaceSessionIdSchema.optional(),
  terminalRef: TerminalRefSchema,
  runtimeStatus: z.enum(["starting", "running", "idle", "waiting", "exited", "failed", "degraded"]),
}).strict();
const StoredThreadStateSchema = z.object({
  version: z.literal(1),
  threads: z.array(StoredThreadSchema).max(MAX_STORED_THREADS),
  events: z.array(AgentThreadEventSchema).max(MAX_STORED_THREADS * MAX_EVENTS_PER_THREAD),
  turns: z.array(StoredTurnSchema).max(MAX_STORED_TURNS).default([]),
  pendingTerminalStops: z.array(PendingTerminalStopSchema).max(MAX_PENDING_TERMINAL_STOPS).default([]),
}).strict();

export type StoredThread = z.infer<typeof StoredThreadSchema>;
export type StoredThreadState = z.infer<typeof StoredThreadStateSchema>;
export type StoredTurn = z.infer<typeof StoredTurnSchema>;
type TurnAcceptMutationResult = {
  response: CreateAgentTurnResponse;
  eventsToPublish: AgentThreadEvent[];
  dispatch?: { thread: StoredThread; turn: StoredTurn };
};
type AgentThreadSnapshot = z.infer<typeof AgentThreadSnapshotSchema>;
type ThreadCreateResult = { snapshot: AgentThreadSnapshot; existing: boolean };
type ThreadCreateMutationResult = ThreadCreateResult & {
  eventsToPublish: AgentThreadEvent[];
  backgroundDispatch?: {
    principal: RequestPrincipal;
    thread: StoredThread;
    request: CreateAgentThreadRequest;
    provider: CodingAgentProviderAdapter;
  };
};
type TerminalTabStoppedReconciliation = z.infer<typeof TerminalTabStoppedReconciliationSchema>;
type ThreadEventSink = (input: {
  ownerId: string;
  threadId: string;
  events: AgentThreadEvent[];
  tokenUsage?: AiTokenUsage;
}) => void;

export interface CodingAgentThreadStoreOptions {
  homePath: string;
  now?: () => Date;
  providers: CodingAgentProviderAdapter[];
  providerAdmission?: CodingAgentProviderAdmission;
  relationValidator?: CodingAgentThreadRelationValidator;
  projectionPublisher?: CodingAgentThreadProjectionPublisher;
  maxTurnDispatches?: number;
  /** Optional trusted caller timebox; omitted for ordinary owner turns. */
  turnDispatchTimeoutMs?: number;
  restoreProviderThread?: (thread: StoredThread) => Promise<boolean>;
}

export interface CodingAgentThreadStore {
  withIdleWorkspace(sessionId: string, cutoff: number, action: (identity: IdleWorkspaceIdentity) => Promise<boolean>): Promise<boolean>;
  createThread(principal: RequestPrincipal, request: CreateAgentThreadRequest): Promise<ThreadCreateResult>;
  createShellThread(principal: RequestPrincipal, request: CreateAgentThreadRequest): Promise<ThreadCreateResult>;
  adoptLegacyThread(
    principal: RequestPrincipal,
    threadId: string,
    request: AdoptAgentThreadRequest,
  ): Promise<AdoptAgentThreadResponse>;
  listThreads(principal: RequestPrincipal): Promise<{ items: AgentThreadSummary[]; hasMore: boolean; limit: number }>;
  listAttentionThreads(principal: RequestPrincipal): Promise<{ items: AgentThreadSummary[]; hasMore: boolean; limit: number }>;
  notificationHistory(principal: RequestPrincipal, query: Parameters<typeof selectThreadNotificationHistory>[2]):
    Promise<ReturnType<typeof selectThreadNotificationHistory>>;
  /** Completed or aborted runs, newest first, for inbox "Done" views. */
  listRecentThreads(principal: RequestPrincipal): Promise<{ items: AgentThreadSummary[]; hasMore: boolean; limit: number }>;
  listProjectCounts(principal: RequestPrincipal): Promise<Array<{
    projectId: string;
    threadCount: number;
    attentionCount: number;
  }>>;
  getProjectLifecycleState(
    principal: RequestPrincipal,
    projectId: string,
  ): Promise<{ activeThreadCount: number; threadCount: number }>;
  deleteProjectThreads(
    principal: RequestPrincipal,
    projectId: string,
  ): Promise<{ ok: true; deleted: number } | { ok: false; activeThreadCount: number }>;
  getProjectWorkspaceThreads(
    principal: RequestPrincipal,
    projectId: string,
    query: CodingAgentProjectWorkspaceQuery,
    validTaskIds: readonly string[],
  ): Promise<CodingAgentProjectThreadProjection>;
  getThread(principal: RequestPrincipal, threadId: string, cursor?: string): Promise<AgentThreadSnapshot>;
  /** Owner-scoped proof that a retained tail still belongs to the requested latest turn. */
  latestTurnRequestId(principal: RequestPrincipal, threadId: string): Promise<string | undefined>;
  retainedProviderSessions(): Promise<string[]>;
  removeUnreferencedProviderTranscript(sessionId: string, remove: () => Promise<boolean>): Promise<boolean>;
  prepareProviderObservation(principal: RequestPrincipal, threadId: string, sessionId: string, resume: ProviderObservationResume): Promise<{ offset: number; generation: string } | undefined>;
  recoverProviderTranscript(principal: RequestPrincipal, threadId: string, cursor: { sessionId: string; expectedOffset: number; generation?: string },
    proveIdle: (observation: ProviderIdleObservation) => Promise<boolean>): Promise<boolean>;
  ingestProviderEvents(
    principal: RequestPrincipal,
    threadId: string,
    batch: CodingAgentProviderEventBatch,
    cursor?: { sessionId: string; offset: number; generation?: string; checkpoint?: false; recordEndOffset?: number },
  ): Promise<AgentThreadSnapshot>;
  abortThread(principal: RequestPrincipal, threadId: string, clientRequestId: string, scope?: CodingAbortScope): Promise<AgentThreadSnapshot>;
  steerTurn(
    principal: RequestPrincipal,
    threadId: string,
    request: z.infer<typeof CodingAgentSteerRequestSchema>,
  ): Promise<void>;
  submitApproval(
    principal: RequestPrincipal,
    threadId: string,
    approvalId: string,
    request: ApprovalDecisionRequest,
  ): Promise<AgentThreadSnapshot>;
  submitInput(
    principal: RequestPrincipal,
    threadId: string,
    inputRequestId: string,
    request: UserInputAnswerRequest,
  ): Promise<AgentThreadSnapshot>;
  reconcileBackgroundSessionStopped(input: BackgroundThreadStop): Promise<void>;
  reconcileTerminalTabStopped(input: TerminalTabStoppedReconciliation): Promise<AgentThreadSnapshot[]>;
  registerEventSink(sink: ThreadEventSink): { dispose(): void };
}

export interface CodingAgentTurnStore {
  acceptTurn(
    principal: RequestPrincipal,
    threadId: string,
    request: CreateAgentTurnRequest,
  ): Promise<CreateAgentTurnResponse>;
  recoverActiveTurns(): Promise<void>;
  shutdownTurns(): Promise<void>;
}

const MAX_THREAD_EVENT_SINKS = 72;

export class CodingAgentThreadError extends Error {
  constructor(
    readonly code: "provider_unavailable" | "thread_not_found" | "thread_store_unavailable",
    message: string,
  ) {
    super(message);
    this.name = "CodingAgentThreadError";
  }
}

export class CodingAgentTurnError extends Error {
  constructor(
    readonly code: "thread_busy" | "thread_not_found" | "thread_not_resumable" | "turn_unavailable",
    readonly reason?: "history_unavailable",
  ) {
    super(code);
    this.name = "CodingAgentTurnError";
  }
}

export function createFakeCodingAgentProvider(options: { providerId: string; deltaCount?: number }): CodingAgentProviderAdapter {
  const providerId = ProviderIdSchema.parse(options.providerId);
  const deltaCount = Math.max(1, Math.min(options.deltaCount ?? 1, 300));
  return {
    providerId,
    getSummary({ now }) {
      const checkedAt = now().toISOString();
      return {
        id: providerId,
        displayName: providerId === "codex" ? "Codex" : "Coding agent",
        kind: providerId === "codex" ? "codex" : "custom",
        availability: "available",
        installStatus: "installed",
        authStatus: "authenticated",
        supportedModes: ["default", "review"],
        defaultMode: "default",
        setupActions: [],
        lastCheckedAt: checkedAt,
      };
    },
    healthCheck() {
      return { ok: true };
    },
    buildSetupAction() {
      return [];
    },
    startThread({ thread, now, nextEventId }) {
      return {
        events: [{
          type: "thread.status",
          eventId: nextEventId(),
          threadId: thread.id,
          occurredAt: now().toISOString(),
          status: "running",
        },
        ...Array.from({ length: deltaCount }, (_, index) => ({
          type: "assistant.text.delta",
          eventId: nextEventId(),
          threadId: thread.id,
          occurredAt: now().toISOString(),
          messageId: "msg_fake_provider_started",
          delta: index === 0 ? "Agent run started." : `Agent event ${index + 1}.`,
        } satisfies AgentThreadEvent)),
        ],
        resumeState: { conversationId: `conversation_${thread.id}` },
      };
    },
    resumeTurn({ thread, turn, resumeState, now, nextEventId }) {
      return {
        events: [AgentThreadEventSchema.parse({
          type: "assistant.text.delta",
          eventId: nextEventId(),
          threadId: thread.id,
          occurredAt: now().toISOString(),
          messageId: `msg_${turn.turnId}`,
          delta: "Agent turn completed.",
        })],
        resumeState,
        outcome: "completed",
      };
    },
    abortThread({ thread, now, nextEventId }) {
      return defaultAbortEvents(thread.id, now, nextEventId);
    },
    submitApproval() {
      return [];
    },
    submitInput() {
      return [];
    },
  };
}

function emptyState(): StoredThreadState {
  return { version: 1, threads: [], events: [], turns: [], pendingTerminalStops: [] };
}

function statePath(homePath: string): string {
  return join(homePath, ...THREAD_STORE_RELATIVE_PATH);
}

async function readState(homePath: string, missingIsEmpty = true): Promise<StoredThreadState> {
  try {
    const raw = await readFile(statePath(homePath), "utf-8");
    const parsed = StoredThreadStateSchema.parse(JSON.parse(raw));
    return {
      ...parsed,
      threads: parsed.threads.map(normalizeThreadAttention),
    };
  } catch (err: unknown) {
    if (missingIsEmpty && err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
      return emptyState();
    }
    throw err;
  }
}

/** Read-only owner lookups outside the store (WS-5 resume facts); never a path to write through. */
export { readState as readCodingAgentThreadState };

async function writeState(homePath: string, state: StoredThreadState): Promise<void> {
  await atomicWriteJson(statePath(homePath), StoredThreadStateSchema.parse(state));
}

function nextThreadId(): string {
  return `thread_${randomUUID()}`;
}

function nextEventId(): string {
  return `evt_${randomUUID()}`;
}

function genericTitle(): string {
  return "Coding agent run";
}

function applyEvent(thread: StoredThread, event: AgentThreadEvent): StoredThread {
  const updatedAt = event.occurredAt;
  if (event.type === "thread.status") {
    return normalizeThreadAttention({ ...thread, status: event.status, updatedAt });
  }
  if (event.type === "thread.completed") {
    return {
      ...thread,
      status: event.outcome === "completed" ? "completed" : event.outcome === "aborted" ? "aborted" : "failed",
      attention: event.outcome === "failed" ? "failed" : "none",
      updatedAt,
    };
  }
  if (event.type === "approval.requested") {
    return { ...thread, status: "waiting_for_approval", attention: "approval_required", updatedAt };
  }
  if (event.type === "user_input.requested") {
    return { ...thread, status: "waiting_for_input", attention: "input_required", updatedAt };
  }
  if (event.type === "approval.resolved" || event.type === "user_input.answered") {
    return { ...thread, status: "running", attention: "none", updatedAt };
  }
  if (event.type === "terminal.bound") {
    return { ...thread, terminalRef: event.terminalRef, updatedAt };
  }
  if (event.type === "thread.error") {
    return { ...thread, status: "failed", attention: "failed", updatedAt };
  }
  return { ...thread, updatedAt };
}

function snapshotFor(thread: StoredThread, allEvents: AgentThreadEvent[], cursor?: string): AgentThreadSnapshot {
  const eventsForThread = allEvents.filter((event) => event.threadId === thread.id);
  const cursorIndex = cursor ? eventsForThread.findIndex((event) => event.eventId === cursor) : -1;
  if (cursor && cursorIndex < 0) {
    throw new CodingAgentThreadError("thread_not_found", "Thread cursor not found");
  }
  const startIndex = cursor ? cursorIndex + 1 : Math.max(0, eventsForThread.length - EVENT_REPLAY_LIMIT);
  const window = eventsForThread.slice(startIndex, startIndex + EVENT_REPLAY_LIMIT);
  return AgentThreadSnapshotSchema.parse({
    thread: stripOwner(thread),
    events: {
      items: window,
      hasMore: cursor
        ? eventsForThread.length - Math.max(0, startIndex) > window.length
        : startIndex > 0,
      nextCursor: cursor ? window.at(-1)?.eventId : undefined,
      limit: EVENT_REPLAY_LIMIT,
    },
  });
}

function stripOwner(thread: StoredThread): AgentThreadSummary {
  const {
    ownerId: _ownerId,
    clientRequestId: _clientRequestId,
    latestTurnClientRequestId: _latestTurnClientRequestId,
    abortClientRequestIds: _abortClientRequestIds,
    approvalDecisionClientRequestIds: _approvalDecisionClientRequestIds,
    inputAnswerClientRequestIds: _inputAnswerClientRequestIds,
    activeTurnId: _activeTurnId,
    deliveredTurnId: _deliveredTurnId,
    providerResumeState: _providerResumeState,
    providerEventOffset: _providerEventOffset,
    ...summary
  } = thread;
  return AgentThreadSummarySchema.parse(summary);
}

function trimState(state: StoredThreadState): StoredThreadState {
  const threads = state.threads
    .slice()
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, MAX_STORED_THREADS);
  const activeThreadIds = threads.map((thread) => thread.id);
  const eventCounts = Object.create(null) as Record<string, number>;
  const latestEvents: AgentThreadEvent[] = [];
  for (const event of state.events.slice().reverse()) {
    if (!activeThreadIds.includes(event.threadId)) continue;
    const count = eventCounts[event.threadId] ?? 0;
    if (count >= MAX_EVENTS_PER_THREAD) continue;
    eventCounts[event.threadId] = count + 1;
    latestEvents.push(event);
  }
  const events = latestEvents.reverse();
  const turnCounts = Object.create(null) as Record<string, number>;
  const latestTurns: StoredTurn[] = [];
  for (const turn of state.turns.slice().reverse()) {
    if (!activeThreadIds.includes(turn.threadId) || latestTurns.length >= MAX_STORED_TURNS) continue;
    const count = turnCounts[turn.threadId] ?? 0;
    if (count >= MAX_TURNS_PER_THREAD) continue;
    turnCounts[turn.threadId] = count + 1;
    latestTurns.push(turn);
  }
  const turns = latestTurns.reverse();
  return {
    version: 1,
    threads,
    events,
    turns,
    pendingTerminalStops: state.pendingTerminalStops.slice(-MAX_PENDING_TERMINAL_STOPS),
  };
}

function activeThread(thread: StoredThread): boolean {
  return !["completed", "failed", "aborted", "archived"].includes(thread.status);
}

function normalizeThreadAttention(thread: StoredThread): StoredThread {
  if (thread.status === "failed") return { ...thread, attention: "failed" };
  if (thread.status === "waiting_for_approval") return { ...thread, attention: "approval_required" };
  if (thread.status === "waiting_for_input") return { ...thread, attention: "input_required" };
  if (["queued", "starting", "running", "completed", "aborted", "archived"].includes(thread.status)) {
    return { ...thread, attention: "none" };
  }
  return thread;
}

function terminalThread(thread: StoredThread): boolean {
  return !activeThread(thread);
}

function attentionThread(thread: StoredThread): boolean {
  return thread.attention !== "none" && thread.status !== "archived";
}

function projectThreadPage(
  threads: StoredThread[],
  cursor: string | undefined,
  limit: number,
): { items: AgentThreadSummary[]; hasMore: boolean; nextCursor?: string; limit: number } {
  const cursorIndex = cursor ? threads.findIndex((thread) => thread.id === cursor) : -1;
  if (cursor && cursorIndex < 0) {
    throw new CodingAgentProjectWorkspaceError("invalid_cursor");
  }
  const startIndex = cursor ? cursorIndex + 1 : 0;
  const items = threads.slice(startIndex, startIndex + limit).map(stripOwner);
  const hasMore = startIndex + items.length < threads.length;
  return {
    items,
    hasMore,
    ...(hasMore && items.length > 0 ? { nextCursor: items.at(-1)!.id } : {}),
    limit,
  };
}

function taskThreadAggregates(threads: StoredThread[]): CodingAgentTaskThreadAggregate[] {
  const aggregates: CodingAgentTaskThreadAggregate[] = [];
  for (const thread of threads) {
    if (!thread.taskId) continue;
    let aggregate = aggregates.find((candidate) => candidate.taskId === thread.taskId);
    if (!aggregate) {
      aggregate = {
        taskId: thread.taskId,
        threadCount: 0,
        activeThreadCount: 0,
        attentionCount: 0,
        latestThreadAt: thread.updatedAt,
      };
      aggregates.push(aggregate);
    }
    aggregate.threadCount += 1;
    if (activeThread(thread)) aggregate.activeThreadCount += 1;
    if (attentionThread(thread)) aggregate.attentionCount += 1;
    if (!aggregate.latestThreadAt || thread.updatedAt > aggregate.latestThreadAt) {
      aggregate.latestThreadAt = thread.updatedAt;
    }
  }
  return aggregates.sort((left, right) => left.taskId.localeCompare(right.taskId));
}

function stoppedRuntimeStatus(
  runtimeStatus: TerminalTabStoppedReconciliation["runtimeStatus"],
): runtimeStatus is PendingTerminalStop["runtimeStatus"] {
  return TerminalStoppedStatusSchema.safeParse(runtimeStatus).success;
}

function invalidInputAnswer(message: string): never {
  throw new z.ZodError([{ code: "custom", message, path: ["structuredAnswers"] }]);
}

function validateInputAnswer(
  state: StoredThreadState,
  threadId: string,
  inputRequestId: string,
  request: UserInputAnswerRequest,
): void {
  const requestIndex = state.events.findLastIndex((event) =>
    event.threadId === threadId &&
    event.type === "user_input.requested" &&
    event.request.requestId === inputRequestId
  );
  if (requestIndex < 0) invalidInputAnswer("Input request is unavailable");
  const pending = state.events[requestIndex];
  if (pending?.type !== "user_input.requested") invalidInputAnswer("Input request is unavailable");
  const alreadyAnswered = state.events.slice(requestIndex + 1).some((event) =>
    event.threadId === threadId &&
    event.type === "user_input.answered" &&
    event.requestId === inputRequestId
  );
  if (alreadyAnswered || pending.request.correlationId !== request.correlationId) {
    invalidInputAnswer("Input request is unavailable");
  }
  if (!request.structuredAnswers) return;
  const questions = pending.request.questions;
  if (!questions) invalidInputAnswer("Structured input is unavailable");
  const questionsById = new Map(questions.map((question) => [question.questionId, question]));
  const answers = Object.entries(request.structuredAnswers);
  if (pending.request.required && answers.length !== questions.length) {
    invalidInputAnswer("All required questions must be answered");
  }
  for (const [questionId, values] of answers) {
    const question = questionsById.get(questionId);
    if (!question) invalidInputAnswer("Question is unavailable");
    if (question.options && !question.allowOther) {
      const labels = new Set(question.options.map((option) => option.label));
      if (values.some((value) => !labels.has(value))) invalidInputAnswer("Answer option is unavailable");
    }
  }
}

function parseInputProviderEvents(events: AgentThreadEvent[], threadId: string): AgentThreadEvent[] {
  const parsed = parseProviderEvents(events, threadId);
  if (parsed.some((event) =>
    event.type !== "user_input.answered" &&
    event.type !== "thread.status" &&
    event.type !== "thread.error" &&
    event.type !== "thread.completed"
  )) {
    throw new Error("Provider input response contained content events");
  }
  return parsed.map((event) => event.type === "thread.error"
    ? AgentThreadEventSchema.parse({ ...event, error: safeProviderRunError() })
    : event);
}

function parseProviderEvents(events: AgentThreadEvent[], threadId: string): AgentThreadEvent[] {
  return parseCodingAgentProviderEvents(events, threadId);
}

export function safeThreadError(code: CodingAgentThreadError["code"]) {
  if (code === "provider_unavailable") {
    return SafeClientErrorSchema.parse({
      code,
      safeMessage: "Selected provider is unavailable. Choose another provider or try again.",
      retryable: true,
      recoveryActions: ["retry"],
    });
  }
  if (code === "thread_not_found") {
    return SafeClientErrorSchema.parse({
      code,
      safeMessage: "Thread is unavailable. Refresh and try again.",
      retryable: true,
      recoveryActions: ["retry"],
    });
  }
  return SafeClientErrorSchema.parse({
    code,
    safeMessage: "Agent thread state is temporarily unavailable. Try again.",
    retryable: true,
    recoveryActions: ["retry"],
  });
}

export function createCodingAgentThreadStore(
  options: CodingAgentThreadStoreOptions,
): CodingAgentThreadStore & CodingAgentTurnStore & { beginRestartDrain(): void; readonly idleForRestart: boolean } {
  let draining = false;
  let pendingCreates = 0;
  const now = options.now ?? (() => new Date());
  const providers = options.providers.map((provider) => ({
    ...provider,
    providerId: ProviderIdSchema.parse(provider.providerId),
  }));
  const eventSinks: ThreadEventSink[] = [];
  const activeInitialRuns = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  const maxInitialRuns = Math.max(1, Math.min(options.maxTurnDispatches ?? MAX_INITIAL_RUNS, MAX_INITIAL_RUNS));
  const initialRunTimeoutMs = explicitCodingRunTimeout(options.turnDispatchTimeoutMs);
  const stateQueue = createThreadStateQueue<StoredThreadState>({
    read: (missingIsEmpty) => readState(options.homePath, missingIsEmpty),
    write: (state) => writeState(options.homePath, state),
    trim: trimState,
    publishChanges: (previous, next) => publishThreadProjectionChanges({
      changes: deriveThreadProjectionChanges({ previous: previous.threads, next: next.threads, toSummary: stripOwner }),
      publisher: options.projectionPublisher,
      logFailure: (err) => logCodingAgentWarning("thread projection publish failed", err),
    }),
  });
  const { mutate, inspect } = stateQueue;

  function providerFor(providerId: string): CodingAgentProviderAdapter {
    const provider = providers.find((candidate) => candidate.providerId === providerId);
    if (!provider) {
      throw new CodingAgentThreadError("provider_unavailable", "Provider unavailable");
    }
    return provider;
  }

  function publish(
    ownerId: string,
    threadId: string,
    events: AgentThreadEvent[],
    tokenUsage?: AiTokenUsage,
  ): void {
    if (events.length === 0) return;
    for (const sink of eventSinks) {
      try {
        sink({ ownerId, threadId, events, ...(tokenUsage ? { tokenUsage } : {}) });
      } catch (err: unknown) {
        logCodingAgentWarning("thread event sink failed", err);
      }
    }
  }

  async function publishActiveProviderEvents(input: {
    ownerId: string;
    threadId: string;
    turnId?: string;
    batch: CodingAgentProviderEventBatch;
  }): Promise<boolean> {
    const parsed = parseCodingAgentProviderEventBatch(input.batch, input.threadId);
    if (parsed.events.some((event) =>
      event.type === "thread.error" ||
      event.type === "thread.completed" ||
      (event.type === "thread.status" && event.status !== "running")
    )) {
      throw new Error("Provider streamed a terminal event");
    }
    const result = await mutate<AgentThreadEvent[] | null>(async (state) => {
      const thread = state.threads.find((candidate) =>
        candidate.ownerId === input.ownerId &&
        candidate.id === input.threadId &&
        (input.turnId === undefined || candidate.activeTurnId === input.turnId)
      );
      if (!thread || terminalThread(thread)) {
        return { state, result: null };
      }
      const existingEventIds = new Set(
        state.events
          .filter((storedEvent) => storedEvent.threadId === input.threadId)
          .map((storedEvent) => storedEvent.eventId),
      );
      const events = parsed.events.filter((event) => !existingEventIds.has(event.eventId));
      let nextThread = thread;
      for (const event of events) nextThread = applyEvent(nextThread, event);
      if (parsed.resumeState) {
        nextThread = withBackgroundResumeState(nextThread, parsed.resumeState);
      }
      if (parsed.providerThreadId) {
        if (!nextThread.providerResumeState) {
          throw new Error("Provider resume state is unavailable");
        }
        if (
          nextThread.providerResumeState.providerThreadId
          && nextThread.providerResumeState.providerThreadId !== parsed.providerThreadId
        ) {
          throw new Error("Provider conversation mismatch");
        }
        nextThread = {
          ...nextThread,
          providerResumeState: {
            ...nextThread.providerResumeState,
            providerThreadId: parsed.providerThreadId,
          },
        };
      }
      return {
        state: {
          ...state,
          threads: state.threads.map((candidate) => candidate === thread ? nextThread : candidate),
          events: [...state.events, ...events],
        },
        result: events,
      };
    });
    if (result === null) return false;
    publish(input.ownerId, input.threadId, result);
    return true;
  }

  function turnStatusEvent(
    threadId: string,
    turnId: string,
    status: "running" | "completed" | "failed" | "aborted",
  ): AgentThreadEvent {
    return AgentThreadEventSchema.parse({
      type: "turn.status",
      eventId: nextEventId(),
      threadId,
      occurredAt: now().toISOString(),
      turnId,
      status,
    });
  }

  function clearActiveTurn(thread: StoredThread): StoredThread {
    const { activeTurnId: _activeTurnId, deliveredTurnId: _deliveredTurnId, ...cleared } = thread;
    return cleared;
  }

  function settledTurn(
    turn: StoredTurn,
    status: "completed" | "failed" | "aborted",
    updatedAt: string,
  ): StoredTurn {
    const { message: _message, attachments: _attachments, ...record } = turn;
    return StoredTurnSchema.parse({ ...record, status, updatedAt });
  }

  function terminalTurnEvents(
    threadId: string,
    turnId: string,
    outcome: "completed" | "failed" | "aborted" | "delivered",
  ): AgentThreadEvent[] {
    const lifecycle = turnStatusEvent(
      threadId,
      turnId,
      outcome === "delivered" ? "completed" : outcome,
    );
    if (outcome === "delivered") return [lifecycle];
    if (outcome === "failed") {
      return [lifecycle, ...safeProviderRunFailureEvents(threadId, now, nextEventId)];
    }
    if (outcome === "aborted") {
      return [lifecycle, ...defaultAbortEvents(threadId, now, nextEventId)];
    }
    return [lifecycle, ...terminalStoppedEvents(threadId, "exited", now, nextEventId)];
  }

  async function markTurnRunning(ownerId: string, threadId: string, turnId: string): Promise<void> {
    const result = await mutate(async (state) => {
      const thread = state.threads.find((candidate) =>
        candidate.ownerId === ownerId && candidate.id === threadId && candidate.activeTurnId === turnId
      );
      if (!thread) return { state, result: [] as AgentThreadEvent[] };
      const event = turnStatusEvent(threadId, turnId, "running");
      return {
        state: {
          ...state,
          threads: state.threads.map((candidate) =>
            candidate === thread ? { ...thread, status: "running", attention: "none", updatedAt: event.occurredAt } : candidate
          ),
          events: [...state.events, event],
          turns: state.turns.map((turn) =>
            turn.ownerId === ownerId && turn.threadId === threadId && turn.turnId === turnId
              ? { ...turn, status: "running", updatedAt: event.occurredAt }
              : turn
          ),
        },
        result: [event],
      };
    });
    publish(ownerId, threadId, result);
  }

  async function finishTurn(input: {
    ownerId: string;
    threadId: string;
    turnId: string;
    providerEvents: AgentThreadEvent[];
    outcome: "completed" | "failed" | "aborted" | "delivered";
    resumeState?: CodingAgentProviderResumeState;
  }): Promise<void> {
    const result = await mutate(async (state) => {
      const thread = state.threads.find((candidate) =>
        candidate.ownerId === input.ownerId &&
        candidate.id === input.threadId &&
        candidate.activeTurnId === input.turnId
      );
      if (!thread) return { state, result: [] as AgentThreadEvent[] };
      if (input.resumeState && thread.providerResumeState?.eventGeneration !== input.resumeState.eventGeneration) {
        return { state, result: [] as AgentThreadEvent[] };
      }
      if (input.providerEvents.some((event) =>
        event.type === "turn.accepted" ||
        event.type === "turn.status" ||
        event.type === "thread.created" ||
        event.type === "thread.completed"
      )) {
        throw new Error("Provider emitted reserved lifecycle event");
      }
      const events = [
        ...input.providerEvents,
        ...terminalTurnEvents(input.threadId, input.turnId, input.outcome),
      ];
      let nextThread = thread;
      for (const event of events) nextThread = applyEvent(nextThread, event);
      nextThread = clearActiveTurn(nextThread);
      if (input.resumeState) nextThread = withBackgroundResumeState(nextThread, input.resumeState);
      if (input.outcome === "delivered" && activeThread(nextThread)) {
        nextThread = { ...nextThread, deliveredTurnId: input.turnId };
      }
      return {
        state: {
          ...state,
          threads: state.threads.map((candidate) => candidate === thread ? nextThread : candidate),
          events: [...state.events, ...events],
          turns: state.turns.map((turn) =>
            turn.ownerId === input.ownerId && turn.threadId === input.threadId && turn.turnId === input.turnId
              ? settledTurn(
                turn,
                input.outcome === "delivered" ? "completed" : input.outcome,
                events.at(-1)!.occurredAt,
              )
              : turn
          ),
        },
        result: events,
      };
    });
    publish(input.ownerId, input.threadId, result);
  }

  const turnDispatcher = createCodingAgentTurnDispatcher({
    getProvider: providerFor,
    markRunning: markTurnRunning,
    publishEvents: publishActiveProviderEvents,
    finish: finishTurn,
    nextEventId,
    now,
    logFailure: logCodingAgentWarning,
    maxDispatches: options.maxTurnDispatches,
    timeoutMs: options.turnDispatchTimeoutMs,
  });

  async function recoverActiveTurnsInternal(shuttingDown = false): Promise<void> {
    const publications = await mutate(async (state) => {
      const recovered: Array<{ ownerId: string; threadId: string; events: AgentThreadEvent[] }> = [];
      let threads = state.threads;
      let turns = state.turns;
      let events = state.events;
      for (const thread of state.threads) {
        if (shuttingDown && (thread.providerResumeState?.backgroundRef || providers.find(provider => provider.providerId === thread.providerId)?.backgroundExecution)) continue;
        if ((activeThread(thread) || thread.activeTurnId) && await options.restoreProviderThread?.(thread)) {
          if (thread.activeTurnId) {
            // Dispatch was already handed to a durable service; observation owns completion now.
            threads = threads.map(candidate => candidate === thread
              ? { ...clearActiveTurn(thread), deliveredTurnId: thread.activeTurnId } : candidate);
            turns = turns.map(turn => turn.ownerId === thread.ownerId && turn.threadId === thread.id && turn.turnId === thread.activeTurnId
              ? settledTurn(turn, "completed", now().toISOString()) : turn);
          }
          continue;
        }
        if (!thread.activeTurnId) continue;
        const recoveryEvents = terminalTurnEvents(thread.id, thread.activeTurnId, "failed");
        let nextThread = thread;
        for (const event of recoveryEvents) nextThread = applyEvent(nextThread, event);
        nextThread = clearActiveTurn(nextThread);
        threads = threads.map((candidate) => candidate === thread ? nextThread : candidate);
        turns = turns.map((turn) =>
          turn.ownerId === thread.ownerId && turn.threadId === thread.id && turn.turnId === thread.activeTurnId
            ? settledTurn(turn, "failed", recoveryEvents.at(-1)!.occurredAt)
            : turn
        );
        events = [...events, ...recoveryEvents];
        recovered.push({ ownerId: thread.ownerId, threadId: thread.id, events: recoveryEvents });
      }
      return {
        state: { ...state, threads, turns, events },
        result: recovered,
      };
    });
    for (const publication of publications) {
      publish(publication.ownerId, publication.threadId, publication.events);
    }
  }

  async function persistedDuplicateTurn(
    principal: RequestPrincipal,
    threadId: string,
    clientRequestId: string,
  ): Promise<CreateAgentTurnResponse | undefined> {
    return inspect((state) => {
      const existing = state.turns.find((turn) =>
        turn.ownerId === principal.userId &&
        turn.threadId === threadId &&
        turn.clientRequestId === clientRequestId
      );
      if (!existing) return undefined;
      return CreateAgentTurnResponseSchema.parse({
        threadId,
        turnId: existing.turnId,
        status: "already_accepted",
        acceptedAt: existing.acceptedAt,
      });
    });
  }

  async function finalizeInitialRun(input: {
    ownerId: string;
    threadId: string;
    providerEvents: AgentThreadEvent[];
    providerResumeState?: CodingAgentProviderResumeState;
  }): Promise<void> {
    const result = await mutate(async (state) => {
      const thread = state.threads.find((candidate) =>
        candidate.ownerId === input.ownerId && candidate.id === input.threadId
      );
      // Abort/delete/finalization may win the race. Never resurrect a terminal
      // thread with late process output.
      if (!thread || terminalThread(thread)) {
        return { state, result: [] as AgentThreadEvent[] };
      }
      let nextThread = thread;
      for (const event of input.providerEvents) nextThread = applyEvent(nextThread, event);
      if (input.providerResumeState) {
        nextThread = withBackgroundResumeState(nextThread, input.providerResumeState);
      }
      const pending = consumePendingTerminalStop(state.pendingTerminalStops, nextThread);
      const events = [...input.providerEvents];
      if (pending.pendingStop && activeThread(nextThread)) {
        const stopped = terminalStoppedEvents(
          nextThread.id,
          pending.pendingStop.runtimeStatus,
          now,
          nextEventId,
        );
        events.push(...stopped);
        for (const event of stopped) nextThread = applyEvent(nextThread, event);
      }
      return {
        state: {
          ...state,
          threads: state.threads.map((candidate) => candidate === thread ? nextThread : candidate),
          events: [...state.events, ...events],
          pendingTerminalStops: pending.pendingTerminalStops,
        },
        result: events,
      };
    });
    publish(input.ownerId, input.threadId, result);
  }

  function startInitialRun(input: NonNullable<ThreadCreateMutationResult["backgroundDispatch"]>): void {
    if (activeInitialRuns.size >= maxInitialRuns) {
      void finalizeInitialRun({
        ownerId: input.principal.userId,
        threadId: input.thread.id,
        providerEvents: safeProviderRunFailureEvents(input.thread.id, now, nextEventId),
      }).catch((err: unknown) => logCodingAgentWarning("initial run capacity finalization failed", err));
      return;
    }
    const controller = new AbortController();
    const lifetime = createCodingRunLifetime(controller.signal, initialRunTimeoutMs);
    const combinedSignal = lifetime.signal;
    let terminationSource: "explicit_abort" | "deadline" | undefined;
    const captureTermination = () => { terminationSource ??= lifetime.timedOut() ? "deadline" : "explicit_abort"; };
    combinedSignal.addEventListener("abort", captureTermination, { once: true });
    if (combinedSignal.aborted) captureTermination();
    const providerPromise = Promise.resolve().then(() => input.provider.startThread({
      principal: input.principal,
      thread: stripOwner(input.thread),
      request: input.request,
      signal: combinedSignal,
      now,
      nextEventId,
      publishEvents: (batch) => publishActiveProviderEvents({
        ownerId: input.principal.userId,
        threadId: input.thread.id,
        batch,
      }),
    }));
    const promise = (async () => {
      try {
        const providerResult = await new Promise<Awaited<typeof providerPromise>>((resolve, reject) => {
          const rejectAborted = () => reject(new Error("Initial provider run aborted"));
          if (combinedSignal.aborted) {
            rejectAborted();
            return;
          }
          combinedSignal.addEventListener("abort", rejectAborted, { once: true });
          providerPromise.then(resolve, reject).finally(() => {
            combinedSignal.removeEventListener("abort", rejectAborted);
          });
        });
        const parsed = parseCodingAgentProviderRunResult(providerResult, input.thread.id);
        const sourceAwareEvents = terminationSource === "explicit_abort"
          ? defaultAbortEvents(input.thread.id, now, nextEventId)
          : terminationSource === "deadline"
          ? safeProviderRunFailureEvents(input.thread.id, now, nextEventId)
          : parsed.events;
        await finalizeInitialRun({
          ownerId: input.principal.userId,
          threadId: input.thread.id,
          providerEvents: sourceAwareEvents,
          ...(terminationSource === undefined && parsed.resumeState
            ? { providerResumeState: parsed.resumeState }
            : {}),
        });
      } catch (err: unknown) {
        if (terminationSource === undefined) logCodingAgentWarning("provider start failed", err);
        await finalizeInitialRun({
          ownerId: input.principal.userId,
          threadId: input.thread.id,
          providerEvents: terminationSource === "explicit_abort"
            ? defaultAbortEvents(input.thread.id, now, nextEventId)
            : safeProviderRunFailureEvents(input.thread.id, now, nextEventId),
        });
      }
    })().catch((err: unknown) => logCodingAgentWarning("initial run finalization failed", err))
      .finally(() => {
        combinedSignal.removeEventListener("abort", captureTermination);
        lifetime.dispose();
        activeInitialRuns.delete(input.thread.id);
      });
    activeInitialRuns.set(input.thread.id, { controller, promise });
  }

  function admitCreate(principal: RequestPrincipal, request: CreateAgentThreadRequest, validator?: CodingAgentThreadRelationValidator) {
    if (draining) return Promise.reject(new CodingAgentThreadError("provider_unavailable", "Computer is restarting"));
    pendingCreates++;
    return createThreadInternal(principal, request, validator).finally(() => { pendingCreates--; });
  }

  async function createThreadInternal(
    principal: RequestPrincipal,
    request: CreateAgentThreadRequest,
    relationValidator?: CodingAgentThreadRelationValidator,
  ): Promise<ThreadCreateResult> {
    const result = await mutate(async (state) => {
      const existing = state.threads.find((thread) =>
        thread.ownerId === principal.userId && thread.clientRequestId === request.clientRequestId
      );
      if (existing) {
        const result: ThreadCreateMutationResult = {
          snapshot: snapshotFor(existing, state.events),
          existing: true,
          eventsToPublish: [],
        };
        return { state, result };
      }

      if (relationValidator) await relationValidator.validateCreate(principal, request);
      const provider = providerFor(request.providerId);
      await assertCodingAgentProviderEnabled(options.providerAdmission, request.providerId,
        () => new CodingAgentThreadError("provider_unavailable", "Provider unavailable"));

      const createdAt = now().toISOString();
      let thread: StoredThread = {
        id: nextThreadId(),
        ownerId: principal.userId,
        clientRequestId: request.clientRequestId,
        latestTurnClientRequestId: request.clientRequestId,
        abortClientRequestIds: [],
        approvalDecisionClientRequestIds: [],
        inputAnswerClientRequestIds: [],
        providerId: request.providerId,
        title: genericTitle(),
        status: "queued",
        attention: "none",
        projectId: request.projectId,
        taskId: request.taskId,
        terminalRef: request.terminalRef,
        createdAt,
        updatedAt: createdAt,
      };
      const createdEvent = AgentThreadEventSchema.parse({
        type: "thread.created",
        eventId: nextEventId(),
        threadId: thread.id,
        occurredAt: createdAt,
        thread: stripOwner(thread),
      });
      const userMessageEvent = AgentThreadEventSchema.parse({
        type: "user.message",
        eventId: nextEventId(),
        threadId: thread.id,
        occurredAt: createdAt,
        messageId: `msg_${randomUUID()}`,
        text: request.prompt,
        clientRequestId: request.clientRequestId,
        ...(request.attachments ? { attachments: request.attachments } : {}),
      });
      let providerEvents: AgentThreadEvent[];
      let providerResumeState: CodingAgentProviderResumeState | undefined;
      const background = provider.initialRunExecution === "background";
      if (background) {
        providerEvents = [];
      } else {
        const dispatch = createCodingRunLifetime(new AbortController().signal, initialRunTimeoutMs ?? CODING_PREPARATION_TIMEOUT_MS);
        try {
          const providerResult = parseCodingAgentProviderRunResult(await provider.startThread({
            principal,
            thread: stripOwner(thread),
            request,
            signal: dispatch.signal,
            now,
            nextEventId,
          }), thread.id);
          providerEvents = providerResult.events;
          providerResumeState = providerResult.resumeState;
        } catch (err: unknown) {
          logCodingAgentWarning("provider start failed", err);
          providerEvents = safeProviderRunFailureEvents(thread.id, now, nextEventId);
        } finally { dispatch.dispose(); }
      }
      const events = [createdEvent, userMessageEvent, ...providerEvents];
      for (const event of events.slice(1)) {
        thread = applyEvent(thread, event);
      }
      if (providerResumeState) {
        thread = withBackgroundResumeState(thread, providerResumeState);
      }
      const pending = consumePendingTerminalStop(state.pendingTerminalStops, thread);
      if (pending.pendingStop && activeThread(thread)) {
        const stopEvents = terminalStoppedEvents(thread.id, pending.pendingStop.runtimeStatus, now, nextEventId);
        events.push(...stopEvents);
        for (const event of stopEvents) {
          thread = applyEvent(thread, event);
        }
      }
      const nextState = {
        version: 1 as const,
        threads: [thread, ...state.threads],
        events: [...state.events, ...events],
        turns: state.turns,
        pendingTerminalStops: pending.pendingTerminalStops,
      };
      const result: ThreadCreateMutationResult = {
        snapshot: snapshotFor(thread, nextState.events),
        existing: false,
        eventsToPublish: events,
        ...(background ? {
          backgroundDispatch: { principal, thread, request, provider },
        } : {}),
      };
      return { state: nextState, result };
    }, { timeQueueWait: true });
    if (!result.existing) {
      publish(principal.userId, result.snapshot.thread.id, result.eventsToPublish);
      if (result.backgroundDispatch) startInitialRun(result.backgroundDispatch);
    }
    return { snapshot: result.snapshot, existing: result.existing };
  }

  return {
    beginRestartDrain() { draining = true; },
    get idleForRestart() { return pendingCreates === 0 && activeInitialRuns.size === 0 && turnDispatcher.idle; },
    createThread(principal, request) {
      return admitCreate(principal, request);
    },
    async withIdleWorkspace(sessionId, cutoff, action) {
      return inspect((state) => withIdleWorkspaceState(state, sessionId, cutoff, action));
    },
    createShellThread(principal, request) {
      if (!options.relationValidator) {
        throw new CodingAgentThreadRelationError("validation_unavailable");
      }
      return admitCreate(principal, request, options.relationValidator);
    },
    async adoptLegacyThread(principal, threadId, request) {
      const relationValidator = options.relationValidator?.validateThread;
      if (!relationValidator) {
        throw new CodingAgentThreadRelationError("validation_unavailable");
      }
      return mutate(async (state) => {
        const thread = state.threads.find((candidate) =>
          candidate.ownerId === principal.userId && candidate.id === threadId
        );
        if (!thread) {
          throw new CodingAgentThreadError("thread_not_found", "Thread not found");
        }
        if (thread.projectId === request.projectId && thread.taskId === request.taskId) {
          return {
            state,
            result: AdoptAgentThreadResponseSchema.parse({
              thread: stripOwner(thread),
              status: "already_adopted",
            }),
          };
        }
        if (thread.projectId !== undefined || thread.taskId !== undefined) {
          throw new CodingAgentThreadRelationError("invalid_relation");
        }
        await relationValidator(principal, {
          projectId: request.projectId,
          taskId: request.taskId,
        });
        const nextThread: StoredThread = {
          ...thread,
          projectId: request.projectId,
          taskId: request.taskId,
          updatedAt: now().toISOString(),
        };
        return {
          state: {
            ...state,
            threads: state.threads.map((candidate) => candidate === thread ? nextThread : candidate),
          },
          result: AdoptAgentThreadResponseSchema.parse({
            thread: stripOwner(nextThread),
            status: "adopted",
          }),
        };
      });
    },
    async acceptTurn(principal, threadId, request) {
      if (draining) throw new CodingAgentThreadError("provider_unavailable", "Computer is restarting");
      const relationValidator = options.relationValidator?.validateThread;
      const reservation = turnDispatcher.reserve();
      if (!reservation) {
        const duplicate = await persistedDuplicateTurn(principal, threadId, request.clientRequestId);
        if (duplicate) return duplicate;
        throw new CodingAgentTurnError("turn_unavailable");
      }
      try {
        const result = await mutate<TurnAcceptMutationResult>(async (state) => {
          const thread = state.threads.find((candidate) =>
            candidate.ownerId === principal.userId && candidate.id === threadId
          );
          if (!thread) throw new CodingAgentTurnError("thread_not_found");
          const existing = state.turns.find((turn) =>
            turn.ownerId === principal.userId &&
            turn.threadId === threadId &&
            turn.clientRequestId === request.clientRequestId
          );
          if (existing) {
            return {
              state,
              result: {
                response: CreateAgentTurnResponseSchema.parse({
                  threadId,
                  turnId: existing.turnId,
                  status: "already_accepted",
                  acceptedAt: existing.acceptedAt,
                }),
                eventsToPublish: [] as AgentThreadEvent[],
              },
            };
          }
          if (thread.activeTurnId) {
            throw new CodingAgentTurnError("thread_busy");
          }
          if (!["running", "completed", "failed", "aborted"].includes(thread.status)) {
            throw new CodingAgentTurnError("turn_unavailable");
          }
          if (thread.projectId !== undefined || thread.taskId !== undefined) {
            if (!relationValidator) throw new CodingAgentTurnError("turn_unavailable");
            await relationValidator(principal, { projectId: thread.projectId, taskId: thread.taskId });
          }
          const provider = providerFor(thread.providerId);
          await assertCodingAgentProviderEnabled(options.providerAdmission, thread.providerId,
            () => new CodingAgentTurnError("turn_unavailable"));
          const interrupted = providerTranscriptUnavailable(thread, state.events);
          if (!provider.resumeTurn || !thread.providerResumeState
            || (interrupted && !provider.prepareHistoryResume)
            || isFailedCodexBootstrap({ ownerId: principal.userId, thread, events: state.events, turns: state.turns })) {
            throw new CodingAgentTurnError("thread_not_resumable",
              providerTranscriptUnavailable(thread, state.events) ? "history_unavailable" : undefined);
          }
          if (interrupted) {
            try { await boundedOperation(signal => provider.prepareHistoryResume!({ principal, thread: stripOwner(thread), resumeState: thread.providerResumeState!, signal }), 5_000); }
            catch (error) { logCodingAgentWarning("native conversation resume preparation unavailable", error); throw new CodingAgentTurnError("thread_not_resumable", "history_unavailable"); }
          }
          const acceptedAt = now().toISOString();
          const turnId = AgentTurnIdSchema.parse(`turn_${randomUUID()}`);
          const acceptedEvent = AgentThreadEventSchema.parse({
            type: "turn.accepted",
            eventId: nextEventId(),
            threadId,
            occurredAt: acceptedAt,
            turnId,
            clientRequestId: request.clientRequestId,
            acceptedAt,
          });
          const userMessageEvent = AgentThreadEventSchema.parse({
            type: "user.message",
            eventId: nextEventId(),
            threadId,
            occurredAt: acceptedAt,
            messageId: `msg_${randomUUID()}`,
            text: request.message,
            clientRequestId: request.clientRequestId,
            turnId,
            ...(request.attachments ? { attachments: request.attachments } : {}),
          });
          const acceptedEvents = [acceptedEvent, userMessageEvent];
          const nextThread: StoredThread = {
            ...thread,
            latestTurnClientRequestId: request.clientRequestId,
            ...(interrupted ? { providerResumeState: { ...thread.providerResumeState!, eventStreamInterrupted: true } } : {}),
            activeTurnId: turnId,
            deliveredTurnId: undefined,
            status: "running",
            attention: "none",
            updatedAt: acceptedAt,
          };
          const turn = StoredTurnSchema.parse({
            ...request,
            ownerId: principal.userId,
            threadId,
            turnId,
            status: "accepted",
            acceptedAt,
            updatedAt: acceptedAt,
          });
          return {
            state: {
              ...state,
              threads: state.threads.map((candidate) => candidate === thread ? nextThread : candidate),
              events: [...state.events, ...acceptedEvents],
              turns: [...state.turns, turn],
            },
            result: {
              response: CreateAgentTurnResponseSchema.parse({
                threadId,
                turnId,
                status: "accepted",
                acceptedAt,
              }),
              eventsToPublish: acceptedEvents,
              dispatch: { thread: nextThread, turn },
            },
          };
        }, { timeQueueWait: true });
        publish(principal.userId, threadId, result.eventsToPublish);
        if (result.dispatch) {
          turnDispatcher.start(reservation, {
            principal,
            thread: stripOwner(result.dispatch.thread),
            providerResumeState: result.dispatch.thread.providerResumeState!,
            turn: {
              turnId: result.dispatch.turn.turnId,
              message: result.dispatch.turn.message!,
              ...(result.dispatch.turn.attachments
                ? { attachments: result.dispatch.turn.attachments }
                : {}),
              ...(result.dispatch.turn.model ? { model: result.dispatch.turn.model } : {}),
              ...(result.dispatch.turn.modelOptions ? { modelOptions: result.dispatch.turn.modelOptions } : {}),
              ...(result.dispatch.turn.approvalPolicy ? { approvalPolicy: result.dispatch.turn.approvalPolicy } : {}),
              ...(result.dispatch.turn.sandboxMode ? { sandboxMode: result.dispatch.turn.sandboxMode } : {}),
            },
          });
        } else {
          turnDispatcher.release(reservation);
        }
        return result.response;
      } catch (err: unknown) {
        turnDispatcher.release(reservation);
        throw err;
      }
    },
    async steerTurn(principal, threadId, requestValue) {
      const request = CodingAgentSteerRequestSchema.parse(requestValue);
      await stateQueue.drain();
      const state = await readState(options.homePath);
      const thread = state.threads.find((candidate) =>
        candidate.ownerId === principal.userId && candidate.id === threadId
      );
      if (!thread) throw new CodingAgentTurnError("thread_not_found");
      if (!matchesSteeringTurn(thread, request.expectedTurnId) || !activeThread(thread) || !thread.providerResumeState) {
        throw new CodingAgentTurnError("thread_busy");
      }
      const provider = providerFor(thread.providerId);
      if (thread.providerId === "codex") {
        await assertCodingAgentProviderEnabled(options.providerAdmission, thread.providerId,
          () => new CodingAgentTurnError("turn_unavailable"));
      }
      if (!provider.steerTurn) throw new CodingAgentTurnError("turn_unavailable");
      await provider.steerTurn({
        principal,
        thread: stripOwner(thread),
        ...(request.expectedTurnId ? { turnId: request.expectedTurnId } : {}),
        message: request.message,
        clientRequestId: request.clientRequestId,
        resumeState: thread.providerResumeState,
      });
    },
    async recoverActiveTurns() {
      await recoverActiveTurnsInternal();
    },
    async shutdownTurns() {
      for (const entry of activeInitialRuns.values()) entry.controller.abort();
      await Promise.allSettled([...activeInitialRuns.values()].map((entry) => entry.promise));
      activeInitialRuns.clear();
      await turnDispatcher.shutdown();
      await stateQueue.drain();
      await recoverActiveTurnsInternal(true);
    },
    async listThreads(principal) {
      const state = await readState(options.homePath);
      const ownerThreads = state.threads
        .filter((thread) => thread.ownerId === principal.userId && activeThread(thread))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      return {
        items: ownerThreads.slice(0, THREAD_LIST_LIMIT).map(stripOwner),
        hasMore: ownerThreads.length > THREAD_LIST_LIMIT,
        limit: THREAD_LIST_LIMIT,
      };
    },
    async listAttentionThreads(principal) {
      const state = await readState(options.homePath);
      const ownerThreads = state.threads
        .filter((thread) => thread.ownerId === principal.userId && attentionThread(thread))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      return {
        items: ownerThreads.slice(0, THREAD_LIST_LIMIT).map(stripOwner),
        hasMore: ownerThreads.length > THREAD_LIST_LIMIT,
        limit: THREAD_LIST_LIMIT,
      };
    },
    async notificationHistory(principal, query) {
      return selectThreadNotificationHistory(await readState(options.homePath), principal.userId, query);
    },
    async listRecentThreads(principal) {
      const state = await readState(options.homePath);
      const ownerThreads = state.threads
        .filter((thread) => thread.ownerId === principal.userId && (thread.status === "completed" || thread.status === "aborted"))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      return {
        items: ownerThreads.slice(0, RECENT_THREAD_LIST_LIMIT).map(stripOwner),
        hasMore: ownerThreads.length > RECENT_THREAD_LIST_LIMIT,
        limit: RECENT_THREAD_LIST_LIMIT,
      };
    },
    async listProjectCounts(principal) {
      const state = await readState(options.homePath);
      const counts: Array<{ projectId: string; threadCount: number; attentionCount: number }> = [];
      for (const thread of state.threads) {
        if (thread.ownerId !== principal.userId || !thread.projectId || !activeThread(thread)) continue;
        let count = counts.find((candidate) => candidate.projectId === thread.projectId);
        if (!count) {
          count = { projectId: thread.projectId, threadCount: 0, attentionCount: 0 };
          counts.push(count);
        }
        count.threadCount += 1;
        if (attentionThread(thread)) count.attentionCount += 1;
      }
      return counts;
    },
    async getProjectLifecycleState(principal, projectId) {
      return inspect((state) => {
        const projectThreads = state.threads.filter((thread) =>
          thread.ownerId === principal.userId && thread.projectId === projectId
        );
        return {
          activeThreadCount: projectThreads.filter(activeThread).length,
          threadCount: projectThreads.length,
        };
      });
    },
    async deleteProjectThreads(principal, projectId) {
      return mutate(async (state) => deleteProjectThreadState({
        state, principal, projectId, providers, now, nextEventId,
        abortLocal: (thread) => {
          activeInitialRuns.get(thread.id)?.controller.abort();
          if (thread.activeTurnId) turnDispatcher.abort(thread.activeTurnId);
        },
      }));
    },

    async getProjectWorkspaceThreads(principal, projectId, query, validTaskIds) {
      const state = await readState(options.homePath);
      const projectThreads = state.threads
        .filter((thread) =>
          thread.ownerId === principal.userId &&
          thread.projectId === projectId &&
          thread.status !== "archived"
        )
        .sort((left, right) =>
          Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.id.localeCompare(right.id)
        );
      const unboundThreads = projectThreads.filter((thread) => thread.taskId === undefined);
      const taskThreads = projectThreads.filter((thread) =>
        thread.taskId !== undefined && validTaskIds.includes(thread.taskId)
      );
      const validProjectThreads = [...unboundThreads, ...taskThreads];
      return {
        projectThreads: projectThreadPage(
          unboundThreads,
          query.projectThreadCursor,
          query.projectThreadLimit,
        ),
        taskThreads: projectThreadPage(taskThreads, query.taskThreadCursor, query.taskThreadLimit),
        taskAggregates: taskThreadAggregates(taskThreads),
        threadCount: validProjectThreads.length,
        attentionCount: validProjectThreads.filter(attentionThread).length,
      };
    },
    async getThread(principal, threadId, cursor) {
      const state = await readState(options.homePath);
      const thread = state.threads.find((candidate) => candidate.ownerId === principal.userId && candidate.id === threadId);
      if (!thread) throw new CodingAgentThreadError("thread_not_found", "Thread not found");
      return snapshotFor(thread, state.events, cursor);
    },
    async latestTurnRequestId(principal, threadId) {
      return inspect((state) => {
        const thread = state.threads.find((candidate) => candidate.ownerId === principal.userId && candidate.id === threadId);
        if (!thread) throw new CodingAgentThreadError("thread_not_found", "Thread not found");
        return thread.latestTurnClientRequestId
          ?? state.turns.findLast((turn) => turn.ownerId === principal.userId && turn.threadId === threadId)?.clientRequestId;
      });
    },
    async retainedProviderSessions() { return retainedProviderSessions(await readState(options.homePath)); },
    async removeUnreferencedProviderTranscript(sessionId, remove) {
      WorkspaceSessionIdSchema.parse(sessionId);
      return inspect(async state => !retainedProviderSessions(state).includes(sessionId) && await remove(), false);
    },
    async prepareProviderObservation(principal, threadId, sessionId, resume) {
      return mutate(state => prepareProviderObservation(state, { homePath: options.homePath, ownerId: principal.userId, threadId, sessionId, resume }));
    },
    async recoverProviderTranscript(principal, threadId, cursor, proveIdle) {
      const events = await mutate(state => applyProviderTranscriptRecovery(state, {
        ownerId: principal.userId, threadId, cursor, proveIdle, now, nextEventId,
      }));
      publish(principal.userId, threadId, events);
      return events.length > 0;
    },
    async ingestProviderEvents(principal, threadId, batch, cursor) {
      const parsed = parseCodingAgentProviderEventBatch(batch, threadId);
      if (parsed.resumeState) {
        throw new Error("Provider resume state cannot be ingested through the public event route");
      }
      const result = await mutate(async (state) => {
        const thread = state.threads.find((candidate) =>
          candidate.ownerId === principal.userId && candidate.id === threadId
        );
        if (!thread) throw new CodingAgentThreadError("thread_not_found", "Thread not found");
        if (cursor) {
          WorkspaceSessionIdSchema.parse(cursor.sessionId);
          z.number().int().min(0).max(16 * 1024 * 1024).parse(cursor.offset);
          if (cursor.recordEndOffset !== undefined) z.number().int().min(cursor.offset).max(16 * 1024 * 1024).parse(cursor.recordEndOffset);
          if (thread.providerResumeState?.conversationId !== cursor.sessionId) throw new Error("Provider cursor identity mismatch");
          if (thread.providerResumeState.eventGeneration !== cursor.generation) throw new Error("Provider observation generation changed");
          if (cursor.checkpoint !== false && (thread.providerEventOffset ?? -1) >= cursor.offset) return { state, result: { snapshot: snapshotFor(thread, state.events), eventsToPublish: [] as AgentThreadEvent[] } };
          if (cursor.recordEndOffset !== undefined && (thread.providerEventOffset ?? -1) >= cursor.recordEndOffset) return { state, result: { snapshot: snapshotFor(thread, state.events), eventsToPublish: [] as AgentThreadEvent[] } };
        }
        const existingEventIds = new Set(
          state.events
            .filter((storedEvent) => storedEvent.threadId === threadId)
            .map((storedEvent) => storedEvent.eventId),
        );
        const events = parsed.events.filter((providerEvent) => !existingEventIds.has(providerEvent.eventId));
        let nextThread = thread;
        for (const providerEvent of events) nextThread = applyEvent(nextThread, providerEvent);
        if (parsed.providerThreadId) {
          if (!thread.providerResumeState) {
            throw new Error("Provider resume state is unavailable");
          }
          if (
            thread.providerResumeState.providerThreadId &&
            thread.providerResumeState.providerThreadId !== parsed.providerThreadId
          ) {
            throw new Error("Provider conversation mismatch");
          }
          nextThread = {
            ...nextThread,
            providerResumeState: {
              ...thread.providerResumeState,
              providerThreadId: parsed.providerThreadId,
            },
          };
        }
        if (cursor && cursor.checkpoint !== false) nextThread = { ...nextThread, providerEventOffset: cursor.offset };
        const nextState = {
          ...state,
          threads: state.threads.map((candidate) => candidate === thread ? nextThread : candidate),
          events: [...state.events, ...events],
        };
        return {
          state: nextState,
          result: {
            snapshot: snapshotFor(nextThread, nextState.events),
            eventsToPublish: events,
          },
        };
      });
      publish(
        principal.userId,
        threadId,
        result.eventsToPublish,
        result.eventsToPublish.some((event) => event.type === "thread.completed")
          ? parsed.tokenUsage
          : undefined,
      );
      return result.snapshot;
    },
    async abortThread(principal, threadId, clientRequestId, scope) {
      const result = await mutate(async (state) => {
        const thread = state.threads.find((candidate) => candidate.ownerId === principal.userId && candidate.id === threadId);
        if (!thread) throw new CodingAgentThreadError("thread_not_found", "Thread not found");
        return applyThreadAbort({ state, thread, principal, clientRequestId, scope }, {
          provider: providers.find((candidate) => candidate.providerId === thread.providerId),
          abortInitial: () => { activeInitialRuns.get(threadId)?.controller.abort(); },
          abortTurn: () => { if (thread.activeTurnId) turnDispatcher.abort(thread.activeTurnId); },
          terminalThread, snapshotFor, applyEvent, clearActiveTurn, settledTurn, turnStatusEvent,
          stripOwner, now, nextEventId, maxAbortRequestIds: MAX_ABORT_REQUEST_IDS,
        });
      });
      publish(principal.userId, threadId, result.eventsToPublish);
      return result.snapshot;
    },
    async submitApproval(principal, threadId, approvalId, request) {
      const parsedApprovalId = ApprovalIdSchema.parse(approvalId);
      const result = await mutate(async (state) => {
        const thread = state.threads.find((candidate) => candidate.ownerId === principal.userId && candidate.id === threadId);
        if (!thread) throw new CodingAgentThreadError("thread_not_found", "Thread not found");
        if (thread.approvalDecisionClientRequestIds.includes(request.clientRequestId) || terminalThread(thread)) {
          return { state, result: { snapshot: snapshotFor(thread, state.events), eventsToPublish: [] } };
        }
        const provider = providers.find((candidate) => candidate.providerId === thread.providerId);
        let approvalEvents: AgentThreadEvent[];
        if (provider?.submitApproval) {
          try {
            approvalEvents = parseProviderEvents(await provider.submitApproval({
              resumeState: thread.providerResumeState,
              principal,
              thread: stripOwner(thread),
              approvalId: parsedApprovalId,
              request,
              now,
              nextEventId,
            }), threadId);
          } catch (err: unknown) {
            logCodingAgentWarning("provider approval submit failed", err);
            throw new CodingAgentThreadError("thread_store_unavailable", "Provider approval submit failed");
          }
        } else {
          approvalEvents = defaultApprovalDecisionEvents(threadId, parsedApprovalId, request, now, nextEventId);
        }
        if (approvalEvents.length === 0) {
          approvalEvents = defaultApprovalDecisionEvents(threadId, parsedApprovalId, request, now, nextEventId);
        }
        let nextThread = thread;
        for (const event of approvalEvents) {
          nextThread = applyEvent(nextThread, event);
        }
        nextThread = {
          ...nextThread,
          approvalDecisionClientRequestIds: [
            ...nextThread.approvalDecisionClientRequestIds,
            request.clientRequestId,
          ].slice(-MAX_APPROVAL_DECISION_REQUEST_IDS),
        };
        const nextState = {
          version: 1 as const,
          threads: state.threads.map((candidate) => candidate.id === thread.id ? nextThread : candidate),
          events: [...state.events, ...approvalEvents],
          turns: state.turns,
          pendingTerminalStops: state.pendingTerminalStops,
        };
        return {
          state: nextState,
          result: { snapshot: snapshotFor(nextThread, nextState.events), eventsToPublish: approvalEvents },
        };
      });
      publish(principal.userId, threadId, result.eventsToPublish);
      return result.snapshot;
    },
    async submitInput(principal, threadId, inputRequestId, request) {
      const parsedInputRequestId = RequestIdSchema.parse(inputRequestId);
      const result = await mutate(async (state) => {
        const thread = state.threads.find((candidate) => candidate.ownerId === principal.userId && candidate.id === threadId);
        if (!thread) throw new CodingAgentThreadError("thread_not_found", "Thread not found");
        if (thread.inputAnswerClientRequestIds.includes(request.clientRequestId) || terminalThread(thread)) {
          return { state, result: { snapshot: snapshotFor(thread, state.events), eventsToPublish: [] } };
        }
        validateInputAnswer(state, threadId, parsedInputRequestId, request);
        const provider = providers.find((candidate) => candidate.providerId === thread.providerId);
        let inputEvents: AgentThreadEvent[];
        if (provider?.submitInput) {
          try {
            inputEvents = parseInputProviderEvents(await provider.submitInput({
              resumeState: thread.providerResumeState,
              principal,
              thread: stripOwner(thread),
              inputRequestId: parsedInputRequestId,
              request,
              now,
              nextEventId,
            }), threadId);
          } catch (err: unknown) {
            logCodingAgentWarning("provider input submit failed", err);
            throw new CodingAgentThreadError("thread_store_unavailable", "Provider input submit failed");
          }
        } else {
          throw new CodingAgentThreadError("thread_store_unavailable", "Provider input is unavailable");
        }
        if (inputEvents.length === 0) {
          inputEvents = defaultInputAnswerEvents(threadId, parsedInputRequestId, request, now, nextEventId);
        }
        let nextThread = thread;
        for (const event of inputEvents) {
          nextThread = applyEvent(nextThread, event);
        }
        nextThread = {
          ...nextThread,
          inputAnswerClientRequestIds: [
            ...nextThread.inputAnswerClientRequestIds,
            request.clientRequestId,
          ].slice(-MAX_INPUT_ANSWER_REQUEST_IDS),
        };
        const nextState = {
          version: 1 as const,
          threads: state.threads.map((candidate) => candidate.id === thread.id ? nextThread : candidate),
          events: [...state.events, ...inputEvents],
          turns: state.turns,
          pendingTerminalStops: state.pendingTerminalStops,
        };
        return {
          state: nextState,
          result: { snapshot: snapshotFor(nextThread, nextState.events), eventsToPublish: inputEvents },
        };
      });
      publish(principal.userId, threadId, result.eventsToPublish);
      return result.snapshot;
    },
    async reconcileBackgroundSessionStopped(input) {
      const parsed = BackgroundThreadStopSchema.parse(input);
      const events = await mutate(async state => applyBackgroundThreadStop(state, parsed, {
        active: activeThread,
        settle: (turn, at) => settledTurn(turn, "failed", at),
        events: (id, status) => terminalStoppedEvents(id, status, now, nextEventId),
        apply: applyEvent,
      }));
      if (events.length) publish(parsed.ownerId, events[0]!.threadId, events);
    },
    async reconcileTerminalTabStopped(input) {
      const parsed = TerminalTabStoppedReconciliationSchema.parse(input);
      if (!stoppedRuntimeStatus(parsed.runtimeStatus)) {
        return [];
      }
      const runtimeStatus = parsed.runtimeStatus;

      const result = await mutate(async (state) => {
        const stopKey = {
          ownerId: parsed.ownerId,
          workspaceSessionId: parsed.workspaceSessionId,
          terminalRef: parsed.terminalRef,
        };
        const threadsForTerminal = state.threads.filter((thread) => terminalStopMatchesThread(stopKey, thread));
        const matchingThreads = threadsForTerminal.filter(activeThread);
        if (matchingThreads.length === 0) {
          if (threadsForTerminal.some(terminalThread)) {
            return {
              state: {
                ...state,
                pendingTerminalStops: state.pendingTerminalStops.filter((stop) =>
                  !(
                    "terminalRef" in stop &&
                    stop.ownerId === parsed.ownerId &&
                    stop.workspaceSessionId === parsed.workspaceSessionId &&
                    stop.terminalRef.workspaceId === parsed.terminalRef.workspaceId &&
                    stop.terminalRef.tabId === parsed.terminalRef.tabId
                  )
                ),
              },
              result: {
                snapshots: [] as AgentThreadSnapshot[],
                eventsToPublish: [] as Array<{ ownerId: string; threadId: string; events: AgentThreadEvent[] }>,
              },
            };
          }
          const nextState = {
            ...state,
            pendingTerminalStops: appendPendingTerminalStop(state.pendingTerminalStops, {
              ownerId: parsed.ownerId,
              workspaceSessionId: parsed.workspaceSessionId,
              terminalRef: parsed.terminalRef,
              runtimeStatus,
              occurredAt: now().toISOString(),
            }),
          };
          return {
            state: nextState,
            result: {
              snapshots: [] as AgentThreadSnapshot[],
              eventsToPublish: [] as Array<{ ownerId: string; threadId: string; events: AgentThreadEvent[] }>,
            },
          };
        }

        const reconciledThreads = matchingThreads.map((thread) => {
          const events = terminalStoppedEvents(thread.id, runtimeStatus, now, nextEventId);
          let nextThread = thread;
          for (const event of events) {
            nextThread = applyEvent(nextThread, event);
          }
          return { thread, nextThread, events };
        });

        const nextEvents = [
          ...state.events,
          ...reconciledThreads.flatMap((entry) => entry.events),
        ];
        const nextState = {
          version: 1 as const,
          threads: state.threads.map((thread) =>
            reconciledThreads.find((entry) => entry.thread.id === thread.id)?.nextThread ?? thread
          ),
          events: nextEvents,
          turns: state.turns,
          pendingTerminalStops: state.pendingTerminalStops.filter((stop) =>
            !(
              "terminalRef" in stop &&
              stop.ownerId === parsed.ownerId &&
              stop.workspaceSessionId === parsed.workspaceSessionId &&
              stop.terminalRef.workspaceId === parsed.terminalRef.workspaceId &&
              stop.terminalRef.tabId === parsed.terminalRef.tabId
            )
          ),
        };
        const snapshots = reconciledThreads.map((entry) => snapshotFor(entry.nextThread, nextState.events));
        return {
          state: nextState,
          result: {
            snapshots,
            eventsToPublish: reconciledThreads.map((entry) => ({
              ownerId: entry.thread.ownerId,
              threadId: entry.thread.id,
              events: entry.events,
            })),
          },
        };
      });

      for (const item of result.eventsToPublish) {
        publish(item.ownerId, item.threadId, item.events);
      }
      return result.snapshots;
    },
    registerEventSink(sink) {
      if (eventSinks.length >= MAX_THREAD_EVENT_SINKS) {
        throw new CodingAgentThreadError("thread_store_unavailable", "Too many thread event sinks");
      }
      eventSinks.push(sink);
      return {
        dispose() {
          const index = eventSinks.indexOf(sink);
          if (index >= 0) {
            eventSinks.splice(index, 1);
          }
        },
      };
    },
  };
}
