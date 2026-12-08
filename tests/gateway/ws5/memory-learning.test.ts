import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { chatEventVersionUrl, projectChatEventFrame, type CanonicalChatTransportFrame } from "@matrix-os/contracts";
import { createCanonicalChatEventSource } from "../../../packages/ui/src/canonical-chat-event-source.js";
import { subscribeToChatMemoryRemembered } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { registerCanonicalChatEventHttpRoute } from "../../../packages/gateway/src/chat/event-http-route.js";
import { createCanonicalChatEventStream } from "../../../packages/gateway/src/chat/event-stream.js";
import { registerWs5ChatRoutes } from "../../../packages/gateway/src/chat/ws5-chat-routes.js";
import { sql } from "kysely";
import { decideLearning, type LearningFacts } from "../../../packages/gateway/src/memory/learning-policy.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { MemoryLearningService } from "../../../packages/gateway/src/memory/learning.js";
import { createMemoryLearningRoutes } from "../../../packages/gateway/src/memory/memory-learning-routes.js";
import { createMemoryPort } from "../../../packages/gateway/src/memory/port.js";
import { createMemoryUsageRecorder } from "../../../packages/gateway/src/memory/usage-recorder.js";
import { MATRIX_MCP_RUN_CONTEXT_KEY, createMatrixMcpCapabilityRegistry } from "../../../packages/gateway/src/chat/matrix-mcp-launch.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

