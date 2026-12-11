import { createChatFollowUpEventFilter } from "./chat-follow-up-events.js";
import type { ChatProviderPromptOverride } from "./chat-follow-up-prompt.js";
import { assertRoutineDirectAdmission, ROUTINE_DIRECT_DISPATCH } from "./routine-direct-admission.js";
import { isRoutineDirectChatId } from "../bots/routine-direct-chat-identity.js";
import { admitNativeScheduledPhase, parseNativeScheduledPhaseRequest, type NativeScheduledPhaseRequest } from "./native-scheduled-admission.js";
import type { RoutineCliActionController } from "../bots/routine-action-controller.js";
import { registerBrowserApprovalRun } from "./browser-approval-registration.js";
import { settleSteerCallbackFailure } from "./steering-delivery.js";
import type { BrowserApprovalControl } from "./browser-approval-control.js";
import { submitCanonicalApproval, type ApprovalProvenance } from "./approval-submission.js";
import { QueuedChatRecovery } from "./queue-recovery.js";
import { QueuedChatDispatchHolds } from "./queue-dispatch-holds.js";
import { BotEntryError } from "../bots/custom-direct-chat.js";
import type { ExecutionAdmissionFence } from "../execution-admission-fence.js";
import { contextForChatSession, SESSION_HISTORY_MESSAGE_LIMIT, withChatSessionHistory } from "./session-history.js";
import { admitCanonicalRetry } from "./retry-admission.js";
import { createOrderedRunControls } from "./ordered-run-controls.js";
import { admitCanonicalTurn } from "./turn-admission.js";
import { supportsProjectSetupInterviewProvider } from "./project-setup-interview-context.js";
import { chatContextMessages, chatContextRequestHash, chatDispatchContext, contextPrompt, type ChatAgentContext } from "./agent-context.js";
import type { GoogleModelHistoryReader } from "../google-data/runtime/model-history-reader.js";
import { assertChatContinuation, type ChatContinuationControl } from './continuation-admission.js';
import { promptFor } from "./orchestration-input.js";
import { submitCanonicalInput } from "./input-control.js";
import { type CanonicalSubmitChatInputRequest, type CanonicalChatInputSubmissionResponse } from "@matrix-os/contracts";
import { BackgroundProjectionDetached, recoverBackgroundRunControl } from "./background-run-control.js";
import { activityPersistenceId } from "./activity-persistence.js";
import { randomUUID } from "node:crypto";
import { chatSendTimingsEnabled, createChatDispatchTimer } from "./send-timing.js";
import { assistantMessageId } from "./assistant-credential-crypto.js";
import { createBoundedAssistantPreview } from "./bounded-assistant-preview.js";
import { createMatrixAssistantOutput } from "./matrix-assistant-output.js";
import {
  chatMessageContentParts,
  CanonicalChatRunActivitySchema,
  CanonicalChatRunSteeringResponseSchema,
  CanonicalQueueChatTurnRequestSchema,
  CanonicalSteerChatRunRequestSchema,
  CanonicalSteerQueuedChatTurnRequestSchema,
  CanonicalSubmitChatApprovalRequestSchema,
  type CanonicalChatMessage,
  type CanonicalChatRun,
  type CanonicalChatRunActivity,
  type CanonicalChatRunAdmissionResponse,
  type CanonicalChatQueueAdmissionResponse,
  type CanonicalChatRunCancellationResponse,
  type CanonicalChatRunSteeringResponse,
  type CanonicalChatTurnAdmissionResponse,
  type CanonicalCreateChatTurnRequest,
  type CanonicalQueueChatTurnRequest,
  type CanonicalRetryChatTurnRequest,
  type CanonicalSubmitChatApprovalRequest,
  type CanonicalSteerChatRunRequest,
  type CanonicalSteerQueuedChatTurnRequest,
  type CanonicalChatApprovalSubmissionResponse,
} from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import type { AiGenerationInput } from "../ai-analytics.js";
import type {
  ChatExecutionRootProvenance,
  ChatExecutionRootResolver,
  ResolvedChatExecutionRoot,
} from "./execution-root.js";
import {
  type ChatProviderCatalogService,
} from "./provider-catalog.js";
import {
  CanonicalProviderRunEventSchema,
  CanonicalProviderRunRecoveryPendingError,
  type CanonicalChatProviderAdapter,
  type CanonicalProviderRunEvent,
  type CanonicalProviderRunInput,
  type NativeScheduledPhaseIdentity,
  CanonicalChatProviderRegistry,
  fitsCanonicalProviderPrompt,
} from "./provider-adapter.js";
import {
  ChatConflictError,
  ChatNotFoundError,
  ChatRunNotActiveError,
  type ChatRepository,
} from "./repository.js";
import type { ChatOwner } from "./records.js";
import {
  CanonicalQueueAdmissionError,
  enqueueCanonicalQueuedTurn,
} from "./queue-admission.js";
import { reconcileOwnerChatRuns, type ConfirmSharedRuntimeStopped } from "./active-run-recovery.js";
import { hasStoppingChatExecution } from "./dispatch-ownership.js";
import { loadChatResumeCheckpoint } from "./resume-checkpoint.js";
import { boundedOperation } from "../bounded-operation.js";
import { CHAT_RUN_CLEANUP_UNCONFIRMED_MESSAGE, diagnoseChatRunFailure, type ChatRunFailureDiagnostic } from "./failure-diagnostic.js";
import {
  CanonicalChatOrchestrationError,
  canonicalChatSafeError as safeError,
  mapRepositoryError,
} from "./orchestration-errors.js";
import {
  SharedChatCancellation, SharedChatExecutionCoordinator,
  type SharedChatExecutionCoordinatorOptions,
} from "./shared-execution-coordinator.js";
import { recordSharedBotHostedLaunch } from "../collaboration/shared-bot-hosted-launch.js";

const MAX_ACTIVE_RUNS_GLOBAL = 64;
const STEER_FINALIZE_ATTEMPTS = 2;

export { CanonicalChatOrchestrationError, mapRepositoryError } from "./orchestration-errors.js";
interface ActiveRun {
  admissionKey?: string;
  controller: AbortController;
  adapter: CanonicalChatProviderAdapter;
  owner: ChatOwner;
  chatId: string;
  runId: string;
  instanceId: string;
  sharedScopeId?: string;
  completion: Promise<void>;
}

function id(prefix: "cturn_" | "run_" | "msg_" | "activity_" | "steer_"): string {
  return `${prefix}${randomUUID().replaceAll("-", "")}`;
}

function analyticsProvider(model: string, driverKind: CanonicalChatRun["driverKind"]): string {
  const qualified = /^([a-z0-9_-]+)[:/]/i.exec(model)?.[1]?.toLowerCase();
  if (qualified === "openai-codex") return "openai";
  if (qualified) return qualified;
  if (driverKind === "codex") return "openai";
  if (driverKind === "claude_code" || driverKind === "kernel") return "anthropic";
  return "unknown";
}

async function finalizeAcceptedSteer<T>(operation: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= STEER_FINALIZE_ATTEMPTS; attempt += 1) {
    try {
      return await operation();
    } catch (error: unknown) {
      if (error instanceof ChatNotFoundError
        || error instanceof ChatRunNotActiveError
        || error instanceof ChatConflictError) {
        throw error;
      }
      lastError = error;
      if (attempt < STEER_FINALIZE_ATTEMPTS) {
        console.warn(
          "[chat/orchestrator] Steering finalization failed; retrying:",
          error instanceof Error ? error.name : "UnknownError",
        );
      }
    }
  }
  throw lastError;
}

