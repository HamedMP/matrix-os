import { randomUUID } from "node:crypto";
import { boundedOperation } from "../bounded-operation.js";
import type { CanonicalChatMessage, CanonicalChatRun } from "@matrix-os/contracts";
import type { ConfirmSharedRuntimeStopped } from "./active-run-recovery.js";
import { diagnoseChatRunFailure } from "./failure-diagnostic.js";
import type { CanonicalChatProviderAdapter } from "./provider-adapter.js";
import type { ChatRepository, ClaimedQueuedTurn } from "./repository.js";
import type { ChatOwner } from "./records.js";

const MAX_SHARED_QUEUE_CLAIMS = 32;
const MAX_SHARED_DISPATCHES = 64;
const SHARED_CANCEL_DRAIN_MS = 30_000;

type SharedExecutionRepository = Pick<ChatRepository,
  "claimNextQueuedTurn" | "finishRun" | "getAdapterState"
>;

export interface SharedActiveRunHandle {
  controller: AbortController;
  completion: Promise<void>;
  adapter: CanonicalChatProviderAdapter;
  owner: ChatOwner;
  chatId: string;
  runId: string;
  instanceId: string;
  sharedScopeId?: string;
}

/** S09: the claimed canonical run handed to the shared adapter factory. */
export interface SharedDispatchRun {
  id: string;
  turnId: string;
  executionRoot: CanonicalChatRun["executionRoot"] | null;
  executionRootFingerprint: string | null;
}

export interface StartSharedDispatchInput {
  owner: ChatOwner;
  message: CanonicalChatMessage;
  run: CanonicalChatRun;
  adapter: CanonicalChatProviderAdapter;
  scopeId: string;
  onComplete: () => Promise<void>;
}

export interface SharedChatExecutionCoordinatorOptions {
  repository: SharedExecutionRepository;
  isClosing(): boolean;
  atCapacity(owner: ChatOwner): boolean;
  reserveDispatchSlot(runId: string): void;
  releaseDispatchSlot(runId: string): void;
  hasActiveRun(owner: ChatOwner, chatId: string): boolean;
  getActiveRun(runId: string): SharedActiveRunHandle | undefined;
  startDispatch(input: StartSharedDispatchInput): void;
  onSharedEvent?: (scopeId: string) => Promise<void>;
  confirmSharedRuntimeStopped?: ConfirmSharedRuntimeStopped;
  runUnavailableError?: () => Error;
  now?: () => Date;
}

export class SharedChatRunPreparationError extends Error {
  constructor(readonly requestState: "unauthorized" | "unavailable") {
    super("Shared Chat execution preparation failed");
    this.name = "SharedChatRunPreparationError";
  }
}

/** Pass the initiating decision to the dispatch that owns provider teardown. */
export class SharedChatCancellation extends Error {
  settled = false;

  constructor(readonly requestState: "cancelled" | "interrupted") {
    super("Shared Chat run cancelled");
    this.name = "SharedChatCancellation";
  }
}

export class SharedChatExecutionCoordinator {
  private readonly queueDispatches = new Set<string>();

  constructor(private readonly options: SharedChatExecutionCoordinatorOptions) {}

  get pendingCount(): number {
    return this.queueDispatches.size;
  }

  /** Covers the claim transaction and async adapter preparation, before active registration. */
  isPreparingChat(chatId: string): boolean {
    // Chat IDs are globally unique; dispatch keys are scopeId:chatId and capped above.
    return [...this.queueDispatches].some(key => key.endsWith(`:${chatId}`));
  }

