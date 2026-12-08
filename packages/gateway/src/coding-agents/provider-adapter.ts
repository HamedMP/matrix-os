import { BackgroundAgentRefSchema } from "../background-agent-runtime.js";
import { z } from "zod/v4";
import {
  AgentThreadEventSchema,
  type AgentProviderSummary,
  type AgentThreadEvent,
  type AgentThreadSummary,
  type ApprovalDecisionRequest,
  type CreateAgentThreadRequest,
  type CreateAgentTurnRequest,
  type SafeSetupAction,
  type UserInputAnswerRequest,
} from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { AiTokenUsageSchema } from "../ai-analytics.js";

const MAX_PROVIDER_EVENTS = 500;

export const CodingAgentProviderResumeStateSchema = z.object({
  nativeAccountBinding: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  conversationId: z.string().trim().min(1).max(512),
  backgroundRef: BackgroundAgentRefSchema.optional(),
  eventOffset: z.number().int().min(0).max(16 * 1024 * 1024).optional(),
  eventGeneration: z.uuid().optional(),
  eventStreamInterrupted: z.boolean().optional(),
  providerThreadId: z.string().trim().min(1).max(512)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/)
    .optional(),
  /** Set only while the live session was launched read-only (see launch-sandbox.ts). */
  launchSandbox: z.literal("read_only").optional(),
}).strict();

export const CodingAgentProviderEventBatchSchema = z.object({
  events: z.array(AgentThreadEventSchema).max(100)
    .superRefine((events, context) => {
      const ids = new Set<string>();
      for (const event of events) {
        if (ids.has(event.eventId)) {
          context.addIssue({ code: "custom", message: "Duplicate provider event id" });
          return;
        }
        ids.add(event.eventId);
      }
    }),
  providerThreadId: CodingAgentProviderResumeStateSchema.shape.providerThreadId,
  resumeState: CodingAgentProviderResumeStateSchema.optional(),
  tokenUsage: AiTokenUsageSchema.optional(),
}).strict();

const CodingAgentProviderRunResultSchema = z.object({
  events: z.array(AgentThreadEventSchema).max(MAX_PROVIDER_EVENTS),
  resumeState: CodingAgentProviderResumeStateSchema.optional(),
  outcome: z.enum(["completed", "failed", "aborted", "delivered"]).optional(),
}).strict();

export type CodingAgentProviderResumeState = z.infer<typeof CodingAgentProviderResumeStateSchema>;
export type CodingAgentProviderRunResult = z.infer<typeof CodingAgentProviderRunResultSchema>;
export type CodingAgentProviderEventBatch = z.infer<typeof CodingAgentProviderEventBatchSchema>;
/** The canonical backing store acknowledges an active-turn write with true.
 * Legacy publishers may return void; authorization adoption requires true.
 */
export type CodingAgentProviderEventPublisher = (
  batch: CodingAgentProviderEventBatch,
) => Promise<void | boolean>;

