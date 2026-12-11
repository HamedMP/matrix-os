/**
 * Spec 2789 §19 (ENG-767), WS-15 requirement 4: shared work already RUNNING when the owner stops
 * sharing is cancelled and drained by its scope and run through a durable, resumable marker, never by
 * an external call under database locks, and no private owner run starts on that Chat until it is fenced.
 * Faults detected: a running collaborator turn that keeps going (or continues under private owner
 * execution) after Stop, a drain lost on restart, and a private owner run admitted mid-drain.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { Kysely } from "kysely";
import { bootstrapBotDatabase, type OwnerBotDatabase } from "../../packages/gateway/src/bots/database.js";
import { createBotTasksRepository } from "../../packages/gateway/src/bots/repositories/tasks.js";
import type { ChatOwner } from "../../packages/gateway/src/chat/records.js";
import { ChatScopeStopDrain } from "../../packages/gateway/src/collaboration/chat-scope-stop-drain.js";
import { ScopeRuntimeClientError } from "../../packages/gateway/src/collaboration/scope-runtime-client.js";
import { recordSharedBotHostedLaunch } from "../../packages/gateway/src/collaboration/shared-bot-hosted-launch.js";
import { createGatewayCollaboration } from "../../packages/gateway/src/collaboration/wiring.js";
import { jsonb } from "../../packages/gateway/src/collaboration/repository-shared.js";
import { createSharedChatStopRecovery } from "../../packages/gateway/src/collaboration/shared-chat-stop-recovery.js";
import { mountGroupBotHostedStop } from "./collaboration-chat-hosted-stop-fixture.js";
import {
  actors,
  chatId,
  createStopHarness,
  now,
  organizationId,
  projectScopeId,
  queuedTurn,
  request,
  runtimeId,
  scopeId,
  seedSharedChat,
  stopPath,
  type StopHarness,
} from "./collaboration-chat-scope-stop-support.js";
import { allowAllOrganizationPrecondition, type CollaborationTestDatabase } from "./collaboration-test-support.js";

const runId = "run_shared_running";

async function seedRunningSharedRun(fixture: CollaborationTestDatabase): Promise<void> {
  await seedSharedChat(fixture);
  await fixture.db.insertInto("chat_turns").values({
    id: "cturn_shared_running", chat_id: chatId, client_request_id: "req_shared_running", base_message_seq: 2,
    input_message_id: "msg_shared_2", status: "running", created_at: now.toISOString(), updated_at: now.toISOString(),
  }).execute();
  await fixture.db.insertInto("chat_runs").values({
    id: runId, chat_id: chatId, turn_id: "cturn_shared_running", client_request_id: "req_shared_running", attempt: 1,
    driver_kind: "claude_code", instance_id: "claude_shared", selection: JSON.stringify({ instanceId: "claude_shared", model: "opus" }),
    interaction_mode: "default", permission_mode: "supervised", execution_root: null, execution_root_fingerprint: null,
    status: "running", outcome: null, started_at: now.toISOString(), completed_at: null, history_boundary_seq: 2,
    capability_snapshot: JSON.stringify({
      revision: "catalog_shared", rootChat: true, attachments: [], resources: [], tools: [], approvals: true,
      userInput: true, resume: true, cancellation: true, steering: "same_run", worktrees: "optional",
      interactionModes: ["default"], permissionModes: ["supervised"],
    }), created_at: now.toISOString(), updated_at: now.toISOString(),
  }).execute();
  await fixture.db.insertInto("chat_queued_turns").values(queuedTurn("qturn_shared_running", scopeId, actors.editor, "claimed", runId, 3))
    .execute();
}

async function finishRun(fixture: CollaborationTestDatabase, status: "aborted" | "failed"): Promise<void> {
  await fixture.db.updateTable("chat_runs").set({ status, outcome: status, completed_at: now.toISOString() })
    .where("id", "=", runId).execute();
}

describe("Stop sharing drains shared work that was already running", () => {
  let harness: StopHarness;
  let drain: ChatScopeStopDrain;
  let restarted: ChatScopeStopDrain | undefined;
  let hosted: Awaited<ReturnType<typeof mountGroupBotHostedStop>> | undefined;

  afterEach(async () => {
    await drain?.shutdown();
    await restarted?.shutdown();
    await hosted?.close();
    restarted = undefined;
    hosted = undefined;
    await harness.close();
  });

  async function setUp(deps: Pick<ConstructorParameters<typeof ChatScopeStopDrain>[0], "cancelSharedRun" | "reconcileOwnerRuns">) {
    harness = await createStopHarness({
      seed: seedRunningSharedRun,
      routeOptions: ({ fixture }) => {
        drain = new ChatScopeStopDrain({ db: fixture.db, now: () => now, startTimer: false, ...deps });
        return { chatScopeStopDrain: drain, teamChatSharesEnabled: async () => true };
      },
    });
  }

  const stop = (index = 1) => harness.signedJson({
    actorId: actors.owner, scopeId, method: "POST", path: stopPath,
    body: { clientRequestId: request(index), expectedRevision: "1" },
  });
  const owner: ChatOwner = { type: "personal", ownerId: actors.owner };

  it("re-shares the kept Chat after a claimed shared turn has completed", async () => {
    const cancelSharedRun = vi.fn(async () => undefined);
    await setUp({ cancelSharedRun });
    // This case has no pending private work. Stop intentionally leaves private queue rows alone.
    await harness.fixture.db.updateTable("chat_queued_turns").set({ status: "cancelled", cancelled_at: now })
      .where("id", "=", "qturn_owner_private").execute();
    await harness.chatRepository.finishRun(owner, { chatId, runId, outcome: "completed", completedAt: now.toISOString() });
    const claimed = await harness.fixture.db.selectFrom("chat_queued_turns").select("status")
      .where("claimed_run_id", "=", runId).executeTakeFirstOrThrow();
    expect(claimed.status).toBe("claimed");
    expect((await stop()).status).toBe(200);
    expect(cancelSharedRun).not.toHaveBeenCalled();

    const scopePath = `/api/collaboration/runtimes/${runtimeId}/scopes`;
    const preflight = await harness.signedJson({ actorId: actors.owner, method: "POST", path: `${scopePath}/preflight`,
      body: { kind: "chat", resourceId: chatId, organizationId } });
    expect(preflight.status).toBe(200);
    const reply = await preflight.json() as { eligible: boolean; resourceRevision: string; confirmationToken?: string };
    expect(reply).toMatchObject({ eligible: true });
    const reshared = await harness.signedJson({ actorId: actors.owner, method: "POST", path: scopePath,
      body: { kind: "chat", resourceId: chatId, organizationId, clientRequestId: request(101),
        expectedRevision: reply.resourceRevision, confirmationToken: reply.confirmationToken } });
    expect(reshared.status).toBe(201);
    expect(await reshared.json()).toMatchObject({ id: scopeId, authorityGeneration: "3" });
  });

  it("keeps a past collaborator turn out of private Retry after Stop", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => undefined) });
    const turnId = "cturn_shared_running";
    await harness.fixture.db.updateTable("chat_queued_turns").set({ claimed_turn_id: turnId })
      .where("claimed_run_id", "=", runId).execute();
    await harness.fixture.db.updateTable("chats").set({ bound_driver_kind: "claude_code", bound_instance_id: "claude_shared" })
      .where("id", "=", chatId).execute();
    await harness.chatRepository.finishRun(owner, { chatId, runId, outcome: "failed", completedAt: now.toISOString() });
    expect((await stop()).status).toBe(200);
    const record = (await harness.chatRepository.get(owner, chatId))!;
    const original = (await harness.chatRepository.getTurnRunContext(owner, chatId, turnId))!;
    expect(original.message.actorId).toBe(actors.editor);
    await expect(harness.chatRepository.admitRetry(owner, {
      chatId, turnId, clientRequestId: "req_retry_shared_privately", baseRevision: record.chat.revision,
      run: {
        ...original.latestRun, id: "run_retry_shared_privately", attempt: 2, status: "accepted",
        outcome: undefined, startedAt: undefined, completedAt: undefined,
      },
    })).rejects.toMatchObject({ name: "ChatConflictError" });
    expect(await harness.fixture.db.selectFrom("chat_runs").select("id").where("turn_id", "=", turnId).execute())
      .toEqual([{ id: runId }]);
  });

  it("cancels the running shared run by scope and run after the commit, then lifts the fence", async () => {
    const observed: Array<{ lifecycle: string; marker: string; ownerFenced: boolean }> = [];
    await setUp({
      cancelSharedRun: vi.fn(async (actor, cancelScopeId, cancelChatId, cancelRunId, options) => {
        // The stop is already committed when the external cancel runs: no stop transaction is open,
        // and the owner's private runs are fenced until the drain completes.
        const scope = await harness.fixture.db.selectFrom("collaboration_scopes").select("lifecycle")
          .where("id", "=", scopeId).executeTakeFirstOrThrow();
        const marker = await harness.fixture.db.selectFrom("collaboration_operations").select("status")
          .where("operation_kind", "=", "scope.stop").executeTakeFirstOrThrow();
        const ownerFenced = await harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)
          .then(() => false, () => true);
        observed.push({ lifecycle: scope.lifecycle, marker: marker.status, ownerFenced });
        expect([actor, cancelScopeId, cancelChatId, cancelRunId, options])
          .toEqual([owner, scopeId, chatId, runId, { sharedRequestState: "interrupted" }]);
        await finishRun(harness.fixture, "aborted");
      }),
    });

    const response = await stop();
    expect(response.status).toBe(200);
    expect(observed).toEqual([{ lifecycle: "private", marker: "accepted", ownerFenced: true }]);
    expect((await harness.fixture.db.selectFrom("chats").select("collaboration")
      .where("id", "=", chatId).executeTakeFirstOrThrow()).collaboration).toBeNull();
    expect((await harness.fixture.db.selectFrom("collaboration_operations").select("status")
      .where("operation_kind", "=", "scope.stop").executeTakeFirstOrThrow()).status).toBe("completed");
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
  });

  it("keeps the Chat fenced while work is still running and resumes the drain after a restart", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Shared Run unavailable"); }) });
    const response = await stop();
    expect(response.status).toBe(200);
    const receipt = await response.json();

    // Collaborators are already out; the owner's Chat is fenced with a generic busy answer.
    await expect(harness.authority.authorize({ scopeId, actorId: actors.editor, action: "read" }))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId))
      .rejects.toMatchObject({ status: 503, safeError: { code: "run_unavailable", retryable: true } });
    expect((await harness.fixture.db.selectFrom("collaboration_operations").select("status")
      .where("operation_kind", "=", "scope.stop").executeTakeFirstOrThrow()).status).toBe("accepted");

    // The same request replays the committed receipt while the drain is pending.
    const replay = await stop();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(receipt);

    // After a restart nothing executes the run any more: the orchestrator settles it as interrupted.
    const reconcileOwnerRuns = vi.fn(async (actor: ChatOwner) => {
      expect(actor).toEqual(owner);
      await finishRun(harness.fixture, "failed");
    });
    restarted = new ChatScopeStopDrain({
      db: harness.fixture.db, now: () => now, startTimer: false,
      cancelSharedRun: vi.fn(async () => { throw new Error("Shared Run unavailable"); }), reconcileOwnerRuns,
      confirmOrphanedRunStopped: vi.fn(async () => true),
    });
    expect(await restarted.recoverPending()).toEqual({ completed: 1, pending: 0 });
    expect(reconcileOwnerRuns).toHaveBeenCalledOnce();
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
    expect(await restarted.recoverPending()).toEqual({ completed: 0, pending: 0 });
  });

  it("keeps the fence after orphan reconciliation until the supervisor confirms runtime shutdown", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Dispatch no longer registered"); }) });
    const stopBoundRuntime = vi.fn()
      .mockRejectedValueOnce(new ScopeRuntimeClientError("runtime_unavailable"))
      .mockRejectedValueOnce(new ScopeRuntimeClientError("runtime_not_found"))
      .mockResolvedValueOnce({ runtimeHandle: `runtime_${"a".repeat(32)}`, executionGeneration: "2", state: "stopped" })
      .mockResolvedValueOnce({ runtimeHandle: `runtime_${"a".repeat(32)}`, executionGeneration: "1", state: "stopped" });
    const confirmOrphanedRunStopped = createSharedChatStopRecovery({
      db: harness.fixture.db, repository: harness.chatRepository, client: { stopBoundRuntime },
    });
    restarted = new ChatScopeStopDrain({
      db: harness.fixture.db, now: () => now, startTimer: false,
      cancelSharedRun: vi.fn(async () => { throw new Error("Dispatch no longer registered"); }),
      confirmOrphanedRunStopped,
    });

    const runtimeHandle = `runtime_${"a".repeat(32)}`;
    await harness.chatRepository.updateAdapterState(owner, {
      chatId, runId, driverKind: "claude_code", instanceId: "claude_shared", schemaVersion: 1,
      state: { runtimeHandle, executionGeneration: "1" },
    });
    expect((await stop()).status).toBe(200);
    // A restart may settle the orphaned run before the durable Stop sweep sees its marker.
    await finishRun(harness.fixture, "failed");
    await expect(confirmOrphanedRunStopped(owner, projectScopeId, chatId, runId)).resolves.toBe(false);
    await expect(confirmOrphanedRunStopped({ type: "personal", ownerId: actors.editor }, scopeId, chatId, runId))
      .resolves.toBe(false);
    expect(stopBoundRuntime).not.toHaveBeenCalled();
    expect(await restarted.recoverPending()).toEqual({ completed: 0, pending: 1 });
    expect(stopBoundRuntime).toHaveBeenCalledWith({ binding: { ownerType: owner.type, ownerId: owner.ownerId,
      scopeHandle: `scope_${scopeId.replaceAll("-", "")}`, chatId, runId }, known: { runtimeHandle, executionGeneration: "1" } });
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId))
      .rejects.toMatchObject({ status: 503 });
    expect(await restarted.recoverPending()).toEqual({ completed: 0, pending: 1 });
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId))
      .rejects.toMatchObject({ status: 503 });
    expect(await restarted.recoverPending()).toEqual({ completed: 0, pending: 1 });
    expect(await restarted.recoverPending()).toEqual({ completed: 1, pending: 0 });
    expect(stopBoundRuntime).toHaveBeenCalledTimes(4);
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
  });

  it("releases a never-started Chat Stop after canonical cancellation without hosted proof", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Dispatch no longer registered"); }) });
    await harness.fixture.db.updateTable("chat_runs").set({ status: "accepted", started_at: null }).where("id", "=", runId).execute();
    expect((await stop()).status).toBe(200);
    await harness.chatRepository.finishRun(owner, { chatId, runId, outcome: "aborted", sharedRequestState: "interrupted", completedAt: now.toISOString() });
    const stopBoundRuntime = vi.fn(async () => { throw new Error("Never-started run has no runtime binding"); });
    const confirmOrphanedRunStopped = createSharedChatStopRecovery({ db: harness.fixture.db, repository: harness.chatRepository, client: { stopBoundRuntime } });
    restarted = new ChatScopeStopDrain({ db: harness.fixture.db, now: () => now, startTimer: false, confirmOrphanedRunStopped });
    expect(await restarted.recoverPending()).toEqual({ completed: 1, pending: 0 });
    expect(stopBoundRuntime).not.toHaveBeenCalled();
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
  });

  it.each(["accepted", "preparing"] as const)("recovers Stop for a grouped Bot whose durable dispatch is %s and has not reached the host", async (phase) => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Gateway restarted before provider admission"); }) });
    const botDb = harness.fixture.db as unknown as Kysely<OwnerBotDatabase>;
    await bootstrapBotDatabase(botDb);
    const selection = { instanceId: "matrix_bot_default", model: "auto" };
    await harness.fixture.db.updateTable("chat_runs").set({ status: "accepted", started_at: null, driver_kind: "matrix_bot",
      instance_id: selection.instanceId, selection: JSON.stringify(selection) }).where("id", "=", runId).execute();
    const start = { chatId, runId, startedAt: now.toISOString(), trackSharedBotLaunch: true as const };
    if (phase === "preparing") await harness.chatRepository.markRunRunning(owner, start);
    expect((await stop()).status).toBe(200);
    const stopBoundRuntime = vi.fn(async () => { throw new Error("A launch could not have reached the host"); });
    const confirmOrphanedRunStopped = createSharedChatStopRecovery({ db: harness.fixture.db, repository: harness.chatRepository, client: { stopBoundRuntime } });
    await expect(confirmOrphanedRunStopped(owner, scopeId, chatId, runId)).resolves.toBe(true);
    if (phase === "accepted") await harness.chatRepository.markRunRunning(owner, start);
    await expect(recordSharedBotHostedLaunch(harness.chatRepository.kysely, { owner, scopeId, chatId, runId }, "possibly_submitted"))
      .rejects.toThrow("Shared Bot launch is fenced");
    const reconcileOwnerRuns = async () => {
      await harness.chatRepository.finishRun(owner, { chatId, runId, outcome: "aborted", sharedRequestState: "interrupted", completedAt: now.toISOString() });
    };
    restarted = new ChatScopeStopDrain({ db: harness.fixture.db, now: () => now, startTimer: false, confirmOrphanedRunStopped, reconcileOwnerRuns });
    expect(await restarted.recoverPending()).toEqual({ completed: 1, pending: 0 });
    expect(stopBoundRuntime).not.toHaveBeenCalled();
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
  });

  it.each(["retained", "removed"] as const)("recovers a %s run ID on mounted startup without Shared AI", async (marker) => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Gateway restarted before provider admission"); }) });
    const botDb = harness.fixture.db as unknown as Kysely<OwnerBotDatabase>;
    await bootstrapBotDatabase(botDb);
    const selection = { instanceId: "matrix_bot_default", model: "auto" };
    await harness.fixture.db.updateTable("chat_runs").set({ status: "accepted", started_at: null, driver_kind: "matrix_bot",
      instance_id: selection.instanceId, selection: JSON.stringify(selection) }).where("id", "=", runId).execute();
    await harness.chatRepository.markRunRunning(owner, { chatId, runId, startedAt: now.toISOString(), trackSharedBotLaunch: true });
    expect((await stop()).status).toBe(200);
    if (marker === "removed") {
      const confirmOrphanedRunStopped = createSharedChatStopRecovery({ db: harness.fixture.db, repository: harness.chatRepository, client: {
        stopBoundRuntime: async () => { throw new Error("An unsubmitted run must use database proof"); },
      } });
      // A previous gateway confirmed Stop and exited before reconciling its canonical run.
      expect(await confirmOrphanedRunStopped(owner, scopeId, chatId, runId)).toBe(true);
      await simulateEarlierGatewayClearedRunIds();
      const active = await harness.fixture.db.selectFrom("chat_runs").select("status").where("id", "=", runId).executeTakeFirstOrThrow();
      expect(active.status).toBe("running");
    }
    const gateway = await createGatewayCollaboration({
      db: harness.fixture.db,
      chatRepository: harness.chatRepository,
      organizationPrecondition: allowAllOrganizationPrecondition,
      config: { runtimeId, activeKeyId: "key-1", proofKeys: { "key-1": "a".repeat(32) },
        platformBaseUrl: "https://platform.invalid", serviceToken: "t".repeat(32) },
      resolveParticipant: async (actorId) => ({ actorId, displayName: actorId }),
      outboxFetch: async () => new Response(null, { status: 204 }),
      startTimers: false,
    });
    try {
      expect(gateway.sharedAiCapability).toBeUndefined();
      gateway.register({ app: new Hono(), upgradeWebSocket: (() => () => new Response(null, { status: 501 })) as unknown as UpgradeWebSocket });
      await vi.waitFor(async () => {
        expect(await harness.fixture.db.selectFrom("chat_runs").select("outcome").where("id", "=", runId).executeTakeFirstOrThrow())
          .toEqual({ outcome: "aborted" });
        await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
      }, { timeout: 2_000 });
    } finally {
      await gateway.shutdown();
    }
  });

  async function simulateEarlierGatewayClearedRunIds() {
    const operation = harness.fixture.db.selectFrom("collaboration_operations").select("result_ref")
      .where("scope_id", "=", scopeId).where("operation_kind", "=", "scope.stop");
    const { result_ref: ref } = await operation.executeTakeFirstOrThrow();
    expect(ref).toMatchObject({ pendingRuns: [{ chatId, runId }] });
    await harness.fixture.db.updateTable("collaboration_operations").set({ result_ref: jsonb({ ...ref as object, pendingRuns: [] }) })
      .where("scope_id", "=", scopeId).where("operation_kind", "=", "scope.stop").executeTakeFirstOrThrow();
    expect((await operation.executeTakeFirstOrThrow()).result_ref).toMatchObject({ pendingRuns: [] });
  }

  it("replays a persisted hosted Stop after restart with an empty marker and no Shared AI", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Gateway restarted after dispatch"); }) });
    const botDb = harness.fixture.db as unknown as Kysely<OwnerBotDatabase>;
    await bootstrapBotDatabase(botDb);
    const selection = { instanceId: "matrix_bot_default", model: "auto" };
    await harness.fixture.db.updateTable("chat_runs").set({ driver_kind: "matrix_bot", instance_id: selection.instanceId,
      selection: JSON.stringify(selection), shared_bot_hosted_launch: "possibly_submitted" }).where("id", "=", runId).execute();
    const botId = "bot_0123456789abcdef";
    const tasks = createBotTasksRepository(botDb);
    const task = await tasks.create({ ownerId: owner.ownerId, chatId, botId, now: now.toISOString() });
    await tasks.transition({ ownerId: owner.ownerId, taskId: task.taskId, baseRevision: task.revision, to: "running", runId, now: now.toISOString() });
    const binding = { ownerType: owner.type, ownerId: owner.ownerId, chatId, runId,
      scopeHandle: `scope_${createHash("sha256").update(`bot-group:${owner.ownerId}:${scopeId}:${chatId}:${botId}`).digest("hex").slice(0, 32)}` };
    hosted = await mountGroupBotHostedStop(binding);
    expect((await stop()).status).toBe(200);
    await hosted.exit();
    await expect(hosted.client.stopBoundRuntime({ binding })).resolves.toMatchObject({ state: "stopped", executionGeneration: "7" });
    await simulateEarlierGatewayClearedRunIds();
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).rejects.toMatchObject({ status: 503 });

    const gateway = await createGatewayCollaboration({
      db: harness.fixture.db, chatRepository: harness.chatRepository, organizationPrecondition: allowAllOrganizationPrecondition,
      config: { runtimeId, activeKeyId: "key-1", proofKeys: { "key-1": "a".repeat(32) }, platformBaseUrl: "https://platform.invalid", serviceToken: "t".repeat(32) },
      resolveParticipant: async (actorId) => ({ actorId, displayName: actorId }), outboxFetch: async () => new Response(null, { status: 204 }), startTimers: false,
    });
    try {
      expect(gateway.sharedAiCapability).toBeUndefined();
      gateway.register({ app: new Hono(), chatStopRuntime: hosted.client,
        upgradeWebSocket: (() => () => new Response(null, { status: 501 })) as unknown as UpgradeWebSocket });
      await vi.waitFor(async () => {
        const run = await harness.fixture.db.selectFrom("chat_runs").select("outcome").where("id", "=", runId).executeTakeFirstOrThrow();
        expect(run.outcome).toBe("aborted");
        await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
      }, { timeout: 2_000 });
      expect((await harness.fixture.db.selectFrom("chat_queued_turns").select("status").where("claimed_run_id", "=", runId)
        .executeTakeFirstOrThrow()).status).toBe("interrupted");
      expect((await tasks.get({ ownerId: owner.ownerId, taskId: task.taskId }))?.status).toBe("failed");
      expect(hosted.stopCommands()).toBe(1);
    } finally {
      await gateway.shutdown();
    }
  });

  it("holds the mounted Stop fence for a Matrix Bot with a lost launch acknowledgement until its hosted cgroup drains", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => { throw new Error("Dispatch no longer registered"); }) });
    const botDb = harness.fixture.db as unknown as Kysely<OwnerBotDatabase>;
    await bootstrapBotDatabase(botDb);
    const selection = { instanceId: "matrix_bot_default", model: "auto" };
    await harness.fixture.db.updateTable("chat_runs").set({ driver_kind: "matrix_bot", instance_id: selection.instanceId,
      selection: JSON.stringify(selection) })
      .where("id", "=", runId).execute();
    const botId = "bot_0123456789abcdef";
    const binding = { ownerType: owner.type, ownerId: owner.ownerId, chatId, runId,
      scopeHandle: `scope_${createHash("sha256").update(`bot-group:${owner.ownerId}:${scopeId}:${chatId}:${botId}`).digest("hex").slice(0, 32)}` };
    const stopBoundRuntime = vi.fn((request: Parameters<NonNullable<typeof hosted>["client"]["stopBoundRuntime"]>[0]) => {
      if (!hosted) throw new Error("Stop proof requested without a matching Bot task");
      return hosted.client.stopBoundRuntime(request);
    });
    const confirmOrphanedRunStopped = createSharedChatStopRecovery({
      db: harness.fixture.db, repository: harness.chatRepository, client: { stopBoundRuntime },
    });
    expect(await confirmOrphanedRunStopped(owner, scopeId, chatId, runId)).toBe(false);
    expect(stopBoundRuntime).not.toHaveBeenCalled();

    const tasks = createBotTasksRepository(botDb);
    await harness.fixture.db.updateTable("chat_runs").set({ shared_bot_hosted_launch: "not_submitted" }).where("id", "=", runId).execute();
    await recordSharedBotHostedLaunch(harness.chatRepository.kysely, { owner, scopeId, chatId, runId }, "possibly_submitted");
    const task = await tasks.create({ ownerId: owner.ownerId, chatId, botId, now: now.toISOString() });
    await tasks.transition({ ownerId: owner.ownerId, taskId: task.taskId, baseRevision: task.revision,
      to: "running", runId, now: now.toISOString() });
    hosted = await mountGroupBotHostedStop(binding);
    const response = await stop();
    expect(response.status, await response.text()).toBe(200);
    await finishRun(harness.fixture, "failed");
    restarted = new ChatScopeStopDrain({ db: harness.fixture.db, now: () => now, startTimer: false, confirmOrphanedRunStopped });
    expect(await restarted.recoverPending()).toEqual({ completed: 0, pending: 1 });
    expect(stopBoundRuntime).toHaveBeenCalledExactlyOnceWith({ binding });
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).rejects.toMatchObject({ status: 503 });

    await hosted.exit();
    expect(await restarted.recoverPending()).toEqual({ completed: 1, pending: 0 });
    expect(stopBoundRuntime).toHaveBeenCalledTimes(2);
    expect(hosted.stopCommands()).toBe(2);
    await expect(hosted.client.stopBoundRuntime({ binding })).resolves.toMatchObject({ state: "stopped", executionGeneration: "7" });
    expect(hosted.stopCommands()).toBe(2);
    await expect(tasks.get({ ownerId: owner.ownerId, taskId: task.taskId })).resolves.toMatchObject({ status: "failed" });
    await expect(harness.chatScope.assertPersonalExecutionAllowed(owner, chatId)).resolves.toBeUndefined();
  });

  it("does not finalize while a run is still active even if the cancel call returned", async () => {
    await setUp({ cancelSharedRun: vi.fn(async () => undefined) });
    expect((await stop()).status).toBe(200);
    const operation = await harness.fixture.db.selectFrom("collaboration_operations").select(["status", "result_ref"])
      .where("operation_kind", "=", "scope.stop").executeTakeFirstOrThrow();
    expect(operation.status).toBe("accepted");
    expect(operation.result_ref).toMatchObject({ pendingRuns: [{ chatId, runId }] });
    await finishRun(harness.fixture, "aborted");
    expect(await drain.recoverPending()).toEqual({ completed: 1, pending: 0 });
  });
});
