import type { createScopeRuntimeClient } from "./scope-runtime-client.js";
import type { SharedAiRuntimeRegistry } from "./shared-ai-runtime-registry.js";
import type { SharedRunOwnerSourceDecision } from "./shared-run-owner-source.js";
import type { KernelCredentialAccessSourceId } from "../kernel-credentials.js";
import { assertSharedRuntimeStopped, sharedChatScopeHandle, type SharedRuntimeBinding, type SharedRuntimeStopClient } from "./shared-runtime-binding.js";
import { ScopeRuntimeClientError } from "./scope-runtime-client.js";

export function createSharedScopedClient(input: {
  client: Pick<ReturnType<typeof createScopeRuntimeClient>, "capability" | "createRuntime" | "runChat" | "stopRuntime">
    & Partial<SharedRuntimeStopClient>;
  registry: SharedAiRuntimeRegistry;
  scopeId: string;
  chatId: string;
  ownerId: string;
  actorId: string;
  runId: string;
  providerIdentity:
    | { driverKind: "claude_code"; instanceId: "claude_shared"; accessSourceId: KernelCredentialAccessSourceId }
    | { driverKind: "codex"; instanceId: "codex_default" };
  ownerRoute?: SharedRunOwnerSourceDecision;
  resolveExecutionModel?: (model: string) => Promise<string | null>;
}) {
  const stopBoundRuntime = input.client.stopBoundRuntime?.bind(input.client);
  const scopeHandle = sharedChatScopeHandle(input.scopeId);
  const validateBinding = (binding: SharedRuntimeBinding) => {
    if (binding.scopeHandle !== scopeHandle || binding.ownerId !== input.ownerId || binding.chatId !== input.chatId || binding.runId !== input.runId) {
      throw new ScopeRuntimeClientError("runtime_unavailable");
    }
  };
  return {
    capability: () => input.client.capability(),
    async createRuntime(request: Parameters<typeof input.client.createRuntime>[0] & { binding?: SharedRuntimeBinding }) {
      if (request.binding) validateBinding(request.binding);
      const created = await input.client.createRuntime(request);
      try {
        input.registry.bind({
          runtimeHandle: created.runtimeHandle,
          scopeId: input.scopeId,
          chatId: input.chatId,
          ownerId: input.ownerId,
          actorId: input.actorId,
          executionGeneration: created.executionGeneration,
          providerIdentity: input.providerIdentity,
          ...(input.ownerRoute ? { ownerRoute: input.ownerRoute } : {}),
        });
      } catch (error: unknown) {
        const known = { runtimeHandle: created.runtimeHandle, executionGeneration: created.executionGeneration };
        const cleanup = request.binding && stopBoundRuntime ? assertSharedRuntimeStopped({ stopBoundRuntime }, request.binding, known)
          : input.client.stopRuntime({ runtimeHandle: created.runtimeHandle });
        await cleanup.catch((stopError: unknown) => {
          console.warn("[collaboration] unbound shared runtime cleanup failed",
            stopError instanceof Error ? stopError.name : "UnknownError");
        });
        throw error;
      }
      return created;
    },
    async runChat(request: Parameters<typeof input.client.runChat>[0]) {
      const model = input.resolveExecutionModel ? await input.resolveExecutionModel(request.model) : request.model;
      if (!model) throw new Error("Shared native execution model is unavailable");
      input.registry.selectModel(request.runtimeHandle, model);
      return input.client.runChat({ ...request, model });
    },
    async stopRuntime(request: Parameters<typeof input.client.stopRuntime>[0]) {
      input.registry.release(request.runtimeHandle);
      return input.client.stopRuntime(request);
    },
    ...(stopBoundRuntime && {
      async stopBoundRuntime(request: Parameters<SharedRuntimeStopClient["stopBoundRuntime"]>[0]) {
        validateBinding(request.binding);
        if (request.known) input.registry.release(request.known.runtimeHandle);
        const stopped = await stopBoundRuntime(request);
        if (!request.known) input.registry.release(stopped.runtimeHandle);
        return stopped;
      },
    }),
  };
}
