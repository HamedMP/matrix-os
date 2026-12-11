import { BotSetupQuestionSchema, BotProposalActivitySchema, BotConnectionRequestedSchema, ChatRunContextSchema } from "@matrix-os/contracts";
import { BrowserApprovalLifecycleSchema, BrowserGrantViewSchema } from "@matrix-os/contracts";
import { PlaintextToolPreviewSchema } from "./plaintext-tool-preview.js";
import {
  UserInputQuestionListSchema,
  AgentAttachmentSchema,
  ProtectedToolOutputSchema,
  type CanonicalSubmitChatInputRequest,
  CanonicalChatAgentActivityPayloadSchema,
  CanonicalChatApprovalDecisionSchema,
  CanonicalChatMessagePartSchema,
  CanonicalChatModelSelectionSchema,
  CanonicalChatSafeErrorSchema,
  CanonicalOwnerScopeSchema,
  CanonicalChatRunIdSchema,
  CreateAgentThreadRequestSchema,
  CreateAgentTurnRequestSchema,
  type CanonicalChatMessagePart,
  type CanonicalChatApprovalDecision,
  type CanonicalChatModelSelection,
  type CanonicalChatSafeError,
  type CanonicalOwnerScope,
  type CanonicalProviderDriverKind,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { AiTokenUsageSchema } from "../ai-analytics.js";
import { SealedAssistantCredentialSchema } from "./assistant-credential-crypto.js";

const SafeProviderRefSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
/**
 * When the provider says this step happened, for providers that report steps after the fact (OpenCode sends
 * a finished tool's start and end together). Ingestion only: Chat dates the activity by it, bounded to the
 * run, and never stores the field.
 */
const ObservedAtSchema = z.iso.datetime().optional();
/** Window and reset exactly as the harness reported them; `resetsAt` is null unless parsed exactly. */
export const ChatAccountLimitSchema = z.object({
  window: z.enum(["5h", "week", "unknown"]),
  resetsAt: z.iso.datetime().nullable(),
}).strict();
export type ChatAccountLimit = z.infer<typeof ChatAccountLimitSchema>;

export const CanonicalProviderRunEventSchema = z.discriminatedUnion("type", [
  BotProposalActivitySchema.extend({ type: z.literal("bot.draft.proposed") }).strict(),
  BotSetupQuestionSchema.extend({ type: z.literal("bot.setup.question") }).strict(),
  BotConnectionRequestedSchema.extend({ type: z.literal("bot.connection.requested") }).strict(),
  z.object({
    type: z.literal("assistant.delta"),
    messageId: SafeProviderRefSchema.optional(),
    delta: z.string().min(1).max(4_000),
    /** Internal, encrypted sidecar only. Never forward through Chat detail/SSE. */
    credentials: z.array(SealedAssistantCredentialSchema).max(16).optional(),
  }).strict(),
  z.object({
    type: z.literal("assistant.attachment"),
    attachment: AgentAttachmentSchema,
  }).strict(),
  CanonicalChatAgentActivityPayloadSchema.safeExtend({
    type: z.literal("agent.activity"),
    // Ingestion remains coarse; complete owner commands arrive encrypted.
    preview: PlaintextToolPreviewSchema,
    observedAt: ObservedAtSchema,
  }).strict(),
  z.object({
    type: z.literal("tool.progress"),
    toolCallId: SafeProviderRefSchema,
    label: z.string().trim().min(1).max(240),
    status: z.enum(["queued", "running", "completed", "failed", "cancelled"]),
    observedAt: ObservedAtSchema,
  }).strict(),
  z.object({
    type: z.literal("tool.output"),
    toolCallId: SafeProviderRefSchema,
    text: z.string().max(4_000),
    protectedOutput: ProtectedToolOutputSchema.optional(),
    truncated: z.boolean(),
    observedAt: ObservedAtSchema,
  }).strict(),
  z.object({
    type: z.literal("terminal.bound"),
    terminalSessionId: SafeProviderRefSchema,
    terminalSessionCreatedAt: z.iso.datetime(),
  }).strict(),
  z.object({
    type: z.literal("review.ready"),
    reviewId: SafeProviderRefSchema,
    summary: z.object({
      changedFileCount: z.number().int().min(0).max(10_000),
      additions: z.number().int().min(0).max(1_000_000),
      deletions: z.number().int().min(0).max(1_000_000),
      partial: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    type: z.literal("resource.changed"),
    resourceId: SafeProviderRefSchema,
    resourceKind: z.enum(["file", "folder", "project", "task", "app", "terminal_session"]),
    changeKind: z.enum(["created", "updated", "deleted", "renamed"]),
  }).strict(),
  z.object({
    type: z.literal("approval.requested"),
    approvalId: SafeProviderRefSchema,
    title: z.string().trim().min(1).max(160),
    risk: z.enum(["low", "medium", "high"]),
    safeDescription: z.string().min(1).max(4_000).optional(),
    allowedDecisions: z.array(CanonicalChatApprovalDecisionSchema).min(1).max(4),
    actionDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    browserApproval: BrowserApprovalLifecycleSchema.optional(),
  }).strict(),
  z.object({
    type: z.literal("approval.resolved"),
    approvalId: SafeProviderRefSchema,
    decision: CanonicalChatApprovalDecisionSchema,
    browserApproval: BrowserApprovalLifecycleSchema.optional(),
    browserGrant: BrowserGrantViewSchema.optional(),
    reason: z.enum(["expired"]).optional(),
  }).strict(),
  z.object({
    type: z.literal("input.requested"),
    requestId: SafeProviderRefSchema,
    title: z.string().trim().min(1).max(160),
    questions: UserInputQuestionListSchema.optional(),
    safeDescription: z.string().trim().min(1).max(600).optional(),
    expiresAt: z.iso.datetime().optional(),
    asynchronous: z.boolean().optional(),
  }).strict(),
  z.object({ type: z.literal("input.resolved"), requestId: SafeProviderRefSchema, reason: z.enum(["answered", "cancelled", "expired"]).optional() }).strict(),
  z.object({ type: z.literal("state.updated"), state: z.unknown() }).strict(),
  z.object({
    type: z.literal("run.completed"),
    outcome: z.enum(["completed", "failed", "aborted"]),
    error: CanonicalChatSafeErrorSchema.optional(),
    provider: SafeProviderRefSchema.optional(),
    tokenUsage: AiTokenUsageSchema.optional(),
    /** Internal only: the harness attested this failed Run stopped at an account usage limit. */
    accountLimit: ChatAccountLimitSchema.optional(),
  }).strict(),
]);

export const RecoveredControlActivitySchema = z.union([
  CanonicalProviderRunEventSchema,
  z.object({ type: z.literal("input.resolved"), requestId: SafeProviderRefSchema }).strict(),
]).transform((event, ctx) => {
  if (event.type === "approval.requested" || event.type === "approval.resolved" || event.type === "input.requested" || event.type === "input.resolved") return event;
  ctx.addIssue({ code: "custom", message: "Unsupported recovery control" });
  return z.NEVER;
});
export type RecoveredControlActivity = z.infer<typeof RecoveredControlActivitySchema>;

export type CanonicalProviderRunEvent = z.infer<typeof CanonicalProviderRunEventSchema>;

/** Host-admitted native occurrence; never accepted from public Chat request bodies. */
export interface NativeScheduledPhaseIdentity {
  sourceRunId: string;
  sessionId: string;
  promptId: string;
}

export interface CanonicalProviderRunInput<State = unknown> {
  owner: CanonicalOwnerScope;
  chatId: string;
  turnId: string;
  runId: string;
  /** Gateway-persisted admission context; model prompt text never grants tool authority. */
  context?: import("@matrix-os/contracts").ChatRunContext;
  prompt: string;
  parts: CanonicalChatMessagePart[];
  /**
   * Run-only context (spec 2783 D3), present only for an adapter that declares `transientContext`. Give it to the
   * model for this run; never write it to a transcript, thread store, resume state, log or activity.
   */
  ephemeralContext?: readonly { source: string; text: string }[];
  selection: CanonicalChatModelSelection;
  interactionMode: string;
  permissionMode: string;
  executionRoot?: string;
  /** Persisted collaboration admission, never inferred from model text. */
  sharedScopeId?: string;
  projectSlug?: string;
  worktreeId?: string;
  resumeState?: State;
  /** Unique native admission identity for a continuation of the same canonical Run. */
  continuationId?: string;
  /** An already-held native prompt. The adapter must not submit it again. */
  nativeScheduled?: NativeScheduledPhaseIdentity;
  /** Lazily read the owner-scoped canonical prefix before closing a protected session for Steer. */
  prepareSteeringContext?: () => Promise<import("@matrix-os/contracts").ChatRunContext>;
  signal: AbortSignal;
  /** Generator return() errors can be masked by a consumer throw; report unresolved cleanup explicitly. */
  onCleanupUnconfirmed?: () => void;
  /** Clear unresolved cleanup only after this exact owned execution has exited. */
  onCleanupConfirmed?: () => void;
}

/** An exact persisted Run needs reconciliation before projection can terminalize it. */
export class CanonicalProviderRunRecoveryPendingError extends Error {
  constructor(readonly safeError: CanonicalChatSafeError) {
    super(safeError.safeMessage);
    this.name = "CanonicalProviderRunRecoveryPendingError";
  }
}

export type ChatResumeSettings = Pick<CanonicalProviderRunInput, "selection" | "interactionMode" | "permissionMode" | "context">;

export interface CanonicalChatProviderAdapter<State = unknown> {
  readonly driverKind: CanonicalProviderDriverKind;
  readonly stateSchemaVersion: number;
  /** Native execution survives a gateway restart; detach only after identity is durable. */
  readonly detachOnShutdown?: boolean;
  /**
   * The adapter has a model input channel that is written to no transcript or resume history, and uses it for
   * `ephemeralContext`. Without it the Chat neither reads nor sends run-only context. No shipped harness has one yet.
   */
  readonly transientContext?: boolean;
  parseState(value: unknown): State;
  serializeState(value: State): unknown;
  /** Some checkpoints can continue only on a live, owned provider process. */
  selectResumeCheckpoint?(input: { owner: CanonicalOwnerScope; chatId: string; state: State;
    settings: ChatResumeSettings; previousSettings: ChatResumeSettings }): State | undefined;
  /** Read-only admission guard for adapters whose execution can outlive projection. */
  isBackingRunActive?(input: { owner: CanonicalOwnerScope; state: State; signal: AbortSignal }): Promise<boolean>;
  /** A failed or timed-out recovery cannot safely establish this Run's outcome. */
  readonly recoveryFailureMode?: "pending";
  /** Recovery of this exact Run never starts or resubmits work. */
  recover?(input: {
    owner: CanonicalOwnerScope;
    runId: string;
    state: State;
    signal: AbortSignal;
  }): Promise<{
    outcome: "completed" | "failed" | "aborted" | "pending";
    messages: Array<{ messageId?: string; text: string }>;
    activities?: RecoveredControlActivity[];
  } | null>;
  start(input: CanonicalProviderRunInput<State>): AsyncIterable<CanonicalProviderRunEvent>;
  resume?(input: CanonicalProviderRunInput<State> & { resumeState: State }): AsyncIterable<CanonicalProviderRunEvent>;
  cancel?(input: { owner: CanonicalOwnerScope; chatId: string; runId: string; state?: State }): Promise<void>;
  steer?(input: {
    owner: CanonicalOwnerScope;
    chatId: string;
    runId: string;
    turnId: string;
    clientRequestId: string;
    prompt: string;
    parts: CanonicalChatMessagePart[];
    state?: State;
  }): Promise<void>;
  /** Deliver a deferred, validated answer into a still-active native phase.
   * Released phase uses ChatSteerNotDeliveredError; other definite non-delivery
   * uses ChatInputNotDeliveredError. Uncertain delivery must not replay.
   */
  submitDeferredInput?: CanonicalChatProviderAdapter<State>["steer"];
  submitInput?(input: CanonicalSubmitChatInputRequest & { owner: CanonicalOwnerScope; chatId: string; runId: string; requestId: string; state?: State }): Promise<void | "queued">;
  /** Internal acknowledgement only: the user has NOT answered or authorized anything. */
  deferInput?(input: { owner: CanonicalOwnerScope; chatId: string; runId: string; requestId: string }): Promise<void>;
  /** Server-only file identity from an exact, still-pending approval. */
  readPendingApprovalFile?(input: { owner: CanonicalOwnerScope; chatId: string; runId: string; approvalId: string }): string | undefined;
  submitApproval?(input: {
    owner: CanonicalOwnerScope;
    chatId: string;
    runId: string;
    approvalId: string;
    decision: CanonicalChatApprovalDecision;
    clientRequestId: string;
    platformApprovalProof?: string;
    actionDigest?: string;
    state?: State;
  }): Promise<void>;
}

const CanonicalProviderRunPromptSchema = z.string().min(1).max(96 * 1024);

export function fitsCanonicalProviderPrompt(prompt: string, driver: CanonicalProviderDriverKind): boolean {
  if (driver === "codex" || driver === "pi" || driver === "opencode") {
    // A resumed coding thread can fall back to opening a new one.
    return CreateAgentThreadRequestSchema.shape.prompt.safeParse(prompt).success
      && CreateAgentTurnRequestSchema.shape.message.safeParse(prompt).success;
  }
  return CanonicalProviderRunPromptSchema.safeParse(prompt).success;
}

export function parseCanonicalProviderRunInput<State>(
  input: CanonicalProviderRunInput<State>,
): CanonicalProviderRunInput<State> {
  if (input.nativeScheduled) z.object({ sourceRunId: CanonicalChatRunIdSchema,
    sessionId: z.string().min(1).max(512).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/), promptId: z.uuid() }).strict().parse(input.nativeScheduled);
  CanonicalOwnerScopeSchema.parse(input.owner);
  if (input.context) ChatRunContextSchema.parse(input.context);
  CanonicalChatModelSelectionSchema.parse(input.selection);
  z.array(CanonicalChatMessagePartSchema).min(1).max(64).parse(input.parts);
  CanonicalProviderRunPromptSchema.parse(input.prompt);
  return input;
}

export class CanonicalChatProviderRegistry {
  private readonly adapters = new Map<CanonicalProviderDriverKind, CanonicalChatProviderAdapter>();

  constructor(adapters: readonly CanonicalChatProviderAdapter[]) {
    if (adapters.length > 20) throw new RangeError("Too many canonical Chat Provider adapters");
    for (const adapter of adapters) {
      if (this.adapters.has(adapter.driverKind)) {
        throw new Error("Duplicate canonical Chat Provider adapter");
      }
      this.adapters.set(adapter.driverKind, adapter);
    }
  }

  get(driverKind: CanonicalProviderDriverKind): CanonicalChatProviderAdapter | undefined {
    return this.adapters.get(driverKind);
  }
}

export function providerFailure(error: CanonicalChatSafeError): CanonicalProviderRunEvent {
  return CanonicalProviderRunEventSchema.parse({ type: "run.completed", outcome: "failed", error });
}
