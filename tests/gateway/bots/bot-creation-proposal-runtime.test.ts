import { randomUUID } from "node:crypto";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText } from "@earendil-works/pi-ai";
import { runBotTurn } from "../../../packages/bot-runtime/src/loop.js";
import { createBotBrokerActions } from "../../../packages/gateway/src/bots/broker-actions.js";
import { createBotToolDispatcher } from "../../../packages/gateway/src/bots/tool-dispatcher.js";
import { createBotSessionsRepository } from "../../../packages/gateway/src/bots/repositories/sessions.js";
import { createBotCheckpointsRepository } from "../../../packages/gateway/src/bots/repositories/checkpoints.js";
import { createManagedPiSessionsRepository } from "../../../packages/gateway/src/chat/managed-pi-sessions.js";
import { createManagedPiCheckpointsRepository } from "../../../packages/gateway/src/chat/managed-pi-checkpoints.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { BotCreationSnapshotSchema, projectChatBotCreationResponse, CanonicalChatDetailResponseSchema, CanonicalChatTurnAdmissionResponseSchema } from "@matrix-os/contracts";
import { createBotTools } from "../../../packages/bot-runtime/src/tools.js";
import { ChatAgentContext } from "../../../packages/gateway/src/chat/agent-context.js";
import { createManagedPiOwnerTools } from "../../../packages/gateway/src/chat/managed-pi-owner-tools.js";
import { createManagedPiAdmission } from "../../../packages/gateway/src/chat/managed-pi-admission.js";
import { createManagedPiRuntime } from "../../../packages/gateway/src/chat/managed-pi-runtime.js";
import { managedPiChatInstances } from "../../../packages/gateway/src/chat/managed-chat-catalog.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatRoutes } from "../../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../../packages/gateway/src/chat/service.js";
import { bootstrapChatSharing } from "../../../packages/gateway/src/chat/sharing.js";
import { DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY, type RequestPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { BotRuntimeRegistry } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { makeAiProviderSnapshot } from "../../fixtures/ai-provider-snapshot.js";
import { OWNER, createBotStateDatabase, createRealBotStateDatabase } from "./bot-state-support.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { sql, type Kysely } from "kysely";
import type { ScopeRuntimeHost } from "../../../packages/gateway/src/scope-runtime-host/index.js";
import type { BotBrokerClient } from "../../../packages/bot-runtime/src/broker-client.js";

it.each([
  { flow: "interactive draft", intent: "reply", activity: "bot.draft.proposed", tool: "propose_bot_draft", args: { patch: { name: "Planner", instructions: "Help plan the day." } } },
  { flow: "legacy draft", intent: undefined, activity: "bot.draft.proposed", tool: "propose_bot_draft", args: { patch: { name: "Planner", instructions: "Help plan the day." } } },
  { flow: "interactive question", intent: "reply", activity: "bot.setup.question", tool: "ask_bot_setup_question", args: { question: "Which days should the brief cover?", suggestedReplies: ["Weekdays", "Every day"] } },
  { flow: "integration request", intent: "reply", activity: "bot.connection.requested", tool: "show_connection_setup", args: { resource: { kind: "integration", service: "linear" } } },
  { flow: "MCP request", intent: "reply", activity: "bot.connection.requested", tool: "show_connection_setup", args: { resource: { kind: "mcp" } } },
  { flow: "named MCP request", intent: "reply", activity: "bot.connection.requested", tool: "show_connection_setup", args: { resource: { kind: "mcp", name: "Internal Docs" } } },
] as const)("carries an admitted $flow through the runtime, canonical persistence and owner wire readback", async fixture => {
  // Deterministic tool fixture exercises the production bridge; it is not model/live acceptance.
  const { db, destroy } = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealBotStateDatabase() : createBotStateDatabase());
  const home = await mkdtemp(join(tmpdir(), "bot-creation-proposal-"));
  const lifetime = new AbortController(); const registry = new BotRuntimeRegistry();
  const providerSnapshot = makeAiProviderSnapshot();
  const model = fauxProvider({ models: [{ id: "claude-sonnet-5", input: ["text"], contextWindow: 128000, maxTokens: 8192 }] });
  const contexts: string[] = [];
  model.setResponses([
    fauxAssistantMessage(fauxToolCall(fixture.tool, fixture.args, { id: "setup_event" }), { stopReason: "toolUse" }),
    fixture.flow === "interactive draft"
      ? fauxAssistantMessage(fauxText(""), { stopReason: "error", errorMessage: "provider unavailable during redundant follow-up" })
      : fauxAssistantMessage(fauxText("I have the details.")),
  ].map(response => context => { contexts.push(JSON.stringify(context)); return response; }));
  let generation = 0;
  const createRuntime = vi.fn(async (input: unknown) => { void input; return { runtimeHandle: `runtime_${(++generation).toString(16).padStart(32, "0")}`, executionGeneration: "1", state: "running" }; });
  const host = { available: true, client: { createRuntime, renewRuntime: vi.fn(async () => undefined),
    stopRuntime: vi.fn(async ({ runtimeHandle }: { runtimeHandle: string }) => ({ runtimeHandle, executionGeneration: "1", state: "stopped" as const })),
    runBot: async (request: { runtimeHandle: string; executionGeneration: string; command: { runId: string } }) => {
    const binding = registry.lookupRun({ ...request, runId: request.command.runId });
    if (!binding || !("kind" in binding)) throw new Error("Missing managed binding");
    const spec = await runtime.runs.loadRunSpec(binding);
    expect(spec.capabilities).toEqual(["bot.creation.propose"]);
    expect(spec.systemPrompt).toContain("configure a Bot creation draft");
    expect(spec.turn).toMatchObject({ text: expect.stringContaining("creation_runtime") });
    const call = async (body: Record<string, unknown>) => {
      const frame = { version: 1, requestId: randomUUID(), runtimeHandle: binding.runtimeHandle, executionGeneration: binding.executionGeneration, runId: binding.runId, ...body };
      const reply = await actions.handleFrame(frame);
      if (!reply?.ok) throw new Error("Setup bridge rejected " + body.action);
      return reply.result;
    };
    const broker: BotBrokerClient = {
      loadSession: () => call({ action: "bot.session.load" }) as never,
      saveSession: session => call({ action: "bot.session.save", session }) as never,
      event: async event => { await call({ action: "bot.event", event }); },
      tool: tool => call({ action: "bot.tool", tool }) as never,
    };
    const reply = await runBotTurn({ command: { ...spec, version: 1, kind: "bot.run", runId: binding.runId }, broker,
      bridgeOrigin: "http://127.0.0.1:41000", route: { provider: model.provider, model: model.getModel() } });
    if (reply.toolActions === 0) return { ok: true, reply };
    await vi.waitFor(async () => expect((await repository.getDetailPage({ type: "personal", ownerId: OWNER }, binding.chatId, { limit: 100 }))!.activities.some(activity => activity.type === fixture.activity)).toBe(true), { timeout: 5000 });
    const persisted = (await repository.getDetailPage({ type: "personal", ownerId: OWNER }, binding.chatId, { limit: 100 }))!.activities.find(activity => activity.type === fixture.activity)!;
    await expect(repository.appendRunActivities({ type: "personal", ownerId: OWNER }, binding.chatId, binding.runId,
      [{ ...persisted, id: "activity_second", proposalId: "proposal_second" } as typeof persisted])).rejects.toThrow();
    expect(await repository.appendRunActivities({ type: "personal", ownerId: OWNER }, binding.chatId, binding.runId, [persisted])).toBe(0);
    return { ok: true, reply };
  } } } as unknown as ScopeRuntimeHost;
  const admission = createManagedPiAdmission({ db, homePath: home, host, registry, roots: { resolve: vi.fn() } });
  if (fixture.flow === "interactive draft") {
    // Recheck at runtime admission even if an older persisted row has elevated mode.
    const admitSetup = admission.admit;
    vi.spyOn(admission, "admit").mockImplementationOnce(async input => {
      await db.updateTable("chat_runs").set({ permission_mode: "full_access" }).where("id", "=", input.runId).executeTakeFirstOrThrow();
      return admitSetup(input);
    });
  }
  const ownerTools = createManagedPiOwnerTools({ authority: admission.toolAuthority, signalFor: binding => registry.inferenceSignal(binding) });
  const runtime = createManagedPiRuntime({ admission, ownerTools, host, providers: { getSnapshot: async () => providerSnapshot }, lifetime: lifetime.signal, forgetRun: () => undefined, cancelInference: binding => registry.cancelInference(binding) });
  const actions = createBotBrokerActions({ db, registry, sessions: createBotSessionsRepository(db), checkpoints: createBotCheckpointsRepository(db),
    managedSessions: createManagedPiSessionsRepository(db), managedCheckpoints: createManagedPiCheckpointsRepository(db),
    runs: runtime.runs, events: runtime.events, tools: createBotToolDispatcher({ homePath: home, managedWorkspace: admission.workspace, managedTools: ownerTools }),
    inference: { homePath: home, lifetime: lifetime.signal } });
  const repository = new ChatRepository(db as unknown as Kysely<ChatDatabase>);
  await bootstrapChatSharing(repository.kysely);
  const agentContext = new ChatAgentContext({ repository, agents: { get: vi.fn() }, botChats: { directBot: async (owner, chatId) => (await createBotBindingsRepository(db).forChat({ ownerId: owner.ownerId, chatId }))[0]?.botId ?? null }, enabled: () => true });
  const catalog = { getCatalog: async () => ({ revision: "creation_test", drivers: [{ kind: "matrix_pi" as const, displayName: "Pi", adapterVersion: "1", capabilityClass: "system_agent" as const }], instances: managedPiChatInstances(providerSnapshot).map(instance => ({ ...instance, catalogRevision: "creation_test" })) }) };
  const orchestrator = new CanonicalChatOrchestrator({ repository, agentContext, catalog, adapters: new CanonicalChatProviderRegistry([runtime.adapter]) });
  const owner = { type: "personal" as const, ownerId: OWNER };
  const service = { ...createCanonicalChatService(repository), admitTurn: orchestrator.admitTurn.bind(orchestrator) };
  const routes = createCanonicalChatRoutes({ service, getPrincipal: () => ({ userId: OWNER, source: "jwt" }) });
  const send = (chatId: string, input: unknown) => routes.request(`/api/chats/${chatId}/turns`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  try {
    await repository.create(owner, { id: "chat_creation_runtime", clientRequestId: "req_creation_chat", title: "Create Bot" });
    const botCreation = BotCreationSnapshotSchema.parse({ sessionId: "creation_runtime", draftRevision: 7, intent: fixture.intent, seed: { kind: "scratch" }, draft: { name: "", description: "", instructions: "", selection: null } });
    if (fixture.flow === "interactive draft") {
      const creating = {
        clientRequestId: "req_no_owner_http", baseRevision: 0, parts: [{ type: "text" as const, text: "Configure a draft" }],
        selection: { instanceId: "matrix_pi_default", model: "claude-sonnet-5" }, interactionMode: "default", permissionMode: "supervised", botCreation,
      };
      for (const source of ["configured-container", "jwt"] as const) {
        const principal: RequestPrincipal = { userId: OWNER, source };
        const routes = createCanonicalChatRoutes({
          getPrincipal: context => {
            if (source === "jwt") context.set(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY, true);
            return principal;
          },
          service,
        });
        const denied = await routes.request("/api/chats/chat_creation_runtime/turns", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(creating),
        });
        expect(denied.status).toBe(400);
        expect(await denied.json()).toMatchObject({ error: { code: "authorization_failed" } });
      }
      expect((await repository.getDetailPage(owner, "chat_creation_runtime", { limit: 50 }))?.runs).toEqual([]);
      expect(createRuntime).not.toHaveBeenCalled();
    }
    if (fixture.flow === "legacy draft") {
      const linked = "chat_template_public_link";
      await repository.create(owner, { id: linked, clientRequestId: "req_public_link_chat", title: "Linked Chat" });
      await sql`INSERT INTO chat_shares (id, chat_id, token_hash, snapshot, expires_at)
        VALUES ('30000000-0000-4000-8000-000000000176', ${linked}, 'previous-public-link', '{}'::jsonb, now() + interval '1 day')`.execute(db);
      const denied = await send(linked, { clientRequestId: "req_shared_draft", baseRevision: 0,
        parts: [{ type: "text", text: "Configure a draft" }],
        selection: { instanceId: "matrix_pi_default", model: "claude-sonnet-5" },
        interactionMode: "default", permissionMode: "supervised", botCreation });
      expect(denied.status).toBe(409);
      expect((await repository.getDetailPage(owner, linked, { limit: 50 }))?.runs).toEqual([]);
      expect(createRuntime).not.toHaveBeenCalled();
    }
    const response = await send("chat_creation_runtime", { clientRequestId: "req_creation_turn", baseRevision: 0, parts: [{ type: "text", text: "Create a daily planner draft" }], selection: { instanceId: "matrix_pi_default", model: "claude-sonnet-5" }, interactionMode: "default", permissionMode: "supervised", botCreation });
    expect(response.status).toBe(202);
    const accepted = CanonicalChatTurnAdmissionResponseSchema.parse(await response.json());
    await vi.waitFor(async () => expect((await repository.get(owner, accepted.run.chatId))?.activeRun).toBeUndefined(), { timeout: 10_000 });
    const detail = await repository.getDetailPage(owner, accepted.run.chatId, { limit: 100 });
    expect(detail!.runs[0]?.context?.botCreation).toEqual(botCreation);
    expect(detail!.activities.filter(activity => activity.type === fixture.activity)).toEqual([expect.objectContaining({ sessionId: "creation_runtime", baseDraftRevision: 7, ...fixture.args })]);
    expect(detail!.runs[0]?.status).toBe("completed");
    if (fixture.flow === "interactive draft") {
      const read = () => routes.request(`/api/chats/${accepted.run.chatId}?botCreationVersion=2`);
      const beforeLink = CanonicalChatDetailResponseSchema.parse(await (await read()).json());
      expect(beforeLink.activities.some(activity => activity.type === fixture.activity)).toBe(true);
      await sql`INSERT INTO chat_shares (id, chat_id, token_hash, snapshot, expires_at)
        VALUES ('30000000-0000-4000-8000-000000000177', ${accepted.run.chatId}, 'later-public-link', '{}'::jsonb, now() + interval '1 day')`.execute(db);
      const afterLink = CanonicalChatDetailResponseSchema.parse(await (await read()).json());
      expect(afterLink.activities.some(activity => activity.type === fixture.activity)).toBe(false);
    }
    expect(contexts).toHaveLength(fixture.intent && fixture.activity !== "bot.connection.requested" ? 1 : 2);
    CanonicalChatDetailResponseSchema.parse(projectChatBotCreationResponse(detail, "1"));
    const legacy = projectChatBotCreationResponse(detail, "0");
    expect(legacy!.activities.some(activity => activity.type === fixture.activity)).toBe(false);
    expect(legacy!.runs[0]?.context).not.toHaveProperty("botCreation");
    expect(await repository.getDetailPage({ type: "personal", ownerId: "other_owner" }, accepted.run.chatId, { limit: 100 })).toBeNull();
    expect(await db.selectFrom("bot_chat_bindings").selectAll().execute()).toEqual([]);
    expect(createRuntime.mock.calls[0]?.[0]).toMatchObject({ sandbox: { worktree: { mode: "ro" } } });
    expect(createRuntime.mock.calls[0]?.[0]).not.toHaveProperty("sandbox.registeredProject");
    // A private Pi transcript belongs to one setup conversation and seed, across all its turns.
    const nextTurn = { clientRequestId: "req_other_setup", baseRevision: detail!.record.chat.revision,
      parts: [{ type: "text" as const, text: "Start another agent." }], selection: accepted.run.selection,
      interactionMode: "default", permissionMode: "supervised" };
    for (const different of [
      { ...botCreation, sessionId: "creation_other" },
      { ...botCreation, seed: { kind: "recipe" as const, recipeId: "personal-daily-brief", version: "2026-09-27.1" } },
      undefined,
    ]) expect((await send(accepted.run.chatId, { ...nextTurn, botCreation: different })).status).toBe(409);
    expect(createRuntime).toHaveBeenCalledTimes(1);

    if (fixture.activity === "bot.setup.question") {
      const answer = "Weekdays, particularly Monday morning";
      const reply = await send(accepted.run.chatId,
        { ...nextTurn, parts: [{ type: "text", text: answer }], botCreation: { ...botCreation, intent: "reply" } });
      expect(reply.status).toBe(202);
      const followup = CanonicalChatTurnAdmissionResponseSchema.parse(await reply.json());
      await vi.waitFor(async () => expect((await repository.get(owner, accepted.run.chatId))?.activeRun).toBeUndefined());
      expect(contexts).toHaveLength(2);
      for (const text of ["Create a daily planner draft", fixture.args.question, answer]) expect(contexts[1]).toContain(text);
      const second = await repository.getDetailPage(owner, accepted.run.chatId, { limit: 100 });
      expect(second!.runs.find(item => item.id === followup.run.id)?.status).toBe("completed");
      expect(second!.runs.find(item => item.id === followup.run.id)?.context?.history).toBeUndefined();
    }

    // An archived shared scope can outlive the Chat's visible collaboration marker.
    const reusedChat = "chat_previous_shared_scope";
    await repository.create(owner, { id: reusedChat, clientRequestId: "req_shared_chat", title: "Previously shared" });
    await sql`INSERT INTO collaboration_scopes
      (id,owner_type,owner_id,kind,resource_id,membership_mode,lifecycle,revision,auth_epoch,authority_runtime_id,authority_generation,created_at,updated_at)
      VALUES ('30000000-0000-4000-8000-000000000123','personal',${OWNER},'chat',${reusedChat},'direct','archived',1,1,'vps:draft',1,now(),now())`.execute(db);
    expect((await send(reusedChat, {
      clientRequestId: "req_shared_draft", baseRevision: 0, parts: [{ type: "text", text: "Help with an Agent draft." }],
      selection: { instanceId: "matrix_pi_default", model: "claude-sonnet-5" }, interactionMode: "default",
      permissionMode: "supervised", botCreation,
    })).status).toBe(409);
    expect((await repository.getDetailPage(owner, reusedChat, { limit: 100 }))?.messages).toEqual([]);

  } finally {
    await orchestrator.close(); await runtime.close(); lifetime.abort(); registry.shutdown(); await destroy(); await rm(home, { recursive: true, force: true });
  }
}, 20_000);

it("accepts the native Pi tool argument schema for responsibilities, Skills and sources", async () => {
  const { validateToolArguments } = await import("@earendil-works/pi-ai/utils/validation");
  const [tool] = createBotTools({
    capabilities: ["bot.creation.propose"], broker: {} as BotBrokerClient,
    state: { waitingForPerson: false, effectUnknown: false },
  });
  const args = { patch: { instructions: "Help with onboarding.", recipe: {
    skills: ["briefing"], integrations: [{ service: "calendar" }], output: "Weekly plan",
  } } };
  expect(validateToolArguments(tool!, { type: "toolCall", id: "call_draft", name: tool!.name, arguments: args })).toEqual(args);
});