function mapSteerFinalizationError(error: unknown): never {
  if (error instanceof ChatNotFoundError
    || error instanceof ChatRunNotActiveError
    || error instanceof ChatConflictError) {
    return mapRepositoryError(error);
  }
  console.warn(
    "[chat/orchestrator] Accepted steering could not be finalized:",
    error instanceof Error ? error.name : "UnknownError",
  );
  throw new CanonicalChatOrchestrationError(
    safeError("run_unavailable", "The steering request is still resolving. Try again.", true, ["retry"]),
    503,
  );
}

/** A provider-observed step time, pinned inside the run (its start .. now) so a skewed provider clock cannot reorder Chat. */
function boundedObservedAt(observedAt: string, runStartedAt: string, now: (() => Date) | undefined): string {
  const nowMs = (now ?? (() => new Date()))().getTime();
  const observed = Date.parse(observedAt);
  return new Date(Math.min(nowMs, Math.max(Date.parse(runStartedAt), observed))).toISOString();
}

export class CanonicalChatOrchestrator {
  private readonly active = new Map<string, ActiveRun>();
  // A dispatch still owns database work while its finalizer prepares the next queued run,
  // even after it leaves the active-control registry. Track that entire lifecycle in constant space.
  private dispatchesInFlight = 0;
  private dispatchDrain: Promise<void> = Promise.resolve();
  private resolveDispatchDrain: (() => void) | undefined;
  private readonly pendingDispatch = new Set<string>();
  private readonly reservedDispatch = new Set<string>();
  private readonly queueDispatches = new Map<string, { resume: boolean }>();
  private readonly queueDispatchHolds = new QueuedChatDispatchHolds();
  private readonly reconciliation = new Map<string, Promise<number>>();
  private readonly shutdownDrainMs: number;
  private readonly sharedExecution: SharedChatExecutionCoordinator;
  private readonly queuedRecovery = new QueuedChatRecovery();
  private closing = false;
  private readonly orderedControls = createOrderedRunControls();

  constructor(private readonly options: {
    executionAdmissionFence?: ExecutionAdmissionFence;
    repository: Pick<ChatRepository,
      | "getDetailPage"
      | "get"
      | "admitTurn"
      | "findTurnAdmission"
      | "findRetryAdmission"
      | "enqueueQueuedTurn"
      | "findQueuedAdmission"
      | "claimNextQueuedTurn"
      | "listQueuedChatIds"
      | "beginSteer"
      | "acceptSteer"
      | "failSteer"
      | "beginQueuedTurnSteer"
      | "acceptQueuedTurnSteer"
      | "failQueuedTurnSteer"
      | "markRunRunning"
      | "kysely"
      | "appendRunActivities"
      | "appendAssistantDelta"
      | "appendAssistantAttachment"
      | "updateAdapterState"
      | "finishRun"
      | "getAdapterState"
      | "getInputState"
      | "reopenInputSubmission"
      | "getPendingApproval"
      | "getLatestAdapterStateForChat"
      | "bindResumeCheckpoint"
      | "hasRetryRequest"
      | "getTurnRunContext"
      | "admitRetry"
      | "listActiveRunContexts"
    > & Partial<Pick<ChatRepository, "getNativeScheduledSource" | "admitNativeScheduledTurn" | "getExecutionDefault" | "prepareFirstTurn">>;
    catalog: Pick<ChatProviderCatalogService, "getCatalog">;
    adapters: CanonicalChatProviderRegistry;
    browserApprovals?: BrowserApprovalControl;
    routineActions?: Pick<RoutineCliActionController, "submitChat">;
    beforeRoutineCreationAdmission?: import("./turn-admission.js").TurnAdmissionOptions["beforeRoutineCreationAdmission"];
    executionRoots?: ChatExecutionRootResolver;
    agentContext?: ChatAgentContext;
    ephemeralContext?: Pick<import("./chat-seams.js").ChatEphemeralContextPort, "forRun">;
    modelHistory?: GoogleModelHistoryReader;
    runAccounts?: import("./turn-admission.js").TurnAdmissionOptions["runAccounts"];
    runtimeSlot?: string;
    accountLimits?: import("./account-limit-signal.js").ChatAccountLimitSink;
    collaborationGuard?: {
      assertPersonalExecutionAllowed(owner: ChatOwner, chatId: string): Promise<void>;
    };
    confirmSharedRuntimeStopped?: ConfirmSharedRuntimeStopped;
    onAiGeneration?: (input: AiGenerationInput) => void;
    onSharedEvent?: (scopeId: string) => Promise<void>;
    beforePreviewDispatch?: (input: { actorId: string; chatId: string; turnId: string; runId: string;
      clientRequestId: string; body: CanonicalCreateChatTurnRequest; proof: string }) => Promise<void | (() => void)>;
    beforeRoutineFullAccessDispatch?: import("./turn-admission.js").TurnAdmissionOptions["beforeRoutineFullAccessDispatch"];
    sharedExecutionCoordinatorFactory?: (
      options: SharedChatExecutionCoordinatorOptions,
    ) => SharedChatExecutionCoordinator;
    now?: () => Date;
    shutdownDrainMs?: number;
  }) {
    this.steerRun = this.orderedControls.wrap(this.steerRun.bind(this));
    this.steerQueuedTurn = this.orderedControls.wrap(this.steerQueuedTurn.bind(this));
    this.submitInput = this.orderedControls.wrap(this.submitInput.bind(this));
    this.shutdownDrainMs = options.shutdownDrainMs ?? 10_000;
    if (!Number.isInteger(this.shutdownDrainMs) || this.shutdownDrainMs < 1 || this.shutdownDrainMs > 60_000) {
      throw new RangeError("Invalid canonical Chat shutdown drain timeout");
    }
    const coordinatorOptions: SharedChatExecutionCoordinatorOptions = {
      repository: options.repository,
      isClosing: () => this.closing,
      atCapacity: () => this.atCapacity(),
      reserveDispatchSlot: runId => this.reserveDispatchSlot(runId),
      releaseDispatchSlot: runId => { this.reservedDispatch.delete(runId); },
      hasActiveRun: (owner, chatId) => [...this.active.values()].some((entry) => (
        entry.chatId === chatId && entry.owner.type === owner.type
        && entry.owner.ownerId === owner.ownerId
      )),
      getActiveRun: (runId) => this.active.get(runId),
      startDispatch: ({ owner, message, run, adapter, scopeId, onComplete }) => {
        this.startDispatch(
          owner,
          message,
          run,
          adapter,
          undefined,
          undefined,
          undefined,
          undefined,
          scopeId,
          onComplete,
        );
      },
      runUnavailableError: () => new CanonicalChatOrchestrationError(
        safeError("capability_mismatch", "This shared Run is no longer active."),
        409,
      ),
      ...(options.confirmSharedRuntimeStopped ? { confirmSharedRuntimeStopped: options.confirmSharedRuntimeStopped } : {}),
      ...(options.onSharedEvent ? { onSharedEvent: options.onSharedEvent } : {}),
      ...(options.now ? { now: options.now } : {}),
    };
    this.sharedExecution = options.sharedExecutionCoordinatorFactory?.(coordinatorOptions)
      ?? new SharedChatExecutionCoordinator(coordinatorOptions);
  }

  get activeCount(): number {
    return this.active.size;
  }

  /** Accepted admissions and claimed queue preparation have not registered active Runs yet. */
  get pendingCount(): number {
    return this.pendingDispatch.size + this.queueDispatches.size + this.sharedExecution.pendingCount;
  }

  get idleForRestart(): boolean {
    return this.activeCount === 0 && this.pendingCount === 0
      && this.reservedDispatch.size === 0 && this.dispatchesInFlight === 0;
  }

  private admissionBlocked(chatId?: string): boolean {
    const fence = this.options.executionAdmissionFence;
    return Boolean(fence && (chatId ? fence.isChatBlocked(chatId) : fence.blocked));
  }

