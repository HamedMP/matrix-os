import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adapter, catalog } from "./chat-orchestrator-test-support.js";
import { createExecutionAdmissionFence } from "../../packages/gateway/src/execution-admission-fence.js";
import { createManagedFeatureRestartCoordinator } from "../../packages/gateway/src/managed-feature-restart.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { SharedChatExecutionCoordinator, SharedChatRunPreparationError } from "../../packages/gateway/src/chat/shared-execution-coordinator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { createDiscussionOnlyChatExecutionGuard } from "../../packages/gateway/src/collaboration/chat-scope.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { createScopeRuntimeChatProviderAdapter } from "../../packages/gateway/src/collaboration/scope-runtime-chat-adapter.js";
import type { ScopeRuntimeSandboxManifest } from "@matrix-os/scope-runtime/protocol";
import {
  collaborationActors,
  collaborationExecutionEligibility,
  collaborationIds,
  createCollaborationTestDatabase,
  createRealCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";
const now = "2026-09-10T00:00:00.000Z";
const owner = { type: "personal" as const, ownerId: collaborationActors.owner };
const runtimeHandle = "runtime_22222222222222222222222222222222";
/**
 * S07: every shared dispatch acts for a collaborator, so the adapter is built with the
 * authoritative execution root the shared runtime resolves in production
 * (`shared-ai-runtime.ts`, "no manifest, no launch"). A dispatch without one fails closed.
 */
function sharedSandbox(scopeId: string, actorId: string): ScopeRuntimeSandboxManifest {
  return {
    version: 1,
    scopeHandle: `scope_${scopeId.replaceAll("-", "")}`,
    actorId,
    worktree: { hostPath: "/home/matrix/home/projects/shared-chat", mode: "rw", fingerprint: "a".repeat(64) },
    network: "none",
  };
}
/** The adapter now requires both collaborators; these cases assert other behaviour. */
const noRuntimes = { bind: () => undefined, release: () => undefined };
const noLoss = (): void => undefined;

describe("canonical shared Chat orchestration", () => {
  let fixture: CollaborationTestDatabase;
  let repository: ChatRepository;
  beforeEach(async () => {
    fixture = process.env.MATRIX_TEST_POSTGRES_URL
      ? await createRealCollaborationTestDatabase() : await createCollaborationTestDatabase();
    repository = new ChatRepository(fixture.db);
    await repository.bootstrap();
    await bootstrapCollaborationDatabase(fixture.db);
    await seedSharedChat();
  });
  afterEach(async () => fixture.destroy());
  it("claims only the selected scope and dispatches through its isolated adapter without personal resume", async () => {
    await repository.enqueueSharedQueuedTurn(owner, {
      chatId: collaborationIds.chat,
      scopeId: collaborationIds.scope,
      queuedTurnId: "qturn_shared_orchestrated",
      clientRequestId: "50000000-0000-4000-8000-000000000001",
      requestingActorId: collaborationActors.editor,
      acceptedAuthEpoch: 1,
      payloadHash: "a".repeat(64),
      expectedRevision: 1,
      parts: [{ type: "text", text: "Shared prompt" }],
      interactionMode: "default",
      permissionMode: "supervised",
      capabilitySnapshot: {
        revision: "scope-runtime-chat-v1-1", rootChat: true, attachments: [], resources: [], tools: [],
        approvals: false, userInput: false, resume: false, cancellation: true, steering: "none",
        worktrees: "none", interactionModes: ["default"], permissionModes: ["supervised"],
      },
      acceptedAt: now,
    });
    const client = {
      capability: () => ({
        available: true as const,
        profileId: "scope-runtime-chat-v1",
        executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }],
      }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", text: "Shared answer" })),
      stopRuntime: vi.fn(async () => ({ state: "stopped" })),
    };
    const personalGuard = vi.fn(async () => { throw new Error("personal path must stay fenced"); });
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      collaborationGuard: { assertPersonalExecutionAllowed: personalGuard },
      now: () => new Date(now),
    });
    await orchestrator.dispatchNextSharedQueued(
      owner,
      collaborationIds.chat,
      collaborationIds.scope,
      (execution) => {
        expect(execution).toMatchObject({
          scopeId: collaborationIds.scope,
          requestingActorId: collaborationActors.editor,
          executionGeneration: 7,
        });
        return createScopeRuntimeChatProviderAdapter({
          client,
          scopeId: execution.scopeId,
          executionGeneration: String(execution.executionGeneration),
          adapterId: "claude-code",
          harnessVersion: "2.1.301",
          sandbox: sharedSandbox(execution.scopeId, execution.requestingActorId),
          runtimes: noRuntimes,
          onLoss: noLoss,
        });
      },
    );
    await orchestrator.drain();
    expect(personalGuard).not.toHaveBeenCalled();
    const messages = await fixture.db.selectFrom("chat_messages")
      .select(["role", "actor_id", "purpose", "parts"])
      .where("chat_id", "=", collaborationIds.chat)
      .orderBy("seq")
      .execute();
    const runs = await fixture.db.selectFrom("chat_runs")
      .select(["status", "outcome"])
      .where("chat_id", "=", collaborationIds.chat)
      .execute();
    const requests = await repository.listSharedQueuedTurns(owner, collaborationIds.chat);
    const events = await fixture.db.selectFrom("collaboration_events")
      .select("event_type")
      .where("scope_id", "=", collaborationIds.scope)
      .orderBy("scope_seq")
      .execute();
    expect(client.createRuntime).toHaveBeenCalled();
    expect(client.runChat).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Shared prompt" }));
    expect(messages).toMatchObject([
      { role: "user", actor_id: collaborationActors.editor, purpose: "ai_request" },
      { role: "assistant", parts: [{ type: "text", text: "Shared answer" }] },
    ]);
    expect(runs).toMatchObject([{ status: "completed", outcome: "completed" }]);
    expect(requests).toMatchObject([{ state: "completed", runId: expect.any(String) }]);
    expect(events.map((event) => event.event_type)).toEqual([
      "chat.ai_request.accepted",
      "chat.ai_request.claimed",
      "run.activity",
      "run.message",
      "run.activity",
      "run.completed",
    ]);
    await expect(fixture.db.selectFrom("chat_outbox").selectAll()
      .where("chat_id", "=", collaborationIds.chat).execute()).resolves.toEqual([]);
  });
  it("keeps a shared run active when the provider reply arrives before cleanup is confirmed", async () => {
    await enqueueSharedRequest("qturn_unconfirmed_cleanup");
    const client = {
      capability: () => ({ available: true as const, profileId: "scope-runtime-chat-v1", executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }] }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", text: "Shared answer" })),
      stopRuntime: vi.fn(async () => { throw new Error("Supervisor unavailable"); }),
    };
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      now: () => new Date(now),
    });
    await orchestrator.dispatchNextSharedQueued(owner, collaborationIds.chat, collaborationIds.scope, execution =>
      createScopeRuntimeChatProviderAdapter({ client, scopeId: execution.scopeId,
        executionGeneration: String(execution.executionGeneration), adapterId: "claude-code", harnessVersion: "2.1.301",
        sandbox: sharedSandbox(execution.scopeId, execution.requestingActorId), runtimes: noRuntimes, onLoss: noLoss }));
    await orchestrator.drain();
    expect(client.stopRuntime).toHaveBeenCalledWith({ runtimeHandle });
    expect(await fixture.db.selectFrom("chat_runs").select(["status", "outcome"])
      .where("chat_id", "=", collaborationIds.chat).executeTakeFirstOrThrow()).toEqual({ status: "running", outcome: null });
  });
  it("holds an active grouped Matrix Bot run when cancel returns before hosted Stop proof", async () => {
    await enqueueSharedRequest("qturn_group_cancel_proof");
    const runId = "run_group_cancel_proof";
    const { chat: chatId, scope: scopeId } = collaborationIds;
    await repository.claimNextQueuedTurn(owner, { chatId, collaborationScopeId: scopeId, turnId: "cturn_group_cancel_proof",
      runId, messageId: "msg_group_cancel_proof", claimedAt: now });
    await repository.markRunRunning(owner, { chatId, runId, startedAt: now });
    const cancel = vi.fn(async () => undefined);
    const confirmSharedRuntimeStopped = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const coordinator = new SharedChatExecutionCoordinator({ repository, confirmSharedRuntimeStopped,
      isClosing: () => false, atCapacity: () => false, hasActiveRun: () => true,
      getActiveRun: () => ({ controller: new AbortController(), adapter: { ...adapter(async function* () {}), driverKind: "matrix_bot", cancel },
        owner, chatId, runId, sharedScopeId: scopeId, instanceId: "matrix_bot_default", completion: Promise.resolve() }),
      reserveDispatchSlot: () => undefined, releaseDispatchSlot: () => undefined, startDispatch: () => undefined,
    });
    await expect(coordinator.cancel(owner, scopeId, chatId, runId)).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
    expect(await fixture.db.selectFrom("chat_runs").select("status").where("id", "=", runId).executeTakeFirstOrThrow())
      .toEqual({ status: "running" });
    await coordinator.cancel(owner, scopeId, chatId, runId);
    expect(confirmSharedRuntimeStopped).toHaveBeenCalledWith(owner, scopeId, chatId, runId);
    expect(await fixture.db.selectFrom("chat_runs").select("outcome").where("id", "=", runId).executeTakeFirstOrThrow())
      .toEqual({ outcome: "aborted" });
  });
  it("settles a shared Bot cancellation with the dispatch that owns hosted Stop proof", async () => {
    await enqueueSharedRequest("qturn_group_cancel_race");
    const { chat: chatId, scope: scopeId } = collaborationIds;
    const claimNext = repository.claimNextQueuedTurn.bind(repository);
    vi.spyOn(repository, "claimNextQueuedTurn").mockImplementation(async (...args) => {
      const claimed = await claimNext(...args);
      if (!claimed) return null;
      const driverKind = "matrix_bot" as const;
      const instanceId = "matrix_bot_default";
      const selection = { instanceId, model: "auto" };
      await fixture.db.updateTable("chat_runs").set({ driver_kind: driverKind, instance_id: instanceId, selection: JSON.stringify(selection) })
        .where("id", "=", claimed.run.id).execute();
      return { ...claimed, run: { ...claimed.run, driverKind, instanceId, selection } };
    });
    const dispatch = Promise.withResolvers<{ runId: string; signal: AbortSignal }>();
    const stopped = Promise.withResolvers<void>();
    const cancelInvoked = Promise.withResolvers<void>();
    let hasProof = false;
    const confirmSharedRuntimeStopped = vi.fn(async () => hasProof);
    const activeAdapter = { ...adapter(async function* (input) {
      await input.recordSharedBotHostedLaunch!("possibly_submitted");
      const stoppedByUser = new Promise<void>(resolve => input.signal.addEventListener("abort", () => resolve(), { once: true }));
      dispatch.resolve({ runId: input.runId, signal: input.signal });
      await stoppedByUser;
      await stopped.promise;
      yield { type: "run.completed", outcome: "aborted" };
    }), driverKind: "matrix_bot" as const, cancel: vi.fn(async () => { cancelInvoked.resolve(); }) };
    const orchestrator = new CanonicalChatOrchestrator({ repository, catalog: { getCatalog: async () => catalog() }, adapters: new CanonicalChatProviderRegistry([]), confirmSharedRuntimeStopped });
    await orchestrator.dispatchNextSharedQueued(owner, chatId, scopeId, () => activeAdapter);
    const { runId, signal } = await dispatch.promise;
    const cancellation = orchestrator.cancelSharedRun(owner, scopeId, chatId, runId, { sharedRequestState: "interrupted" }).then(
      () => "settled", (error: unknown) => error instanceof Error ? error.message : "failed");
    try {
      await cancelInvoked.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(signal.aborted).toBe(true);
      expect(confirmSharedRuntimeStopped).not.toHaveBeenCalled();
    } finally {
      hasProof = true;
      stopped.resolve();
      await orchestrator.drain();
    }
    expect(await cancellation).toBe("settled");
    expect(await repository.listSharedQueuedTurns(owner, chatId)).toMatchObject([{ runId, state: "interrupted" }]);
    expect(await fixture.db.selectFrom("chat_runs").select("shared_bot_hosted_launch").where("id", "=", runId).executeTakeFirstOrThrow())
      .toEqual({ shared_bot_hosted_launch: "possibly_submitted" });
  });
  it("preserves an explicit unavailable request when the rollout fence changes after claim", async () => {
    await enqueueSharedRequest("qturn_policy_changed");
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      now: () => new Date(now),
    });
    await orchestrator.dispatchNextSharedQueued(
      owner,
      collaborationIds.chat,
      collaborationIds.scope,
      () => { throw new SharedChatRunPreparationError("unavailable"); },
    );
    const requests = await repository.listSharedQueuedTurns(owner, collaborationIds.chat);
    expect(requests).toMatchObject([{ id: "qturn_policy_changed", state: "unavailable" }]);
    await expect(fixture.db.selectFrom("chat_runs").select("outcome")
      .where("chat_id", "=", collaborationIds.chat).executeTakeFirstOrThrow())
      .resolves.toEqual({ outcome: "failed" });
  });
  it("marks an accepted shared request interrupted after gateway restart without replaying it", async () => {
    await enqueueSharedRequest("qturn_interrupted_restart");
    const claimed = await repository.claimNextQueuedTurn(owner, {
      chatId: collaborationIds.chat,
      collaborationScopeId: collaborationIds.scope,
      turnId: "cturn_interrupted_restart",
      runId: "run_interrupted_restart",
      messageId: "msg_interrupted_restart",
      claimedAt: now,
    });
    expect(claimed?.run.id).toBe("run_interrupted_restart");
    const sharedFence = Object.assign(new Error("Shared execution is fenced"), {
      code: "shared_execution_disabled",
    });
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      collaborationGuard: { assertPersonalExecutionAllowed: async () => { throw sharedFence; } },
      now: () => new Date(now),
    });
    await expect(orchestrator.reconcileActiveRuns(owner)).resolves.toBe(1);
    const requests = await repository.listSharedQueuedTurns(owner, collaborationIds.chat);
    expect(requests).toMatchObject([{ id: "qturn_interrupted_restart", state: "interrupted" }]);
  });

  it("keeps an orphaned started shared run active until its exact runtime is proven stopped", async () => {
    await enqueueSharedRequest("qturn_orphaned_execution");
    const runId = "run_orphaned_execution";
    const chatId = collaborationIds.chat;
    const scopeId = collaborationIds.scope;
    await repository.claimNextQueuedTurn(owner, { chatId, collaborationScopeId: scopeId,
      turnId: "cturn_orphaned_execution", runId, messageId: "msg_orphaned_execution", claimedAt: now });
    await repository.markRunRunning(owner, { chatId, runId, startedAt: now });
    const confirmSharedRuntimeStopped = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      collaborationGuard: { assertPersonalExecutionAllowed: async () => {
        throw Object.assign(new Error("Shared execution is fenced"), { code: "shared_execution_disabled" });
      } },
      confirmSharedRuntimeStopped,
      now: () => new Date(now),
    });
    expect(await orchestrator.reconcileActiveRuns(owner)).toBe(0);
    expect(confirmSharedRuntimeStopped).toHaveBeenCalledWith(owner, scopeId, chatId, runId);
    expect(await fixture.db.selectFrom("chat_runs").select("status").where("id", "=", runId).executeTakeFirstOrThrow())
      .toEqual({ status: "running" });
    expect(await orchestrator.reconcileActiveRuns(owner)).toBe(1);
    expect(await repository.listSharedQueuedTurns(owner, chatId))
      .toMatchObject([{ id: "qturn_orphaned_execution", state: "interrupted" }]);
  });
  it.each(["claim result", "adapter"])("owner reads preserve a live shared request while awaiting %s preparation", async boundary => {
    await enqueueSharedRequest("qturn_owner_read_during_preparation");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let preparing = false;
    if (boundary === "claim result") {
      const claim = repository.claimNextQueuedTurn.bind(repository);
      vi.spyOn(repository, "claimNextQueuedTurn").mockImplementation(async (...args) => {
        const result = await claim(...args);
        preparing = true; await gate;
        return result;
      });
    }
    const start = vi.fn(async function* () {
      yield { type: "assistant.delta" as const, delta: "Shared answer after owner read" };
      yield { type: "run.completed" as const, outcome: "completed" as const };
    });
    const orchestrator = new CanonicalChatOrchestrator({ repository,
      catalog: { getCatalog: async () => { throw new Error("Owner reads must not invoke personal providers"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      collaborationGuard: createDiscussionOnlyChatExecutionGuard(fixture.db), now: () => new Date(now) });
    const service = createCanonicalChatService(repository, { orchestrator });
    const dispatch = orchestrator.dispatchNextSharedQueued(owner, collaborationIds.chat, collaborationIds.scope, async () => {
      if (boundary === "adapter") { preparing = true; await gate; }
      return { driverKind: "claude_code", stateSchemaVersion: 1, parseState: value => value, serializeState: value => value, start };
    });
    try {
      await vi.waitFor(() => expect(preparing).toBe(true));
      const detail = await service.getDetail(owner, collaborationIds.chat, { limit: 200 });
      expect(detail?.runs[0]?.status).toBe("accepted");
      expect(await repository.listSharedQueuedTurns(owner, collaborationIds.chat)).toMatchObject([{ state: "claimed" }]);
      release(); await dispatch; await orchestrator.drain();
      expect(start).toHaveBeenCalledTimes(1);
      expect(await repository.listSharedQueuedTurns(owner, collaborationIds.chat)).toMatchObject([{ state: "completed" }]);
      const completed = await repository.getDetailPage(owner, collaborationIds.chat, { limit: 200 });
      expect(completed?.runs[0]?.status).toBe("completed");
      expect(completed?.messages.some(message => message.parts.some(part => part.type === "text"
        && part.text === "Shared answer after owner read"))).toBe(true);
    } finally {
      release(); await dispatch; await orchestrator.drain(); await orchestrator.close();
    }
  });
  it("preserves an interrupted request when isolated dispatch ends without a known completion", async () => {
    await enqueueSharedRequest("qturn_interrupted_dispatch");
    const client = {
      capability: () => ({
        available: true as const,
        profileId: "scope-runtime-chat-v1",
        executionGeneration: "7",
        supportedAdapters: [{ adapterId: "claude-code", harnessVersion: "2.1.301", workloads: ["chat_ai" as const] }],
      }),
      createRuntime: vi.fn(async () => ({ runtimeHandle, executionGeneration: "7", state: "running" as const })),
      runChat: vi.fn(async () => { throw new Error("transport interrupted"); }),
      stopRuntime: vi.fn(async () => ({ state: "stopped" })),
    };
    const orchestrator = new CanonicalChatOrchestrator({
      repository,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]),
      now: () => new Date(now),
    });
    await orchestrator.dispatchNextSharedQueued(
      owner,
      collaborationIds.chat,
      collaborationIds.scope,
      (execution) => createScopeRuntimeChatProviderAdapter({
        client,
        scopeId: execution.scopeId,
        executionGeneration: String(execution.executionGeneration),
        adapterId: "claude-code",
        harnessVersion: "2.1.301",
        sandbox: sharedSandbox(execution.scopeId, execution.requestingActorId),
        runtimes: noRuntimes,
        onLoss: noLoss,
      }),
    );
    await orchestrator.drain();
    const requests = await repository.listSharedQueuedTurns(owner, collaborationIds.chat);
    expect(requests).toMatchObject([{ id: "qturn_interrupted_dispatch", state: "interrupted" }]);
    expect(client.runChat).toHaveBeenCalledTimes(1);
  });
  it.each(["defer_restart", "shutdown"])("accounts for a claimed shared turn during asynchronous adapter preparation: %s", async mode => {
    await enqueueSharedRequest("qturn_pending_restart");
    const fence = createExecutionAdmissionFence();
    let release!: () => void, preparing = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const start = vi.fn(async function* () { yield { type: "run.completed" as const, outcome: "completed" as const }; });
    const orchestrator = new CanonicalChatOrchestrator({ repository, executionAdmissionFence: fence,
      catalog: { getCatalog: async () => { throw new Error("personal catalog must not be used"); } },
      adapters: new CanonicalChatProviderRegistry([]), now: () => new Date(now) });
    const dispatch = orchestrator.dispatchNextSharedQueued(owner, collaborationIds.chat, collaborationIds.scope, async () => {
      preparing = true; await gate;
      return { driverKind: "claude_code", stateSchemaVersion: 1, parseState: value => value, serializeState: value => value, start };
    });
    try {
      await vi.waitFor(() => expect(preparing).toBe(true));
      expect(orchestrator.activeCount).toBe(0); expect(orchestrator.pendingCount).toBe(1);
      expect(await repository.listSharedQueuedTurns(owner, collaborationIds.chat)).toMatchObject([{ state: "claimed" }]);
      if (mode === "shutdown") fence.close();
      else {
        vi.useFakeTimers(); const restart = vi.fn().mockResolvedValue(undefined);
        const coordinator = createManagedFeatureRestartCoordinator({ fence,
          isIdle: () => orchestrator.activeCount === 0 && orchestrator.pendingCount === 0, restart });
        coordinator.schedule(); await vi.advanceTimersByTimeAsync(2_000);
        expect(restart).not.toHaveBeenCalled(); vi.useRealTimers();
      }
      release(); await dispatch; await orchestrator.drain();
      expect(orchestrator.pendingCount).toBe(0);
      const runs = await fixture.db.selectFrom("chat_runs").select("status").where("chat_id", "=", collaborationIds.chat).execute();
      expect(runs).toEqual([{ status: mode === "shutdown" ? "failed" : "completed" }]);
      expect(await repository.listSharedQueuedTurns(owner, collaborationIds.chat)).toMatchObject([
        { state: mode === "shutdown" ? "interrupted" : "completed" },
      ]);
      expect(start).toHaveBeenCalledTimes(mode === "shutdown" ? 0 : 1);
    } finally { release(); vi.useRealTimers(); await dispatch.catch(error => { if (!(error instanceof Error)) throw error; }); await orchestrator.close(); }
  });
  it.each(["personal", "shared", "direct", "shared failure"])("reserves the last global slot during %s preparation", async kind => {
    let releasePreparation!: () => void;
    const preparation = new Promise<void>(resolve => { releasePreparation = resolve; });
    let releaseInitial!: () => void;
    const initial = new Promise<void>(resolve => { releaseInitial = resolve; });
    let preparing = false;
    const provider = adapter(async function* (input) {
      if (input.prompt === "initial") await initial;
      else await new Promise<void>(resolve => {
        if (input.signal.aborted) resolve();
        else input.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "run.completed", outcome: "completed" };
    });
    const orchestrator = new CanonicalChatOrchestrator({ repository,
      catalog: { getCatalog: async () => catalog() }, adapters: new CanonicalChatProviderRegistry([provider]) });
    const principal = { userId: owner.ownerId, source: "jwt" as const };
    const input = (index: number, text = "hold") => ({ clientRequestId: `req_slot_${index}_${text}`,
      baseRevision: 0, parts: [{ type: "text" as const, text }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default" as const, permissionMode: "supervised" as const });
    let dispatch: Promise<void> | undefined;
    try {
      for (let index = 0; index < 65; index += 1) {
        await repository.create(owner, { id: `chat_slot_${index}`, clientRequestId: `req_create_slot_${index}`, title: "Slot" });
        if (index < 63) await orchestrator.admitTurn(principal, owner, `chat_slot_${index}`, input(index));
      }
      if (kind === "direct") {
        await enqueueSharedRequest("qturn_wait_for_direct_slot");
        const admit = repository.admitTurn.bind(repository);
        vi.spyOn(repository, "admitTurn").mockImplementation(async (...args) => {
          if (args[1].chatId === "chat_slot_63") { preparing = true; await preparation; }
          return admit(...args);
        });
        dispatch = orchestrator.admitTurn(principal, owner, "chat_slot_63", input(63)).then(() => undefined);
        await vi.waitFor(() => expect(preparing).toBe(true));
        const createSharedAdapter = vi.fn(async () => ({ ...provider, driverKind: "claude_code" as const }));
        await orchestrator.dispatchNextSharedQueued(owner, collaborationIds.chat, collaborationIds.scope, createSharedAdapter);
        expect(createSharedAdapter).not.toHaveBeenCalled();
        expect(await repository.listSharedQueuedTurns(owner, collaborationIds.chat)).toMatchObject([{ state: "queued" }]);
      } else if (kind.startsWith("shared")) {
        await enqueueSharedRequest("qturn_shared_last_slot");
        dispatch = orchestrator.dispatchNextSharedQueued(owner, collaborationIds.chat, collaborationIds.scope, async () => {
          preparing = true;
          await preparation;
          if (kind === "shared failure") throw new SharedChatRunPreparationError("unavailable");
          return { ...provider, driverKind: "claude_code" as const };
        });
      } else {
        await orchestrator.admitTurn(principal, owner, "chat_slot_63", input(63, "initial"));
        await vi.waitFor(async () => expect((await repository.get(owner, "chat_slot_63"))?.activeRun?.status).toBe("running"));
        const record = (await repository.get(owner, "chat_slot_63"))!;
        await orchestrator.enqueueQueuedTurn(principal, owner, "chat_slot_63", {
          ...input(63, "queued"), baseRevision: record.chat.revision,
        });
        const claim = repository.claimNextQueuedTurn.bind(repository);
        vi.spyOn(repository, "claimNextQueuedTurn").mockImplementation(async (...args) => {
          const result = await claim(...args);
          if (result && args[1].chatId === "chat_slot_63") { preparing = true; await preparation; }
          return result;
        });
        releaseInitial();
      }
      await vi.waitFor(() => expect(preparing).toBe(true));
      expect(orchestrator.activeCount).toBe(63);
      await expect(orchestrator.admitTurn(principal, owner, "chat_slot_64", input(64)))
        .rejects.toMatchObject({ status: 503, safeError: { code: "run_unavailable" } });
      releasePreparation();
      await dispatch;
      if (kind === "shared failure") {
        expect(orchestrator.activeCount).toBe(63);
        await orchestrator.admitTurn(principal, owner, "chat_slot_64", input(64));
      }
      await vi.waitFor(() => expect(orchestrator.activeCount).toBe(64));
    } finally {
      releaseInitial(); releasePreparation(); await dispatch;
      await orchestrator.close();
    }
  }, 60_000);
  async function enqueueSharedRequest(queuedTurnId: string): Promise<void> {
    await repository.enqueueSharedQueuedTurn(owner, {
      chatId: collaborationIds.chat,
      scopeId: collaborationIds.scope,
      queuedTurnId,
      clientRequestId: crypto.randomUUID(),
      requestingActorId: collaborationActors.editor,
      acceptedAuthEpoch: 1,
      payloadHash: "b".repeat(64),
      expectedRevision: 1,
      parts: [{ type: "text", text: "Shared prompt" }],
      interactionMode: "default",
      permissionMode: "supervised",
      capabilitySnapshot: {
        revision: "scope-runtime-chat-v1-1", rootChat: true, attachments: [], resources: [], tools: [],
        approvals: false, userInput: false, resume: false, cancellation: true, steering: "none",
        worktrees: "none", interactionModes: ["default"], permissionModes: ["supervised"],
      },
      acceptedAt: now,
    });
  }
  async function seedSharedChat(): Promise<void> {
    await fixture.db.insertInto("chats").values({
      id: collaborationIds.chat, owner_type: "personal", owner_id: collaborationActors.owner,
      create_request_id: "req_shared_orchestrator", project_id: null, title: "Shared orchestrator",
      lifecycle: "active", attention: "none", revision: 1, message_count: 0,
      collaboration: JSON.stringify({ scopeId: collaborationIds.scope, mode: "shared_ai", executionFenced: true }),
      user_state: null, shell_state: null, fork_provenance: null, last_message_preview: null,
      current_selection: JSON.stringify({ instanceId: "claude_shared", model: "claude-opus-4-6" }),
      bound_driver_kind: "claude_code", bound_instance_id: "claude_shared",
      bound_at_turn_id: "cturn_shared_orchestrator_origin",
      created_at: now, updated_at: now,
    }).execute();
    await fixture.db.insertInto("collaboration_scopes").values({
      id: collaborationIds.scope, owner_type: "personal", owner_id: collaborationActors.owner,
      kind: "chat", resource_id: collaborationIds.chat, parent_scope_id: null, membership_mode: "direct",
      lifecycle: "shared", revision: 1, auth_epoch: 1, authority_runtime_id: collaborationIds.runtime,
      authority_generation: 1, execution_generation: 7,
      execution_eligibility: JSON.stringify(collaborationExecutionEligibility()),
      deleted_at: null, created_at: now, updated_at: now,
    }).execute();
    await fixture.db.insertInto("collaboration_members").values([
      member(collaborationActors.owner, "owner"), member(collaborationActors.editor, "editor"),
    ]).execute();
  }
});
function member(actorId: string, role: "owner" | "editor") {
  return {
    scope_id: collaborationIds.scope, actor_id: actorId, role, status: "accepted" as const,
    invitation_id: null, invited_by: collaborationActors.owner, accepted_at: now, expires_at: null,
    revision: 1, joined_at: now, updated_at: now,
  };
}