  async dispatchNextQueued(
    owner: ChatOwner,
    chatId: string,
    scopeId: string,
    createAdapter: (
      context: NonNullable<ClaimedQueuedTurn["sharedExecution"]>,
      run: SharedDispatchRun,
    ) => Promise<CanonicalChatProviderAdapter> | CanonicalChatProviderAdapter,
  ): Promise<void> {
    if (this.options.isClosing() || this.options.atCapacity(owner)
      || this.options.hasActiveRun(owner, chatId)) return;

    const key = `${scopeId}:${chatId}`;
    if (this.queueDispatches.has(key) || this.queueDispatches.size >= MAX_SHARED_DISPATCHES) return;
    this.queueDispatches.add(key);
    try {
      for (let offset = 0; offset < MAX_SHARED_QUEUE_CLAIMS
        && !this.options.isClosing() && !this.options.atCapacity(owner); offset += 1) {
        const runId = identifier("run_");
        this.options.reserveDispatchSlot(runId);
        try {
          const timestamp = (this.options.now ?? (() => new Date()))().toISOString();
          const claimed = await this.options.repository.claimNextQueuedTurn(owner, {
            chatId,
            collaborationScopeId: scopeId,
            turnId: identifier("cturn_"),
            runId,
            messageId: identifier("msg_"),
            claimedAt: timestamp,
          });
          if (!claimed) {
            await this.notify(scopeId);
            return;
          }
          // S09: a rooted run is dispatched on the owner's sandboxed root; the adapter
          // factory refuses it when no sandbox capability or root resolver exists.
          if (!claimed.sharedExecution || claimed.sharedExecution.scopeId !== scopeId) {
            await this.finishPreparationFailure(
              owner,
              chatId,
              claimed.run.id,
              timestamp,
              "interrupted",
              { stage: "preparation", category: "authorization" },
            );
            await this.notify(scopeId);
            continue;
          }

          let adapter: CanonicalChatProviderAdapter;
          try {
            adapter = await createAdapter(claimed.sharedExecution, {
              id: claimed.run.id,
              turnId: claimed.run.turnId,
              executionRoot: claimed.run.executionRoot ?? null,
              executionRootFingerprint: claimed.run.executionRootFingerprint ?? null,
            });
            if (adapter.driverKind !== claimed.run.driverKind) {
              throw new Error("Shared adapter driver mismatch");
            }
            this.options.startDispatch({
              owner,
              message: claimed.message,
              run: claimed.run,
              adapter,
              scopeId,
              onComplete: () => this.dispatchNextQueued(owner, chatId, scopeId, createAdapter),
            });
            return;
          } catch (error: unknown) {
            console.warn(
              "[chat/shared-execution] Shared Run preparation failed:",
              error instanceof Error ? error.name : "UnknownError",
            );
            const requestState = error instanceof SharedChatRunPreparationError ? error.requestState : "interrupted";
            await this.finishPreparationFailure(
              owner,
              chatId,
              claimed.run.id,
              timestamp,
              requestState,
              diagnoseChatRunFailure(error, "preparation"),
            );
            await this.notify(scopeId);
            // An unavailable owner source or scope is not a per-request fault: stop
            // claiming so the remaining requests stay queued until the next wake
            // instead of draining the whole queue into `unavailable`.
            if (requestState === "unavailable") return;
            continue;
          }
        } finally {
          this.options.releaseDispatchSlot(runId);
        }
      }
    } finally {
      this.queueDispatches.delete(key);
    }
  }

  /**
   * Stops an active shared run. The queued request is rewritten in the same
   * transaction that finishes the run: `cancelled` for a member or owner
   * decision (the default), `interrupted` when the home lost the run, so the
   * canonical row, not only its projection, tells the requester it may retry.
   */
  async cancel(
    owner: ChatOwner,
    scopeId: string,
    chatId: string,
    runId: string,
    options: { sharedRequestState?: "cancelled" | "interrupted" } = {},
  ): Promise<void> {
    const active = this.options.getActiveRun(runId);
    if (!active || active.sharedScopeId !== scopeId || active.chatId !== chatId
      || active.owner.type !== owner.type || active.owner.ownerId !== owner.ownerId) {
      throw this.options.runUnavailableError?.() ?? new Error("Shared Run unavailable");
    }

    const reason = active.controller.signal.reason;
    const cancellation = reason instanceof SharedChatCancellation ? reason
      : new SharedChatCancellation(options.sharedRequestState ?? "cancelled");
    active.controller.abort(cancellation);
    const state = await this.options.repository.getAdapterState(owner, {
      runId,
      driverKind: active.adapter.driverKind,
      instanceId: active.instanceId,
    });
    await active.adapter.cancel?.({
      owner,
      chatId,
      runId,
      ...(state ? { state: active.adapter.parseState(state.state) } : {}),
    });
    if (active.adapter.driverKind === "matrix_bot") {
      // Let the dispatch collect its bound receipt before trying recovery with the persisted identity.
      await boundedOperation(() => active.completion, SHARED_CANCEL_DRAIN_MS);
      if (cancellation.settled) return;
      if (!await this.options.confirmSharedRuntimeStopped?.(owner, scopeId, chatId, runId)) {
        throw this.options.runUnavailableError?.() ?? new Error("Shared runtime Stop is unconfirmed");
      }
    }
    await this.options.repository.finishRun(owner, {
      chatId,
      runId,
      outcome: "aborted",
      sharedRequestState: cancellation.requestState,
      completedAt: (this.options.now ?? (() => new Date()))().toISOString(),
    });
    await this.notify(scopeId);
  }

  async notify(scopeId: string | undefined): Promise<void> {
    if (!scopeId || !this.options.onSharedEvent) return;
    try {
      await this.options.onSharedEvent(scopeId);
    } catch (error: unknown) {
      console.warn(
        "[chat/shared-execution] Shared event delivery failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
  }

  private async finishPreparationFailure(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    completedAt: string,
    sharedRequestState: "unauthorized" | "unavailable" | "interrupted",
    diagnostic: ReturnType<typeof diagnoseChatRunFailure>,
  ): Promise<void> {
    await this.options.repository.finishRun(owner, {
      chatId,
      runId,
      outcome: "failed",
      sharedRequestState,
      completedAt,
      diagnostic,
    });
  }
}

function identifier(prefix: "cturn_" | "run_" | "msg_"): string {
  return `${prefix}${randomUUID().replaceAll("-", "")}`;
}
