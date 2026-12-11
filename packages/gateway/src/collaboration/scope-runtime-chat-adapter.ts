import {
  CanonicalChatSafeErrorSchema,
  type CanonicalProviderDriverKind,
} from "@matrix-os/contracts";
import type { ScopeRuntimeSandboxManifest } from "@matrix-os/scope-runtime";
import {
  CanonicalProviderRunEventSchema,
  parseCanonicalProviderRunInput,
  type CanonicalChatProviderAdapter,
} from "../chat/provider-adapter.js";
import type { CollaborationRunInterruptionReason } from "@matrix-os/contracts";
import type { ScopeRuntimeCapability } from "./scope-runtime-client.js";
import { classifySharedRunLoss } from "./shared-run-loss.js";
import {
  SharedRuntimeIdentitySchema as StateSchema, assertSharedRuntimeStopped, sharedChatScopeHandle,
  type SharedRuntimeBinding, type SharedRuntimeIdentity as State, type SharedRuntimeStopClient,
} from "./shared-runtime-binding.js";

export interface ScopeRuntimeChatClient extends Partial<SharedRuntimeStopClient> {
  capability(): ScopeRuntimeCapability;
  createRuntime(input: {
    scopeHandle: string;
    workload: "chat_ai";
    adapterId: string;
    harnessVersion: string;
    binding: SharedRuntimeBinding;
    /** S07/S09: present for every run that acts for a collaborator on an execution root; the client refuses a launch without it. */
    sandbox?: ScopeRuntimeSandboxManifest;
  }): Promise<{ runtimeHandle: string; executionGeneration: string; state: "running" }>;
  runChat(input: State & { model: string; prompt: string }): Promise<State & { text: string }>;
  stopRuntime(input: { runtimeHandle: string }): Promise<unknown>;
}
export interface SharedRuntimeBindingRegistry {
  bind(binding: { scopeId: string; actorId: string; runtimeHandle: string }): void;
  release(runtimeHandle: string): void;
}