export interface CodingAgentProviderAdapter {
  providerId: string;
  prepareHistoryResume?(input: { principal: RequestPrincipal; thread: AgentThreadSummary; resumeState: CodingAgentProviderResumeState; signal: AbortSignal }): Promise<void>;
  /** Long-running initial executions are dispatched after durable thread creation. */
  initialRunExecution?: "background";
  /** Native service execution and uncertain delivery survive gateway shutdown. */
  backgroundExecution?: boolean;
  getSummary?(input: {
    principal: RequestPrincipal;
    now: () => Date;
    signal: AbortSignal;
  }): Promise<AgentProviderSummary> | AgentProviderSummary;
  healthCheck?(input: {
    principal: RequestPrincipal;
    now: () => Date;
    signal: AbortSignal;
  }): Promise<{ ok: boolean }> | { ok: boolean };
  buildSetupAction?(input: {
    principal: RequestPrincipal;
    now: () => Date;
    signal: AbortSignal;
  }): Promise<SafeSetupAction[]> | SafeSetupAction[];
  startThread(input: {
    principal: RequestPrincipal;
    thread: AgentThreadSummary;
    request: CreateAgentThreadRequest;
    signal?: AbortSignal;
    now: () => Date;
    nextEventId: () => string;
    publishEvents?: CodingAgentProviderEventPublisher;
  }): Promise<AgentThreadEvent[] | CodingAgentProviderRunResult> | AgentThreadEvent[] | CodingAgentProviderRunResult;
  resumeTurn?(input: {
    principal: RequestPrincipal;
    thread: AgentThreadSummary;
    turn: {
      turnId: string;
      message: string;
      attachments?: CreateAgentTurnRequest["attachments"];
      model?: CreateAgentTurnRequest["model"];
      modelOptions?: CreateAgentTurnRequest["modelOptions"];
      approvalPolicy?: CreateAgentTurnRequest["approvalPolicy"];
      sandboxMode?: CreateAgentTurnRequest["sandboxMode"];
    };
    resumeState: CodingAgentProviderResumeState;
    signal: AbortSignal;
    now: () => Date;
    nextEventId: () => string;
    publishEvents?: CodingAgentProviderEventPublisher;
  }): Promise<CodingAgentProviderRunResult> | CodingAgentProviderRunResult;
  steerTurn?(input: {
    principal: RequestPrincipal;
    thread: AgentThreadSummary;
    turnId?: string;
    message: string;
    clientRequestId: string;
    resumeState: CodingAgentProviderResumeState;
  }): Promise<void> | void;
  abortThread?(input: {
    principal: RequestPrincipal;
    thread: AgentThreadSummary;
    clientRequestId: string;
    /** Automatic cleanup requires a stopped runtime, not merely an interrupt RPC acknowledgement. */
    requireRuntimeStop?: boolean;
    now: () => Date;
    nextEventId: () => string;
  }): Promise<AgentThreadEvent[]> | AgentThreadEvent[];
  submitApproval?(input: {
    resumeState?: CodingAgentProviderResumeState;
    principal: RequestPrincipal;
    thread: AgentThreadSummary;
    approvalId: string;
    request: ApprovalDecisionRequest;
    now: () => Date;
    nextEventId: () => string;
  }): Promise<AgentThreadEvent[]> | AgentThreadEvent[];
  submitInput?(input: {
    resumeState?: CodingAgentProviderResumeState;
    principal: RequestPrincipal;
    thread: AgentThreadSummary;
    inputRequestId: string;
    request: UserInputAnswerRequest;
    now: () => Date;
    nextEventId: () => string;
  }): Promise<AgentThreadEvent[]> | AgentThreadEvent[];
  /** Internal OS acknowledgement; no user answer or permission is implied. */
  deferInput?(input: { principal: RequestPrincipal; thread: AgentThreadSummary; inputRequestId: string }): Promise<void> | void;
}

export function parseCodingAgentProviderEvents(
  events: AgentThreadEvent[],
  threadId: string,
): AgentThreadEvent[] {
  const parsed = z.array(AgentThreadEventSchema).max(MAX_PROVIDER_EVENTS).parse(events);
  if (parsed.some((event) => event.threadId !== threadId)) {
    throw new Error("Provider emitted event for another thread");
  }
  if (parsed.some((event) => event.type === "user.message")) {
    throw new Error("Provider cannot emit user messages");
  }
  return parsed;
}

function providerMayEmit(event: AgentThreadEvent): boolean {
  switch (event.type) {
    case "approval.resolved":
      // Native expiry/turn shutdown can withdraw a request, never grant consent.
      // Other decisions remain reserved for the authenticated approval route.
      return event.decision === "cancel";
    case "thread.status":
    case "assistant.text.delta":
    case "assistant.text.completed":
    case "assistant.attachment":
    case "subagent.activity":
    case "tool.started":
    case "tool.output":
    case "tool.completed":
    case "approval.requested":
    case "user_input.requested":
    case "user_input.answered":
    case "file.changed":
    case "review.ready":
    case "thread.error":
    case "thread.completed":
      return true;
    default:
      return false;
  }
}

export function parseCodingAgentProviderEventBatch(
  batch: CodingAgentProviderEventBatch,
  threadId: string,
): CodingAgentProviderEventBatch {
  const parsed = CodingAgentProviderEventBatchSchema.parse(batch);
  const events = parseCodingAgentProviderEvents(parsed.events, threadId);
  if (events.some((event) => !providerMayEmit(event))) {
    throw new Error("Provider emitted reserved lifecycle event");
  }
  return { ...parsed, events };
}

export function parseCodingAgentProviderRunResult(
  result: AgentThreadEvent[] | CodingAgentProviderRunResult,
  threadId: string,
): CodingAgentProviderRunResult {
  const parsed = Array.isArray(result)
    ? CodingAgentProviderRunResultSchema.parse({ events: result })
    : CodingAgentProviderRunResultSchema.parse(result);
  return {
    ...parsed,
    events: parseCodingAgentProviderEvents(parsed.events, threadId),
  };
}