  private atCapacity(reservedRunId?: string, chatId?: string): boolean {
    if (this.admissionBlocked(chatId)) return true;
    const ownReservation = reservedRunId && this.reservedDispatch.has(reservedRunId) ? 1 : 0;
    return this.active.size + this.reservedDispatch.size - ownReservation >= MAX_ACTIVE_RUNS_GLOBAL;
  }

  private assertOpen(chatId?: string): void {
    if (this.admissionBlocked(chatId)) {
      throw new CanonicalChatOrchestrationError(
        safeError("run_unavailable", "Chat execution is temporarily unavailable.", true, ["retry"]),
        503,
      );
    }
    if (this.closing) {
      throw new CanonicalChatOrchestrationError(
        safeError("run_unavailable", "Chat execution is shutting down.", true, ["retry"]),
        503,
      );
    }
  }

  private async assertPersonalExecutionAllowed(owner: ChatOwner, chatId: string): Promise<void> {
    if (!this.options.collaborationGuard) return;
    try {
      await this.options.collaborationGuard.assertPersonalExecutionAllowed(owner, chatId);
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "shared_execution_disabled")) throw error;
      throw new CanonicalChatOrchestrationError(
        safeError("capability_mismatch", "AI is unavailable while this shared Chat is in discussion-only mode."),
        409,
      );
    }
  }

  private reserveDispatchSlot(runId: string, chatId?: string): void {
    this.assertOpen(chatId);
    if (this.atCapacity(runId, chatId)) {
      throw new CanonicalChatOrchestrationError(
        safeError("run_unavailable", "Chat execution is temporarily busy.", true, ["retry"]),
        503,
      );
    }
    this.reservedDispatch.add(runId);
  }

  private reservePendingDispatch(runId: string, chatId?: string): void {
    this.reserveDispatchSlot(runId, chatId);
    this.pendingDispatch.add(runId);
  }

  private releasePendingDispatch(runId: string): void {
    this.pendingDispatch.delete(runId);
    this.reservedDispatch.delete(runId);
  }

  async admitTurn(
    principal: RequestPrincipal, owner: ChatOwner, chatId: string,
    inputValue: CanonicalCreateChatTurnRequest,
    provenance?: import("./turn-admission.js").CanonicalTurnProvenance,
  ): Promise<CanonicalChatTurnAdmissionResponse> {
    assertRoutineDirectAdmission(principal, owner, chatId, inputValue.clientRequestId, provenance?.[ROUTINE_DIRECT_DISPATCH]);
    return admitCanonicalTurn({
      ...this.options,
      assertOpen: () => this.assertOpen(chatId),
      assertPersonalExecutionAllowed: (scope, id) => this.assertPersonalExecutionAllowed(scope, id),
      reconcileActiveRuns: (scope) => this.reconcileActiveRuns(scope),
      reservePendingDispatch: (id) => this.reservePendingDispatch(id, chatId),
      releasePendingDispatch: (id) => this.releasePendingDispatch(id),
      atCapacity: (_owner, runId) => this.atCapacity(runId, chatId),
      hasStoppingExecution: (scope, id, admissionKey) => hasStoppingChatExecution(this.active.values(), scope, id, admissionKey),
      startDispatch: (...args) => this.startDispatch(...args),
    }, principal, owner, chatId, inputValue, provenance);
  }

  /** Host callback for one held native occurrence; not a public Chat admission route. */
  async admitNativeScheduledPhase(requestValue: NativeScheduledPhaseRequest): Promise<void> {
    const request = parseNativeScheduledPhaseRequest(requestValue);
    this.assertOpen(request.chatId);
    const origin = this.active.get(request.sourceRunId);
    if (origin && origin.owner.type === request.owner.type && origin.owner.ownerId === request.owner.ownerId
      && origin.chatId === request.chatId && origin.adapter.driverKind === "claude_code") {
      // A native result can precede its canonical commit. Await that exact dispatch only;
      // the due prompt is still held, so no inference or database mutation is replayed.
      await boundedOperation(() => origin.completion, 5_000, origin.controller.signal);
      this.assertOpen(request.chatId);
    }
    const repository = this.options.repository;
    if (!repository.getNativeScheduledSource || !repository.admitNativeScheduledTurn) {
      throw new CanonicalChatOrchestrationError(safeError("provider_unavailable", "Native scheduled execution is unavailable."), 503);
    }
    return admitNativeScheduledPhase({ ...this.options, repository: {
      getNativeScheduledSource: repository.getNativeScheduledSource.bind(repository),
      admitNativeScheduledTurn: repository.admitNativeScheduledTurn.bind(repository),
      findTurnAdmission: repository.findTurnAdmission.bind(repository), finishRun: repository.finishRun.bind(repository),
    }, assertOpen: () => this.assertOpen(request.chatId),
      assertPersonalExecutionAllowed: (owner, chatId) => this.assertPersonalExecutionAllowed(owner, chatId),
      atCapacity: (_owner, runId) => this.atCapacity(runId, request.chatId),
      hasStoppingExecution: (owner, chatId) => hasStoppingChatExecution(this.active.values(), owner, chatId),
      reservePendingDispatch: runId => this.reservePendingDispatch(runId, request.chatId),
      releasePendingDispatch: runId => this.releasePendingDispatch(runId),
      registerDispatch: (owner, message, run, adapter, root, state, identity) => {
        void this.startDispatch(owner, message, run, adapter, root, state, undefined, undefined, undefined, undefined, identity);
        return { registered: true };
      },
    }, request);
  }

  async enqueueQueuedTurn(
    principal: RequestPrincipal,
    owner: ChatOwner,
    chatId: string,
    inputValue: CanonicalQueueChatTurnRequest,
    provenance?: import("./turn-admission.js").CanonicalTurnProvenance,
  ): Promise<CanonicalChatQueueAdmissionResponse> {
    assertRoutineDirectAdmission(principal, owner, chatId, inputValue.clientRequestId, provenance?.[ROUTINE_DIRECT_DISPATCH]);
    this.assertOpen(chatId);
    await this.assertPersonalExecutionAllowed(owner, chatId);
    try {
      return await enqueueCanonicalQueuedTurn({
        principal,
        owner,
        chatId,
        input: CanonicalQueueChatTurnRequestSchema.parse(inputValue),
        repository: this.options.repository,
        agentContext: this.options.agentContext,
        beforeRoutineCreationAdmission: this.options.beforeRoutineCreationAdmission, provenance,
        modelHistory: this.options.modelHistory,
        catalog: this.options.catalog,
        adapters: this.options.adapters,
        ...(this.options.executionRoots ? { executionRoots: this.options.executionRoots } : {}),
        now: this.options.now ?? (() => new Date()),
      });
    } catch (error: unknown) {
      if (error instanceof CanonicalQueueAdmissionError) {
        throw new CanonicalChatOrchestrationError(error.safeError, error.status);
      }
      return mapRepositoryError(error);
    }
  }

  async retryTurn(principal: RequestPrincipal, owner: ChatOwner, chatId: string,
    turnId: string, inputValue: CanonicalRetryChatTurnRequest,
  ): Promise<CanonicalChatRunAdmissionResponse> {
    if (isRoutineDirectChatId(chatId)) return mapRepositoryError(new ChatNotFoundError(chatId));
    return admitCanonicalRetry({
      ...this.options,
      assertOpen: () => this.assertOpen(chatId),
      assertPersonalExecutionAllowed: (owner, chatId) => this.assertPersonalExecutionAllowed(owner, chatId),
      reconcileActiveRuns: (owner) => this.reconcileActiveRuns(owner),
      reservePendingDispatch: (runId) => this.reservePendingDispatch(runId, chatId),
      releasePendingDispatch: (runId) => this.releasePendingDispatch(runId),
      atCapacity: (_owner, runId) => this.atCapacity(runId, chatId),
      hasStoppingExecution: (owner, chatId, admissionKey) => hasStoppingChatExecution(this.active.values(), owner, chatId, admissionKey),
      startDispatch: (...args) => this.startDispatch(...args),
    }, principal, owner, chatId, turnId, inputValue);
  }

  private trackDispatch(): () => void {
    if (this.dispatchesInFlight === 0) {
      this.dispatchDrain = new Promise<void>(resolve => { this.resolveDispatchDrain = resolve; });
    }
    this.dispatchesInFlight += 1;
    return () => {
      this.dispatchesInFlight -= 1;
      if (this.dispatchesInFlight === 0) {
        const resolve = this.resolveDispatchDrain;
        this.resolveDispatchDrain = undefined;
        resolve?.();
      }
    };
  }

  private startDispatch(
    owner: ChatOwner,
    message: CanonicalChatMessage,
    run: CanonicalChatRun,
    adapter: CanonicalChatProviderAdapter,
    resolvedRoot?: ResolvedChatExecutionRoot,
    resumeState?: unknown,
    promptOverride?: ChatProviderPromptOverride,
    admissionKey?: string,
    sharedScopeId?: string,
    onComplete?: () => Promise<void>,
    nativeScheduled?: NativeScheduledPhaseIdentity,
  ): Promise<void> {
    this.assertOpen(run.chatId);
    this.reserveDispatchSlot(run.id, run.chatId);
    const finishDispatch = this.trackDispatch();
    const controller = new AbortController();
    const completion = this.dispatch(
      owner, message, run, adapter, controller, resolvedRoot, resumeState, promptOverride, sharedScopeId, nativeScheduled,
    )
      .catch((error: unknown) => {
        console.error("[chat/orchestrator] Run dispatch failed:", error instanceof Error ? error.name : "UnknownError");
      })
      .finally(async () => {
        try {
          this.active.delete(run.id);
          if (this.closing) return;
          try {
            if (onComplete) await onComplete();
            else await this.dispatchNextQueued(owner, run.chatId);
          } catch (error: unknown) {
            console.error(
              "[chat/orchestrator] Queued Run dispatch failed:",
              error instanceof Error ? error.name : "UnknownError",
            );
          }
        } finally {
          finishDispatch();
        }
      });
    this.active.set(run.id, {
      admissionKey,
      controller,
      adapter,
      owner,
      chatId: run.chatId,
      runId: run.id,
      instanceId: run.instanceId,
      ...(sharedScopeId ? { sharedScopeId } : {}),
      completion,
    });
    this.reservedDispatch.delete(run.id);
    return completion;
  }

  async dispatchNextSharedQueued(
    owner: ChatOwner,
    chatId: string,
    scopeId: string,
    createAdapter: Parameters<SharedChatExecutionCoordinator["dispatchNextQueued"]>[3],
  ): Promise<void> {
    this.assertOpen(chatId);
    await this.sharedExecution.dispatchNextQueued(owner, chatId, scopeId, createAdapter);
  }

  holdQueuedDispatch(owner: ChatOwner, chatId: string): (() => void) | undefined {
    if (this.closing) return undefined;
    const key = `${owner.type}:${owner.ownerId}:${chatId}`;
    return this.queueDispatchHolds.acquire(key, () => this.resumeQueuedDispatch(owner, chatId, key));
  }

  private resumeQueuedDispatch(owner: ChatOwner, chatId: string, key: string): void {
    if (this.closing) return;
    const pending = this.queueDispatches.get(key);
    if (pending) {
      // An in-flight claim may have observed the hold and still be returning from the repository.
      pending.resume = true;
      return;
    }
    const finishDispatch = this.trackDispatch();
    void this.dispatchNextQueued(owner, chatId).catch((error: unknown) => {
      console.error("[chat/orchestrator] Queued Run resumption failed:", error instanceof Error ? error.name : "UnknownError");
    }).finally(finishDispatch);
  }

  private async dispatchNextQueued(owner: ChatOwner, chatId: string): Promise<void> {
    const key = `${owner.type}:${owner.ownerId}:${chatId}`;
    const mayClaim = () => !this.closing && !this.queueDispatchHolds.has(key);
    if (!mayClaim() || this.atCapacity(undefined, chatId)) return;
    try {
      await this.assertPersonalExecutionAllowed(owner, chatId);
    } catch (error: unknown) {
      if (error instanceof CanonicalChatOrchestrationError) return;
      throw error;
    }
    for (const entry of this.active.values()) {
      if (entry.chatId === chatId && entry.owner.type === owner.type
        && entry.owner.ownerId === owner.ownerId) return;
    }
    if (!mayClaim() || this.queueDispatches.has(key) || this.queueDispatches.size >= MAX_ACTIVE_RUNS_GLOBAL) return;
    const dispatch = { resume: false };
    this.queueDispatches.set(key, dispatch);
    try {
      for (let offset = 0; offset < 20 && mayClaim() && !this.atCapacity(undefined, chatId); offset += 1) {
        const runId = id("run_");
        this.reserveDispatchSlot(runId, chatId);
        try {
          try {
            await this.options.agentContext?.revalidate(owner, chatId);
          } catch (error: unknown) {
            // An unsupported thread must not block this owner's unrelated Chats.
            if (error instanceof BotEntryError && error.code === "unavailable") return;
            throw error;
          }
          const timestamp = (this.options.now ?? (() => new Date()))().toISOString();
          const claimed = await this.options.repository.claimNextQueuedTurn(owner, {
            chatId,
            turnId: id("cturn_"),
            runId,
            messageId: id("msg_"),
            claimedAt: timestamp,
          }, undefined, mayClaim);
          if (!claimed) return;
          const adapter = this.options.adapters.get(claimed.run.driverKind);
          let resolvedRoot: ResolvedChatExecutionRoot | undefined;
          let resumeState: unknown;
          try {
            if (!adapter) throw new Error("Queued Provider adapter unavailable");
            if (claimed.run.executionRoot) {
              if (!this.options.executionRoots) throw new Error("Queued execution root resolver unavailable");
              resolvedRoot = await this.options.executionRoots.resolve(owner, claimed.run.executionRoot);
              if (resolvedRoot.fingerprint !== claimed.run.executionRootFingerprint) {
                throw new Error("Queued execution root provenance changed");
              }
            }
            const resume = claimed.run.context?.agent ? undefined : await loadChatResumeCheckpoint({
              ...claimed.run,
              repository: this.options.repository, owner, chatId, adapter,
              modelHistory: this.options.modelHistory,
              instanceId: claimed.run.instanceId,
              executionRootFingerprint: resolvedRoot?.fingerprint ?? null,
              mode: "follow_up",
            });
            // Claimed before the load: bind the session's private-memory provenance now, or start fresh if it was invalidated.
            resumeState = resume && await this.options.repository.bindResumeCheckpoint(owner,
              { chatId, runId: claimed.run.id, sourceRunId: resume.sourceRunId }) ? resume.state : undefined;
            this.startDispatch(
              owner,
              claimed.message,
              { ...claimed.run, context: contextForChatSession(claimed.run.context, resumeState) },
              adapter,
              resolvedRoot,
              resumeState,
            );
            return;
          } catch (error: unknown) {
            console.warn(
              "[chat/orchestrator] Queued Run preparation failed:",
              error instanceof Error ? error.name : "UnknownError",
            );
            await this.options.repository.finishRun(owner, {
              chatId,
              runId: claimed.run.id,
              outcome: "failed",
              completedAt: timestamp,
              diagnostic: diagnoseChatRunFailure(error, "preparation"),
            });
            continue;
          }
        } finally {
          this.reservedDispatch.delete(runId);
        }
      }
    } finally {
      this.queueDispatches.delete(key);
      if (dispatch.resume) this.resumeQueuedDispatch(owner, chatId, key);
    }
  }

  private dispatch(
    owner: ChatOwner,
    message: CanonicalChatMessage,
    run: CanonicalChatRun,
    adapter: CanonicalChatProviderAdapter,
    controller: AbortController,
    resolvedRoot?: ResolvedChatExecutionRoot,
    resumeState?: unknown,
    promptOverride?: ChatProviderPromptOverride,
    sharedScopeId?: string,
    nativeScheduled?: NativeScheduledPhaseIdentity,
  ): Promise<void> {
    const sendTiming = chatSendTimingsEnabled() ? createChatDispatchTimer(run.id, run.driverKind) : undefined;
    const go = () => this.dispatchRun(owner, message, run, adapter, controller, resolvedRoot, resumeState,
      promptOverride, sharedScopeId, nativeScheduled, sendTiming);
    // Sub-stages recorded deep in the launch path join this run via the timing context.
    return sendTiming ? sendTiming.run(go) : go();
  }

  private async dispatchRun(
    owner: ChatOwner,
    message: CanonicalChatMessage,
    run: CanonicalChatRun,
    adapter: CanonicalChatProviderAdapter,
    controller: AbortController,
    resolvedRoot?: ResolvedChatExecutionRoot,
    resumeState?: unknown,
    promptOverride?: ChatProviderPromptOverride,
    sharedScopeId?: string,
    nativeScheduled?: NativeScheduledPhaseIdentity,
    sendTiming?: ReturnType<typeof createChatDispatchTimer>,
  ): Promise<void> {
    const startedAt = (this.options.now ?? (() => new Date()))().toISOString();
    let cleanupUnconfirmed = false;
    let lastKnownState: unknown;
    let failureStage: ChatRunFailureDiagnostic["stage"] = "preparation";
    let browserRegistration: ReturnType<BrowserApprovalControl["registerRun"]> | undefined;
    try {
      if (run.context?.projectSetupDraft?.mode === "interview"
        && (!promptOverride || !supportsProjectSetupInterviewProvider(run.driverKind))) throw new Error("Project setup interview unavailable");
      if (!sharedScopeId) {
        await this.assertPersonalExecutionAllowed(owner, run.chatId);
        await this.options.agentContext?.revalidate(owner, run.chatId, run.context);
      }
      if (resolvedRoot && this.options.executionRoots) {
        const provenance: ChatExecutionRootProvenance = {
          ref: resolvedRoot.ref!,
          fingerprint: resolvedRoot.fingerprint,
        };
        resolvedRoot = await this.options.executionRoots.revalidate(owner, provenance);
      }
      const parts = chatMessageContentParts(message.parts);
      // Run-only context never joins the prompt, which harnesses keep; only a transient channel may carry it.
      const ephemeralContext = adapter.transientContext ? await this.options.ephemeralContext?.forRun(owner, run) : undefined;
      // Owner memories are read now, for this attempt only, and never stored on the run.
      const dispatchContext = (recordUsage: boolean) => chatDispatchContext(this.options.agentContext, owner, run,
        { shared: Boolean(sharedScopeId), requestHash: () => chatContextRequestHash({ ...run, parts }), recordUsage });
      const context = await dispatchContext(true);
      const preparePrompt = (prompt: string) => contextPrompt(prompt, context, { deferIntegrationGuidance: run.driverKind === "claude_code" });
      const candidate = typeof promptOverride === "object" ? preparePrompt(promptOverride.text) : undefined;
      const followUpFiltering = candidate !== undefined && fitsCanonicalProviderPrompt(candidate, adapter.driverKind);
      if (sharedScopeId) controller.signal.throwIfAborted();
      const groupBotScopeId = adapter.driverKind === "matrix_bot" ? sharedScopeId : undefined;
      await this.options.repository.markRunRunning(owner, {
        chatId: run.chatId, runId: run.id, startedAt, ...(followUpFiltering ? { followUpFiltering: true } : {}),
        ...(groupBotScopeId ? { trackSharedBotLaunch: true } : {}),
      });
      await this.persistActivities(owner, run, [{ type: "run.status", status: "running" }, {
        type: "turn.status",
        turnId: run.turnId,
        status: "running",
      }], startedAt);
      await this.sharedExecution.notify(sharedScopeId);

      const input: CanonicalProviderRunInput = {
        owner,
        chatId: run.chatId,
        turnId: run.turnId,
        runId: run.id,
        ...(context ? { context } : {}),
        prompt: followUpFiltering ? candidate
          : preparePrompt(typeof promptOverride === "string" ? promptOverride : promptFor(parts)),
        parts,
        ...(ephemeralContext?.length ? { ephemeralContext } : {}),
        selection: run.selection,
        interactionMode: run.interactionMode,
        permissionMode: run.permissionMode,
        ...(sharedScopeId ? { sharedScopeId } : {}),
        ...(groupBotScopeId ? { recordSharedBotHostedLaunch: observation => recordSharedBotHostedLaunch(
          this.options.repository.kysely, { owner, scopeId: groupBotScopeId, chatId: run.chatId, runId: run.id }, observation) } : {}),
        ...(resolvedRoot ? { executionRoot: resolvedRoot.primaryWorkspaceRoot } : {}),
        ...(resolvedRoot?.projectSlug ? { projectSlug: resolvedRoot.projectSlug } : {}),
        ...(resolvedRoot?.ref.kind === "worktree" ? { worktreeId: resolvedRoot.ref.worktreeId } : {}),
        ...(resumeState === undefined ? {} : { resumeState }),
        ...(nativeScheduled ? { nativeScheduled } : {}),
        ...(run.driverKind === "claude_code" && owner.type === "personal" && !sharedScopeId ? {
          prepareSteeringContext: async () => {
            const detail = await this.options.repository.getDetailPage(owner, run.chatId, { limit: SESSION_HISTORY_MESSAGE_LIMIT, modelHistory: true });
            if (!detail || detail.record.chat.lifecycle !== "active" || detail.record.chat.collaboration
              || detail.record.activeRun?.runId !== run.id || detail.record.activeRun.turnId !== run.turnId) throw new Error("Steering context unavailable");
            // Include the original admitted input and only committed steering from this Turn.
            const prior = chatContextMessages(detail.messages, detail.runs);
            const messages = [message, ...prior.filter(item => item.seq < message.seq
              || (item.seq > message.seq && item.turnId === run.turnId && item.role === "user" && item.state === "committed"))]
              .sort((left, right) => left.seq - right.seq);
            return withChatSessionHistory({ chatId: run.chatId, title: detail.record.chat.title,
              throughSeq: messages.at(-1)!.seq, messages, truncated: detail.nextBeforeSeq !== undefined,
              requestHash: run.context?.requestHash ?? chatContextRequestHash({ ...run, parts }), context: await dispatchContext(false) });
          },
        } : {}),
        signal: controller.signal,
        onCleanupUnconfirmed: () => { cleanupUnconfirmed = true; },
        onCleanupConfirmed: () => { cleanupUnconfirmed = false; },
      };
      if (input.context?.projectSetupDraft?.mode !== "interview") {
        browserRegistration = registerBrowserApprovalRun(this.options.browserApprovals, input, run.driverKind,
          async event => { await this.persistActivities(owner, run, [CanonicalProviderRunEventSchema.parse(event)]); });
      }
      const preview = run.driverKind === "matrix_pi" || run.driverKind === "matrix_bot"
        ? createMatrixAssistantOutput() : createBoundedAssistantPreview();
      let responseCharacterCount = 0;
      let terminal: Extract<CanonicalProviderRunEvent, { type: "run.completed" }> | undefined;
      failureStage = "provider";
      if (!sharedScopeId) await this.options.modelHistory?.assertRun({ owner, chatId: run.chatId, adapter, signal: controller.signal });
      if (run.context?.agent) await this.options.agentContext?.assertAgentHistoryAllowed(owner, run.chatId);
      sendTiming?.adapterStart();
      const followUp = followUpFiltering ? createChatFollowUpEventFilter(parts) : undefined;
      const providerEvents = resumeState !== undefined && adapter.resume
        ? adapter.resume({ ...input, resumeState })
        : adapter.start(input);
      for await (const rawEvent of followUp?.filter(providerEvents) ?? providerEvents) {
        failureStage = "projection";
        const event = CanonicalProviderRunEventSchema.parse(rawEvent);
        if (controller.signal.aborted && !(sharedScopeId && event.type === "state.updated")) {
          throw new Error("Provider emitted an event after cancellation");
        }
        sendTiming?.providerEvent();
        if (terminal) throw new Error("Provider emitted an event after completion");
        if (event.type === "state.updated") {
          const state = adapter.serializeState(adapter.parseState(event.state));
          lastKnownState = state;
          failureStage = "persistence";
          await this.options.repository.updateAdapterState(owner, {
            chatId: run.chatId,
            runId: run.id,
            driverKind: run.driverKind,
            instanceId: run.instanceId,
            schemaVersion: adapter.stateSchemaVersion,
            state,
          });
        } else if (event.type === "assistant.delta") {
          responseCharacterCount = Math.min(Number.MAX_SAFE_INTEGER, responseCharacterCount + event.delta.length);
          const retained = preview.append({ ...event, messageId: assistantMessageId(run.id, event.messageId) });
          if (!retained) { failureStage = "provider"; continue; }
          failureStage = "persistence";
          await this.options.repository.appendAssistantDelta(owner, {
            chatId: run.chatId,
            runId: run.id,
            ...retained,
            createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
          });
          await this.sharedExecution.notify(sharedScopeId);
          sendTiming?.displayableText();
        } else if (event.type === "assistant.attachment") {
          failureStage = "persistence";
          await this.options.repository.appendAssistantAttachment(owner, {
            chatId: run.chatId,
            runId: run.id,
            messageId: assistantMessageId(run.id),
            attachment: event.attachment,
            createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
          });
          await this.sharedExecution.notify(sharedScopeId);
        } else if (event.type === "run.completed") {
          terminal = event;
        } else {
          failureStage = "persistence";
          const { observedAt, ...activity } = event as typeof event & { observedAt?: string };
          await this.persistActivities(owner, run, [activity], observedAt === undefined ? undefined : boundedObservedAt(observedAt, startedAt, this.options.now));
          await this.sharedExecution.notify(sharedScopeId);
        }
        failureStage = "provider";
      }
      if (sharedScopeId && cleanupUnconfirmed) throw new Error("Shared execution cleanup unconfirmed");
      if (!terminal) throw new Error("Provider completed without a terminal event");
      const completedAt = (this.options.now ?? (() => new Date()))().toISOString();
      const terminalActivities: Array<Record<string, unknown>> = [
        ...(terminal.error ? [{ type: "run.error", error: terminal.error }] : []),
        { type: "run.status", status: terminal.outcome },
      ];
      failureStage = "persistence";
      try {
        await this.persistActivities(owner, run, terminalActivities, completedAt);
        await this.sharedExecution.notify(sharedScopeId);
      } catch (activityError: unknown) {
        if (!(activityError instanceof ChatConflictError)) throw activityError;
        console.warn(
          "[chat/orchestrator] Terminal Run activity exceeded the persisted limit; committing the terminal outcome:",
          activityError.name,
        );
      }
      const suggestion = terminal.outcome === "completed" ? followUp?.suggestion() : undefined;
      await this.options.repository.finishRun(owner, {
        chatId: run.chatId,
        runId: run.id,
        outcome: terminal.outcome,
        ...(suggestion ? { followUpSuggestion: { messageId: assistantMessageId(run.id, suggestion.messageId), text: suggestion.text } } : {}),
        ...(sharedScopeId && terminal.outcome !== "completed"
          ? { sharedRequestState: "interrupted" as const }
          : {}),
        completedAt,
      });
      await this.sharedExecution.notify(sharedScopeId);
      // The failed outcome is durable: the turn boundary at which a limit may be reported (5.5).
      if (terminal.outcome === "failed" && terminal.accountLimit && !sharedScopeId) {
        this.options.accountLimits?.runStopped({ owner, run, limit: terminal.accountLimit, observedAt: completedAt });
      }
      try {
        this.options.onAiGeneration?.({
          traceId: run.id,
          distinctId: owner.ownerId,
          provider: terminal.provider ?? analyticsProvider(run.selection.model, run.driverKind),
          harness: run.driverKind,
          model: run.selection.model,
          latencyMs: Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)),
          tokensIn: terminal.tokenUsage?.inputTokens,
          tokensOut: terminal.tokenUsage?.outputTokens,
          cachedInputTokens: terminal.tokenUsage?.cachedInputTokens,
          reasoningOutputTokens: terminal.tokenUsage?.reasoningOutputTokens,
          responseCharacterCount,
          productEvent: "gateway_chat_response_completed",
          ...(terminal.outcome === "failed" ? { error: new Error("CanonicalProviderRunError") } : {}),
        });
      } catch (analyticsError: unknown) {
        console.warn(
          "[chat/orchestrator] AI generation capture failed:",
          analyticsError instanceof Error ? analyticsError.name : "UnknownError",
        );
      }
    } catch (error: unknown) {
      if (error instanceof ChatRunNotActiveError) return;
      if (controller.signal.reason instanceof BackgroundProjectionDetached) return;
      if (error instanceof CanonicalProviderRunRecoveryPendingError) {
        await this.persistActivities(owner, run, [{ type: "run.error", error: error.safeError }]);
        return;
      }
      if (cleanupUnconfirmed) {
        controller.abort();
        console.warn("[chat/orchestrator] Execution cleanup unconfirmed", { runId: run.id });
        if (lastKnownState !== undefined) {
          try {
            await boundedOperation(() => this.options.repository.updateAdapterState(owner, {
              chatId: run.chatId, runId: run.id, driverKind: run.driverKind, instanceId: run.instanceId,
              schemaVersion: adapter.stateSchemaVersion, state: lastKnownState,
            }), 10_000);
          } catch (stateError) {
            console.warn("[chat/orchestrator] Backing identity persistence unconfirmed", {
              runId: run.id, errorType: stateError instanceof Error ? stateError.name : "UnknownError",
            });
          }
        }
        await this.persistActivities(owner, run, [{ type: "run.error", error: safeError(
          "run_unavailable", CHAT_RUN_CLEANUP_UNCONFIRMED_MESSAGE, false,
        ) }], (this.options.now ?? (() => new Date()))().toISOString());
        return;
      }
      const wasAborted = controller.signal.aborted;
      if (!wasAborted) controller.abort();
      if (!wasAborted) {
        console.warn(
          "[chat/orchestrator] Provider Run failed:",
          error instanceof Error ? error.name : "UnknownError",
        );
      }
      const outcome = wasAborted ? "aborted" as const : "failed" as const;
      const completedAt = (this.options.now ?? (() => new Date()))().toISOString();
      const canonicalError = safeError(
        outcome === "aborted" ? "run_unavailable" : "run_failed",
        outcome === "aborted" ? "The Run was cancelled." : "The Run failed.",
        outcome !== "aborted",
        outcome === "aborted" ? undefined : ["retry"],
      );
      try {
        try {
          await this.persistActivities(owner, run, [{ type: "run.error", error: canonicalError }], completedAt);
        } catch (activityError: unknown) {
          console.warn(
            "[chat/orchestrator] Terminal Run activity could not be persisted:",
            activityError instanceof Error ? activityError.name : "UnknownError",
          );
        }
        const reason = controller.signal.reason;
        const cancellation = sharedScopeId && outcome === "aborted" && reason instanceof SharedChatCancellation ? reason : undefined;
        await this.options.repository.finishRun(owner, {
          chatId: run.chatId,
          runId: run.id,
          outcome,
          ...(sharedScopeId ? { sharedRequestState: cancellation?.requestState ?? "interrupted" as const } : {}),
          completedAt,
          ...(outcome === "failed" ? { diagnostic: diagnoseChatRunFailure(error, failureStage) } : {}),
        });
        if (cancellation) cancellation.settled = true;
        await this.sharedExecution.notify(sharedScopeId);
      } catch (finishError: unknown) {
        if (!(finishError instanceof ChatRunNotActiveError)) throw finishError;
      }
    } finally {
      await browserRegistration?.close().catch(error => console.warn("[browser-approval] Run cleanup unavailable", error instanceof Error ? error.name : "UnknownError"));
    }
  }

  private async persistActivities(
    owner: ChatOwner,
    run: CanonicalChatRun,
    events: Array<Record<string, unknown>>,
    occurredAt = (this.options.now ?? (() => new Date()))().toISOString(),
  ): Promise<void> {
    const activities = events.map((event) => CanonicalChatRunActivitySchema.parse({
      ...event,
      id: activityPersistenceId(run.id, event),
      chatId: run.chatId,
      runId: run.id,
      occurredAt,
    })) as CanonicalChatRunActivity[];
    await this.options.repository.appendRunActivities(owner, run.chatId, run.id, activities);
  }

  async cancelRun(
    owner: ChatOwner,
    chatId: string,
    runId: string,
  ): Promise<CanonicalChatRunCancellationResponse> {
    await this.assertPersonalExecutionAllowed(owner, chatId);
    const active = this.active.get(runId) ?? await recoverBackgroundRunControl({ owner, chatId, runId, repository: this.options.repository, adapters: this.options.adapters });
    let providerCancellation: Promise<void> | undefined;
    if (active && active.chatId === chatId && active.owner.type === owner.type
      && active.owner.ownerId === owner.ownerId) {
      if (!active.adapter.detachOnShutdown) active.controller.abort();
      providerCancellation = (async () => {
        const state = await this.options.repository.getAdapterState(owner, {
          runId,
          driverKind: active.adapter.driverKind,
          instanceId: active.instanceId,
        });
        if (active.adapter.detachOnShutdown && (!state || state.schemaVersion !== active.adapter.stateSchemaVersion || !active.adapter.cancel)) {
          throw new Error("Background cancellation identity unavailable");
        }
        await active.adapter.cancel?.({
          owner,
          chatId,
          runId,
          ...(state ? { state: active.adapter.parseState(state.state) } : {}),
        });
      })().catch((error: unknown) => {
        console.warn("[chat/orchestrator] Provider cancel callback failed:", error instanceof Error ? error.name : "UnknownError");
        if (active.adapter.detachOnShutdown) throw error;
      });
      if (active.adapter.detachOnShutdown) {
        await boundedOperation(() => providerCancellation!, 15_000);
        active.controller.abort();
      }
    }
    try {
      const finished = await this.options.repository.finishRun(owner, {
        chatId,
        runId,
        outcome: "aborted",
        completedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      });
      if (providerCancellation) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            providerCancellation,
            new Promise<void>((resolve) => {
              timeout = setTimeout(resolve, this.shutdownDrainMs);
              timeout.unref?.();
            }),
          ]);
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      }
      return {
        run: finished.run,
        cancellation: finished.transitioned ? "aborted" : "already_terminal",
      };
    } catch (error: unknown) {
      return mapRepositoryError(error);
    }
  }

  async cancelSharedRun(
    owner: ChatOwner,
    scopeId: string,
    chatId: string,
    runId: string,
    options: { sharedRequestState?: "cancelled" | "interrupted" } = {},
  ): Promise<void> {
    await this.sharedExecution.cancel(owner, scopeId, chatId, runId, options);
  }

  async steerRun(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    inputValue: CanonicalSteerChatRunRequest,
  ): Promise<CanonicalChatRunSteeringResponse> {
    owner = structuredClone(owner);
    await this.assertPersonalExecutionAllowed(owner, chatId);
    this.assertOpen(chatId);
    const input = CanonicalSteerChatRunRequestSchema.parse(inputValue);
    const active = this.active.get(runId);
    if (!active || active.chatId !== chatId || active.owner.type !== owner.type
      || active.owner.ownerId !== owner.ownerId || !active.adapter.steer) {
      throw new CanonicalChatOrchestrationError(
        safeError("capability_mismatch", "This Run cannot be steered."),
        409,
      );
    }
    const timestamp = (this.options.now ?? (() => new Date()))().toISOString();
    let begun;
    try {
      begun = await this.options.repository.beginSteer(owner, {
        chatId,
        runId,
        expectedTurnId: input.expectedTurnId,
        steerId: id("steer_"),
        messageId: id("msg_"),
        clientRequestId: input.clientRequestId,
        parts: input.parts,
        createdAt: timestamp,
      });
    } catch (error: unknown) {
      return mapRepositoryError(error);
    }
    if (begun.status === "accepted") {
      return CanonicalChatRunSteeringResponseSchema.parse({
        runId,
        turnId: input.expectedTurnId,
        message: begun.message,
        steering: "already_accepted",
      });
    }
    if (begun.alreadyRequested || begun.status === "failed") {
      throw new CanonicalChatOrchestrationError(
        safeError("run_unavailable", "The steering request is still resolving. Try again.", true, ["retry"]),
        409,
      );
    }
    const state = await this.options.repository.getAdapterState(owner, {
      runId,
      driverKind: active.adapter.driverKind,
      instanceId: active.instanceId,
    });
    try {
      await this.assertContinuation(owner, chatId, runId, active);
      await active.adapter.steer({
        owner,
        chatId,
        runId,
        turnId: input.expectedTurnId,
        clientRequestId: input.clientRequestId,
        prompt: promptFor(input.parts),
        parts: input.parts,
        ...(state ? { state: active.adapter.parseState(state.state) } : {}),
      });
    } catch (error: unknown) {
      console.warn(
        "[chat/orchestrator] Provider steering callback failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      const failure = await settleSteerCallbackFailure(error, () => this.options.repository.failSteer(owner, {
        chatId,
        runId,
        clientRequestId: input.clientRequestId,
        acceptedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      }));
      throw new CanonicalChatOrchestrationError(failure, 503);
    }
    let message;
    try {
      message = await finalizeAcceptedSteer(() => this.options.repository.acceptSteer(owner, {
        chatId,
        runId,
        clientRequestId: input.clientRequestId,
        acceptedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      }));
    } catch (error: unknown) {
      return mapSteerFinalizationError(error);
    }
    return CanonicalChatRunSteeringResponseSchema.parse({
      runId,
      turnId: input.expectedTurnId,
      message,
      steering: "accepted",
    });
  }

  async steerQueuedTurn(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    queuedTurnId: string,
    inputValue: CanonicalSteerQueuedChatTurnRequest,
  ): Promise<CanonicalChatRunSteeringResponse> {
    owner = structuredClone(owner);
    await this.assertPersonalExecutionAllowed(owner, chatId);
    this.assertOpen(chatId);
    const input = CanonicalSteerQueuedChatTurnRequestSchema.parse(inputValue);
    const active = this.active.get(runId);
    if (!active || active.chatId !== chatId || active.owner.type !== owner.type
      || active.owner.ownerId !== owner.ownerId || !active.adapter.steer) {
      throw new CanonicalChatOrchestrationError(
        safeError("capability_mismatch", "This Run cannot be steered."),
        409,
      );
    }
    const timestamp = (this.options.now ?? (() => new Date()))().toISOString();
    let begun;
    try {
      begun = await this.options.repository.beginQueuedTurnSteer(owner, {
        chatId,
        runId,
        expectedTurnId: input.expectedTurnId,
        queuedTurnId,
        steerId: id("steer_"),
        messageId: id("msg_"),
        clientRequestId: input.clientRequestId,
        baseRevision: input.baseRevision,
        createdAt: timestamp,
      });
    } catch (error: unknown) {
      return mapRepositoryError(error);
    }
    if (begun.status === "accepted") {
      return CanonicalChatRunSteeringResponseSchema.parse({
        runId,
        turnId: input.expectedTurnId,
        message: begun.message,
        steering: "already_accepted",
      });
    }
    if (begun.alreadyRequested || begun.status === "failed") {
      throw new CanonicalChatOrchestrationError(
        safeError("run_unavailable", "The steering request is still resolving. Try again.", true, ["retry"]),
        409,
      );
    }
    const state = await this.options.repository.getAdapterState(owner, {
      runId,
      driverKind: active.adapter.driverKind,
      instanceId: active.instanceId,
    });
    try {
      await this.assertContinuation(owner, chatId, runId, active);
      await active.adapter.steer({
        owner,
        chatId,
        runId,
        turnId: input.expectedTurnId,
        clientRequestId: input.clientRequestId,
        prompt: promptFor(begun.parts),
        parts: begun.parts,
        ...(state ? { state: active.adapter.parseState(state.state) } : {}),
      });
    } catch (error: unknown) {
      console.warn(
        "[chat/orchestrator] Provider queued steering callback failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      const failure = await settleSteerCallbackFailure(error, () => this.options.repository.failQueuedTurnSteer(owner, {
        chatId,
        runId,
        queuedTurnId,
        clientRequestId: input.clientRequestId,
        acceptedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      }), true);
      throw new CanonicalChatOrchestrationError(failure, 503);
    }
    let message;
    try {
      message = await finalizeAcceptedSteer(() => this.options.repository.acceptQueuedTurnSteer(owner, {
        chatId,
        runId,
        queuedTurnId,
        clientRequestId: input.clientRequestId,
        acceptedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      }));
    } catch (error: unknown) {
      return mapSteerFinalizationError(error);
    }
    return CanonicalChatRunSteeringResponseSchema.parse({
      runId,
      turnId: input.expectedTurnId,
      message,
      steering: "accepted",
    });
  }

  async submitInput(owner: ChatOwner, chatId: string, runId: string, requestId: string, input: CanonicalSubmitChatInputRequest): Promise<CanonicalChatInputSubmissionResponse> {
    owner = structuredClone(owner);
    await this.assertPersonalExecutionAllowed(owner, chatId);
    const active = this.active.get(runId);
    return submitCanonicalInput({ repository: this.options.repository, active, owner, chatId, runId, requestId, input,
      beforeDispatch: active ? () => this.assertContinuation(owner, chatId, runId, active) : undefined });
  }

  private assertContinuation(owner: ChatOwner, chatId: string, runId: string, active: ChatContinuationControl, recovered = false): Promise<void> {
    return assertChatContinuation({ reader: this.options.modelHistory, adapters: this.options.adapters,
      owner, chatId, active, current: () => this.active.get(runId), recovered });
  }

  async submitApproval(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    approvalId: string,
    inputValue: CanonicalSubmitChatApprovalRequest,
    provenance?: ApprovalProvenance,
  ): Promise<CanonicalChatApprovalSubmissionResponse> {
    owner = structuredClone(owner);
    const input = CanonicalSubmitChatApprovalRequestSchema.parse(inputValue);
    await this.assertPersonalExecutionAllowed(owner, chatId);
    const running = this.active.get(runId);
    const active = running ?? await recoverBackgroundRunControl({ owner, chatId, runId, repository: this.options.repository, adapters: this.options.adapters });
    return submitCanonicalApproval({ repository: this.options.repository,
      active,
      browserApprovals: this.options.browserApprovals, routineActions: this.options.routineActions,
      beforeDispatch: active ? async () => {
        try { await this.assertContinuation(owner, chatId, runId, active, !running); }
        catch (error: unknown) {
          if (input.decision === 'decline' || input.decision === 'cancel') {
            await this.cancelRun(owner, chatId, runId);
          }
          throw error;
        }
      } : undefined,
    }, owner, chatId, runId, approvalId, input, provenance);
  }

  async reconcileActiveRuns(owner: ChatOwner): Promise<number> {
    const key = `${owner.type}:${owner.ownerId}`;
    const existing = this.reconciliation.get(key);
    if (existing) return existing;
    if (this.reconciliation.size >= 64) {
      const oldest = this.reconciliation.keys().next().value;
      if (oldest) this.reconciliation.delete(oldest);
    }
    const reconciliation = this.reconcileOwnerActiveRuns(owner).finally(() => {
      // Coalesce in-flight work, not a permanently cached pending outcome.
      if (this.reconciliation.get(key) === reconciliation) this.reconciliation.delete(key);
    });
    this.reconciliation.set(key, reconciliation);
    return reconciliation;
  }

  private async reconcileOwnerActiveRuns(owner: ChatOwner): Promise<number> {
    const reconciled = await reconcileOwnerChatRuns({
      repository: this.options.repository, adapters: this.options.adapters,
      isActiveOrPreparing: (runId, chatId) => this.active.has(runId) || this.reservedDispatch.has(runId)
        || this.sharedExecution.isPreparingChat(chatId),
      assertPersonalExecutionAllowed: (scope, chatId) => this.assertPersonalExecutionAllowed(scope, chatId),
      confirmSharedRuntimeStopped: this.options.confirmSharedRuntimeStopped,
      persistActivities: (scope, run, events, at) => this.persistActivities(scope, run, events, at),
      now: this.options.now,
    }, owner);
    await this.queuedRecovery.recover(owner,
      (scope, limit, cursor) => this.options.repository.listQueuedChatIds(scope, limit, cursor),
      chatId => this.dispatchNextQueued(owner, chatId));
    return reconciled;
  }

  async drain(): Promise<void> {
    while (this.dispatchesInFlight > 0) {
      await this.dispatchDrain;
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.queueDispatchHolds.close();
    this.queuedRecovery.close();
    this.orderedControls.close();
    const active = [...this.active.values()];
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(active.map(async (entry) => {
          if (entry.adapter.detachOnShutdown) {
            const state = await this.options.repository.getAdapterState(entry.owner, {
              runId: entry.runId, driverKind: entry.adapter.driverKind, instanceId: entry.instanceId,
            });
            if (state?.schemaVersion === entry.adapter.stateSchemaVersion) {
              entry.adapter.parseState(state.state);
              entry.controller.abort(new BackgroundProjectionDetached());
              return;
            }
          }
          if (entry.sharedScopeId) {
            // The home is going away: the request is lost, not cancelled by anyone.
            await this.cancelSharedRun(
              entry.owner,
              entry.sharedScopeId,
              entry.chatId,
              entry.runId,
              { sharedRequestState: "interrupted" },
            );
            return;
          }
          await this.cancelRun(entry.owner, entry.chatId, entry.runId);
        }))
          .then(() => this.drain()),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, this.shutdownDrainMs);
          timeout.unref?.();
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
      this.active.clear();
    }
  }
}