export function createScopeRuntimeChatProviderAdapter(options: {
  client: ScopeRuntimeChatClient;
  scopeId: string;
  executionGeneration: string;
  adapterId: "claude-code" | "codex";
  harnessVersion: string;
  /** S07/S09: authoritative sandbox manifest mounting the run's execution root; without it the adapter fails closed before launch. */
  sandbox?: ScopeRuntimeSandboxManifest;
  /**
   * S07: registry that stops the runtime when the actor's lease is lost.
   * Required: an absent registry binds nothing and silently disables
   * lease-driven runtime stops, which is how this shipped inert once already.
   */
  runtimes: SharedRuntimeBindingRegistry;
  /**
   * S09: called once with the loss reason when the home loses the run before
   * its terminal result; awaited before the failed event. Required for the
   * same reason: silence here loses interrupted-run attribution.
   */
  onLoss(reason: CollaborationRunInterruptionReason): void | Promise<void>;
}): CanonicalChatProviderAdapter<State> {
  const scopeHandle = sharedChatScopeHandle(options.scopeId);
  // Both collaborators are resolved here, at registration: an absent one used to surface as a
  // TypeError mid-run, which fails the member's run instead of the wiring that forgot them.
  if (typeof options.onLoss !== "function") throw new Error("Shared Chat adapter requires the run loss hook");
  if (typeof options.runtimes?.bind !== "function" || typeof options.runtimes.release !== "function") {
    throw new Error("Shared Chat adapter requires the runtime binding registry");
  }
  const sandbox = options.sandbox?.scopeHandle === scopeHandle ? options.sandbox : undefined;
  let stoppedRuntimeHandle: string | undefined;
  let stopInFlight: Promise<void> | undefined;
  let launchInFlight: { runId: string; state: Promise<State> } | undefined;
  const bindRun = (input: Pick<ReturnType<typeof parseCanonicalProviderRunInput>, "owner" | "chatId" | "runId">): SharedRuntimeBinding => ({
    ownerType: input.owner.type, ownerId: input.owner.ownerId, scopeHandle, chatId: input.chatId, runId: input.runId,
  });
  const stop = async (binding: SharedRuntimeBinding, state: State | undefined): Promise<void> => {
    if (!state || stoppedRuntimeHandle === state.runtimeHandle) {
      await stopInFlight;
      return;
    }
    if (stopInFlight) {
      await stopInFlight;
      if (stoppedRuntimeHandle === state.runtimeHandle) return;
    }
    const confirmStopped = () => {
      stoppedRuntimeHandle = state.runtimeHandle;
      options.runtimes.release(state.runtimeHandle);
    };
    // A missing supervisor record is not proof that the sandbox's worker exited.
    const stopBoundRuntime = options.client.stopBoundRuntime?.bind(options.client);
    const shutdown = stopBoundRuntime ? assertSharedRuntimeStopped({ stopBoundRuntime }, binding, state)
      : options.client.stopRuntime({ runtimeHandle: state.runtimeHandle });
    const operation = shutdown.then(confirmStopped);
    stopInFlight = operation;
    try {
      await operation;
    } finally {
      if (stopInFlight === operation) stopInFlight = undefined;
    }
  };
  return {
    driverKind: (options.adapterId === "codex" ? "codex" : "claude_code") satisfies CanonicalProviderDriverKind,
    stateSchemaVersion: 1,
    parseState: (value) => StateSchema.parse(value),
    serializeState: (value) => StateSchema.parse(value),
    async *start(value) {
      const input = parseCanonicalProviderRunInput(value);
      // S07: only the visible transcript runs, and never without a scope-matching manifest.
      // S09: a rooted run must mount exactly its own authoritative execution root.
      if (input.resumeState !== undefined
        || input.parts.some((part) => part.type !== "text")
        || (input.executionRoot !== undefined && input.executionRoot !== null
          && (!sandbox || input.executionRoot !== sandbox.worktree.hostPath))) {
        yield failure("Shared AI supports only the visible Chat transcript on the owner's sandboxed root.");
        return;
      }
      if (!sandbox) {
        yield failure("Shared AI is temporarily unavailable.");
        return;
      }
      const capability = options.client.capability();
      if (!capability.available || capability.executionGeneration !== options.executionGeneration) {
        yield failure("Shared AI is temporarily unavailable.");
        return;
      }
      if (input.signal.aborted) {
        yield CanonicalProviderRunEventSchema.parse({ type: "run.completed", outcome: "aborted" });
        return;
      }
      let state: State | undefined;
      let stage: "create" | "state" | "inference" | "projection" = "create";
      const binding = bindRun(input);
      const launch = async (): Promise<State> => {
        const created = await options.client.createRuntime({
          scopeHandle, workload: "chat_ai", adapterId: options.adapterId,
          harnessVersion: options.harnessVersion, sandbox, binding,
        });
        const createdState = StateSchema.parse({
          runtimeHandle: created.runtimeHandle,
          executionGeneration: created.executionGeneration,
        });
        options.runtimes.bind({ scopeId: options.scopeId, actorId: sandbox.actorId, runtimeHandle: createdState.runtimeHandle });
        return createdState;
      };
      const pending = { runId: input.runId, state: launch() };
      launchInFlight = pending;
      const abort = () => {
        void pending.state.then(state => stop(binding, state)).catch((error: unknown) => {
          input.onCleanupUnconfirmed?.();
          console.warn("[collaboration] scope runtime cancellation failed",
            error instanceof Error ? error.name : "UnknownError");
        });
      };
      input.signal.addEventListener("abort", abort, { once: true });
      try {
        state = await pending.state;
        if (state.executionGeneration !== options.executionGeneration) {
          await stop(binding, state);
          yield failure("Shared AI is temporarily unavailable.");
          return;
        }
        stage = "state";
        yield CanonicalProviderRunEventSchema.parse({ type: "state.updated", state });
        if (input.signal.aborted) {
          await stop(binding, state);
          yield CanonicalProviderRunEventSchema.parse({ type: "run.completed", outcome: "aborted" });
          return;
        }
        stage = "inference";
        const result = await options.client.runChat({
          ...state,
          model: input.selection.model,
          prompt: input.prompt,
        });
        stage = "projection";
        for (let offset = 0; offset < result.text.length; offset += 4_000) {
          yield CanonicalProviderRunEventSchema.parse({
            type: "assistant.delta",
            delta: result.text.slice(offset, offset + 4_000),
          });
        }
        yield CanonicalProviderRunEventSchema.parse({
          type: "run.completed",
          outcome: "completed",
          provider: options.adapterId === "codex" ? "openai" : "anthropic",
        });
      } catch (error: unknown) {
        console.warn("[collaboration] isolated Chat execution failed", {
          stage,
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        const reason = classifySharedRunLoss(error, stage);
        if (reason) {
          try {
            await options.onLoss(reason);
          } catch (lossError: unknown) {
            console.warn("[collaboration] shared run loss report failed",
              lossError instanceof Error ? lossError.name : "UnknownError");
          }
        }
        yield failure("The isolated shared AI run was interrupted.");
      } finally {
        input.signal.removeEventListener("abort", abort);
        try {
          await stop(binding, state ?? await pending.state);
          if (launchInFlight === pending) launchInFlight = undefined;
          input.onCleanupConfirmed?.();
        } catch (error: unknown) {
          input.onCleanupUnconfirmed?.();
          // Retain this run's launch through cancellation retries if no state event reached storage.
          console.warn("[collaboration] isolated Chat cleanup unconfirmed",
            error instanceof Error ? error.name : "UnknownError");
        }
      }
    },
    async cancel(input) {
      const pending = launchInFlight;
      const binding = bindRun(input);
      if (input.state) await stop(binding, StateSchema.parse(input.state));
      else if (pending?.runId === input.runId) await stop(binding, await pending.state);
    },
  };
}
function failure(message: string) {
  return CanonicalProviderRunEventSchema.parse({
    type: "run.completed",
    outcome: "failed",
    error: CanonicalChatSafeErrorSchema.parse({
      code: "run_unavailable",
      safeMessage: message,
      retryable: true,
      recoveryActions: ["retry"],
    }),
  });
}