// Fault: any one gate (host, Pause, shared chat, chat switch, suppression) fails to stop learning, or grounding is ignored.
it("decides every combination of the learning gates", () => {
  const keys = ["hostEnabled", "paused", "sharedChat", "suppressed", "grounded"] as const;
  for (let mask = 0; mask < 1 << keys.length; mask++) {
    for (const chatLearning of ["on", "off", null] as const) {
      const facts = Object.fromEntries(keys.map((key, index) => [key, Boolean(mask & (1 << index))])) as Omit<LearningFacts, "chatLearning">;
      const decision = decideLearning({ ...facts, chatLearning });
      const blocked = !facts.hostEnabled || facts.paused || facts.sharedChat || chatLearning === "off" || facts.suppressed;
      expect(decision.store).toBe(!blocked);
      if (decision.store) expect(decision.state).toBe(facts.grounded ? "active" : "suggested");
    }
  }
});

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
const chatId = "chat_learn_main";
const runId = "run_learn_1";
beforeEach(async () => {
  h = await createWs5TestApp(undefined, { metadataOnly: true });
  memory = new MemoryRepository(h.fixture.db as never);
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_learn_main", title: "Plan my week" });
  await seedChatMessages(h.fixture.db, chatId, 2);
  await sql`UPDATE chat_messages SET search_text = 'Remember that I prefer short answers.' WHERE chat_id = ${chatId} AND seq = 1`.execute(h.fixture.db);
  await h.fixture.db.insertInto("chat_runs").values({
    id: runId, chat_id: chatId, turn_id: `cturn_seed_${chatId.slice(5)}_1`, client_request_id: "req_run_learn", attempt: 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`,
    interaction_mode: "default", permission_mode: "supervised", status: "running", history_boundary_seq: 0,
    capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
});
afterEach(async () => { await h?.destroy(); });

function routes(options: { run?: boolean; env?: Record<string, string>; agent?: string } = {}) {
  const app = new Hono();
  if (options.run) app.use("*", async (c, next) => { c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, { actorId: "user_ws5_owner", runId, scope: "chat_call" } as never); await next(); });
  if (options.agent) app.use("*", async (c, next) => { c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, { actorId: "user_ws5_owner", runId: options.agent, scope: "call" } as never); await next(); });
  app.route("/", createMemoryLearningRoutes({
    learning: new MemoryLearningService(h.chats, memory, options.env ?? { MATRIX_FLAGS: "all" }),
    port: createMemoryPort(memory),
    getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env: options.env ?? { MATRIX_FLAGS: "all" },
  }));
  return app;
}
const call = (app: Hono, path: string, body: unknown, method = "POST") =>
  app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Fault: a fact the owner said is only suggested, or an inferred fact is saved as active (silent learning).
it("saves a fact the owner said as active and anything else as a suggestion, sourced to the chat", async () => {
  const said = await (await call(routes({ run: true }), "/api/memory/remember", { content: "I prefer short answers", kind: "preference" })).json();
  expect(said).toMatchObject({ stored: true, state: "active" });
  expect(said).not.toHaveProperty("item");
  expect((await memory.list(h.owner(), {})).items).toMatchObject([
    { source: { kind: "chat", ref: chatId, label: "Plan my week" } },
  ]);
  const inferred = await (await call(routes({ run: true }), "/api/memory/remember", { content: "Lives in Stockholm" })).json();
  expect(inferred).toMatchObject({ stored: true, state: "suggested" });
  const owner = await (await call(routes(), "/api/memory/remember", { content: "Uses a standing desk" })).json();
  expect(owner).toMatchObject({ stored: true, state: "suggested", item: { source: { kind: "app" } } });
});

it("keeps a delegated Remember duplicate in another project opaque", async () => {
  const content = "I prefer short answers";
  await sql`UPDATE chats SET project_id = 'proj_b' WHERE id = ${chatId}`.execute(h.fixture.db);
  const foreign = await memory.remember(h.owner(), {
    content, kind: "preference", scope: "project", scopeRef: "proj_a",
    source: { kind: "chat", ref: "chat_proj_a", label: "Other project plans" }, state: "suggested",
  });
  const request = { content, kind: "preference", scope: "project" };
  const duplicate = await (await call(routes({ run: true }), "/api/memory/remember", request)).json();
  expect(duplicate).toEqual({ stored: true, state: "active", text: expect.any(String) });
  expect((await memory.list(h.owner(), { includeSuggested: true })).items).toEqual([foreign.item]);

  const ownerDuplicate = await (await call(routes(), "/api/memory/remember", request)).json();
  expect(ownerDuplicate).toMatchObject({ stored: true, created: false, state: "suggested", item: foreign.item });
});

// Fault: "Remember this chat" off, Pause, a shared chat or the host kill switch still let a fact through.
it("stores nothing when the chat switch is off, memory is paused, the chat is shared or the host is off", async () => {
  const owner = routes();
  expect((await call(owner, `/api/chats/${chatId}/memory-learning`, { learning: "off", baseRevision: 0 }, "PATCH")).status).toBe(200);
  const off = await (await call(routes({ run: true }), "/api/memory/remember", { content: "I prefer short answers" })).json();
  expect(off).toMatchObject({ stored: false, reason: "chat_off" });
  expect(off.text).not.toContain("short answers");
  expect((await call(owner, `/api/chats/${chatId}/memory-learning`, { learning: "on", baseRevision: 1 }, "PATCH")).status).toBe(200);
  await memory.setSettings(h.owner(), { baseRevision: 0, paused: true });
  expect(await (await call(routes({ run: true }), "/api/memory/remember", { content: "I prefer short answers" })).json()).toMatchObject({ stored: false, reason: "paused" });
  await memory.setSettings(h.owner(), { baseRevision: 1, paused: false });
  expect(await (await call(routes({ run: true, env: { MATRIX_FLAGS: "all", MATRIX_MEMORY_LEARNING: "off" } }), "/api/memory/remember", { content: "x y" })).json())
    .toMatchObject({ stored: false, reason: "host_off" });
  await sql`UPDATE chats SET collaboration = '{}'::jsonb WHERE id = ${chatId}`.execute(h.fixture.db);
  expect(await (await call(routes({ run: true }), "/api/memory/remember", { content: "I prefer short answers" })).json()).toMatchObject({ stored: false, reason: "shared_chat" });
  expect((await memory.list(h.owner(), { state: "active" })).items).toEqual([]);
});

it("lets only the owner flip the switch, never a delegated run", async () => {
  expect((await call(routes({ run: true }), `/api/chats/${chatId}/memory-learning`, { learning: "off", baseRevision: 0 }, "PATCH")).status).toBe(403);
  expect(await (await routes().request(`/api/chats/${chatId}/memory-learning`)).json()).toEqual({ learning: "on", shared: false, revision: 0 });
  expect((await call(routes(), `/api/chats/${chatId}/memory-learning`, { learning: "maybe", baseRevision: 0 }, "PATCH")).status).toBe(400);
  expect((await call(routes(), `/api/chats/${chatId}/memory-learning`, { learning: "off" }, "PATCH")).status).toBe(400);
});

// Fault: a delayed On (sent before the owner chose Off) lands last, so the chat keeps learning while the switch reads off.
it("refuses a switch write based on a superseded state", async () => {
  const owner = routes();
  const path = `/api/chats/${chatId}/memory-learning`;
  const off = await call(owner, path, { learning: "off", baseRevision: 0 }, "PATCH");
  expect(await off.json()).toEqual({ learning: "off", revision: 1 });
  const delayedOn = await call(owner, path, { learning: "on", baseRevision: 0 }, "PATCH");
  expect(delayedOn.status).toBe(409);
  expect(await delayedOn.json()).toMatchObject({ error: { code: "conflict", currentRevision: 1 } });
  expect(await (await owner.request(path)).json()).toEqual({ learning: "off", shared: false, revision: 1 });
  expect(await (await call(routes({ run: true }), "/api/memory/remember", { content: "I prefer short answers" })).json())
    .toMatchObject({ stored: false, reason: "chat_off" });
  expect((await call(owner, "/api/chats/chat_missing_switch/memory-learning", { learning: "off", baseRevision: 0 }, "PATCH")).status).toBe(404);
});

it("never recalls private memories into a shared chat", async () => {
  await memory.remember(h.owner(), { content: "Salary is private", kind: "fact", scope: "private", source: { kind: "chat", label: "x" }, state: "active" });
  await memory.remember(h.owner(), { content: "Uses pnpm", kind: "fact", source: { kind: "chat", label: "x" }, state: "active" });
  const mine = await (await call(routes({ run: true }), "/api/memory/recall", {})).json();
  expect(mine.memories.map((m: { content: string }) => m.content).sort()).toEqual(["Salary is private", "Uses pnpm"]);
  await sql`UPDATE chats SET collaboration = '{}'::jsonb WHERE id = ${chatId}`.execute(h.fixture.db);
  const shared = await (await call(routes({ run: true }), "/api/memory/recall", { query: "salary" })).json();
  expect(shared.memories).toEqual([]);
});

// Fault: a run capability reaches memory routes it should not, or chat runs cannot reach remember/recall at all.
it("allows chat and Core run capabilities to call remember and recall, and nothing else in memory", () => {
  const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: "user_ws5_owner" });
  const chat = registry.issue({ owner: { type: "personal", ownerId: "user_ws5_owner" }, runId, scope: "chat_call" })!;
  expect(registry.resolve(chat.token, "POST", "/api/memory/remember")).toBe("user_ws5_owner");
  expect(registry.resolve(chat.token, "POST", "/api/memory/recall")).toBe("user_ws5_owner");
  expect(registry.resolve(chat.token, "GET", "/api/memory")).toBeNull();
  expect(registry.resolve(chat.token, "PATCH", `/api/chats/${chatId}/memory-learning`)).toBeNull();
  registry.close();
});

// Fault: a search from a project-A chat returns project B's memories.
it("searches only memories the run's chat may see", async () => {
  await sql`UPDATE chats SET project_id = 'proj_a' WHERE id = ${chatId}`.execute(h.fixture.db);
  await memory.remember(h.owner(), { content: "Deploy key lives in vault B", kind: "fact", scope: "project", scopeRef: "proj_b", source: { kind: "chat", label: "x" }, state: "active" });
  await memory.remember(h.owner(), { content: "Deploy with fly for A", kind: "fact", scope: "project", scopeRef: "proj_a", source: { kind: "chat", label: "x" }, state: "active" });
  const found = await (await call(routes({ run: true }), "/api/memory/recall", { query: "deploy" })).json();
  expect(found.memories.map((m: { content: string }) => m.content)).toEqual(["Deploy with fly for A"]);
});

it("records chat usage only for memories returned by explicit recall", async () => {
  const owner = h.owner();
  const source = { kind: "chat" as const, label: "Deployment" };
  await sql`UPDATE chats SET project_id = 'proj_a' WHERE id = ${chatId}`.execute(h.fixture.db);
  const { item: recalled } = await memory.remember(owner, {
    content: "Deploy with fly for A", kind: "fact", source, state: "active", pinned: true,
  });
  const { item: beyondLimit } = await memory.remember(owner, {
    content: "Deploy after tests pass", kind: "fact", source, state: "active",
  });
  const { item: outsideScope } = await memory.remember(owner, {
    content: "Deploy with vault B", kind: "fact", source, state: "active", scope: "project", scopeRef: "proj_b", pinned: true,
  });
  const usage = createMemoryUsageRecorder(h.fixture.db as never);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, { actorId: owner.ownerId, runId, scope: "chat_call" } as never);
    await next();
  });
  const options = { app, chatRepository: h.chats, orchestrator: null,
    getPrincipal: () => ({ source: "jwt" as const, userId: owner.ownerId }),
    env: { MATRIX_FLAGS: "all" }, recordMemoryUsage: usage.enqueue };
  registerWs5ChatRoutes(options);
  try {
    const response = await call(app, "/api/memory/recall", { query: "deploy", limit: 1 });
    expect(response.status).toBe(200);
    expect((await response.json()).memories).toEqual([
      { id: recalled.id, content: recalled.content, kind: "fact", pinned: true },
    ]);
  } finally {
    await usage.close();
  }
  expect(await memory.usages(owner, recalled.id)).toMatchObject([{ consumerKind: "chat", consumerId: chatId }]);
  expect(await memory.get(owner, recalled.id)).toMatchObject({ useCount: 1 });
  expect(await memory.usages(owner, beyondLimit.id)).toEqual([]);
  expect(await memory.usages(owner, outsideScope.id)).toEqual([]);
});

// Fault: a coding-agent session (no chat run) can never offer a memory, and recall hides the owner's private ones.
it("lets a coding-agent session suggest and recall without a chat", async () => {
  await memory.remember(h.owner(), { content: "Salary is private", kind: "fact", scope: "private", source: { kind: "chat", label: "x" }, state: "active" });
  const offered = await (await call(routes({ agent: "codex_ws_session_1" }), "/api/memory/remember", { content: "Prefers tabs over spaces", kind: "preference" })).json();
  expect(offered).toMatchObject({ stored: true, state: "suggested" });
  const recalled = await (await call(routes({ agent: "codex_ws_session_1" }), "/api/memory/recall", {})).json();
  expect(recalled.memories.map((m: { content: string }) => m.content)).toContain("Salary is private");
});

// Fault: a "project" fact from a chat with no project becomes an active everywhere memory that every chat recalls.
it("keeps a project fact from a project-less chat as a suggestion", async () => {
  const saved = await (await call(routes({ run: true }), "/api/memory/remember", { content: "Remember that I prefer short answers.", kind: "preference", scope: "project" })).json();
  expect(saved).toMatchObject({ stored: true, state: "suggested" });
});

it("delivers an ID-only remembered event while the reply is still running", async () => {
  const sink = createCanonicalChatEventStream({ repository: h.chats });
  const frames: CanonicalChatTransportFrame[] = [];
  const principal = { source: "jwt" as const, userId: h.owner().ownerId };
  const events = new Hono();
  registerCanonicalChatEventHttpRoute({ app: events, stream: sink, getPrincipal: () => principal });
  const source = createCanonicalChatEventSource({
    openStream: ({ cursor, signal }) => Promise.resolve(events.request(chatEventVersionUrl("/api/chats/events", "2"), {
      headers: { accept: "text/event-stream", ...(cursor === undefined ? {} : { "Last-Event-ID": String(cursor) }) },
      signal,
    })),
  });
  const remembered = vi.fn();
  const subscription = subscribeToChatMemoryRemembered(source, chatId, remembered);
  const ignored = vi.fn();
  const other = subscribeToChatMemoryRemembered(source, "chat_unrelated", ignored);
  await source.start();
  await vi.waitFor(() => expect(source.connectionState()).toBe("open"));
  await sink.open({ principal, sink: { send: (frame) => { frames.push(frame); return true; }, close: () => undefined } });
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, { actorId: principal.userId, runId, scope: "chat_call" } as never);
    await next();
  });
  registerWs5ChatRoutes({ app, chatRepository: h.chats, orchestrator: null, getPrincipal: () => principal, env: { MATRIX_FLAGS: "all" } });
  try {
    const input = { content: "I prefer short answers", kind: "preference" };
    const saved = await (await call(app, "/api/memory/remember", input)).json();
    expect(saved).toMatchObject({ stored: true, state: "active" });
    const retry = await (await call(app, "/api/memory/remember", input)).json();
    expect(retry).toEqual(saved);
    const { id: memoryId } = (await memory.list(h.owner(), {})).items[0]!;
    await vi.waitFor(() => expect(remembered).toHaveBeenCalledExactlyOnceWith({ chatId, memoryId }));
    expect(ignored).not.toHaveBeenCalled();
    const notices = frames.filter((frame) => frame.type === "chat.event" && frame.event.eventType === "chat.memory.remembered");
    expect(notices).toHaveLength(1);
    const notice = notices[0]!;
    if (notice.type !== "chat.event") throw new Error("Missing remembered event");
    expect(notice.event).toEqual({ chatId, memoryId, eventType: "chat.memory.remembered",
      cursor: expect.any(Number), revision: expect.any(Number), createdAt: expect.any(String) });
    expect(projectChatEventFrame(notice, "1")).toEqual({
      type: "chat.event", event: { chatId, eventType: "chat.updated", cursor: notice.event.cursor,
        revision: notice.event.revision, createdAt: notice.event.createdAt },
    });
    const replay = await h.chats.replayOutboxWindow(h.owner(), { afterCursor: notice.event.cursor - 1, limit: 10 });
    expect(replay.events[0]?.payload).toEqual({ chatId, memoryId });
  } finally {
    subscription.dispose();
    other.dispose();
    source.dispose();
    sink.shutdown();
  }
});
