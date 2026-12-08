import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { AgentThreadEventSchema, AgentThreadSnapshotSchema, type AgentThreadEvent } from "@matrix-os/contracts";
import { createCanonicalCodingChatProviderAdapter } from "../../../packages/gateway/src/chat/coding-provider-adapter.js";
import type { CodingAgentThreadStore, CodingAgentTurnStore } from "../../../packages/gateway/src/coding-agents/thread-store.js";
import {
  MATRIX_MCP_RUN_CONTEXT_KEY, createMatrixMcpCapabilityRegistry, type MatrixMcpCapabilityRegistry,
} from "../../../packages/gateway/src/chat/matrix-mcp-launch.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { MemoryLearningService } from "../../../packages/gateway/src/memory/learning.js";
import { createMemoryLearningRoutes } from "../../../packages/gateway/src/memory/memory-learning-routes.js";
import { createMemoryPort } from "../../../packages/gateway/src/memory/port.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

const ownerId = "user_ws5_owner";
const owner = { type: "personal" as const, ownerId };
const chatId = "chat_bound_codex";
const occurredAt = "2026-12-08T00:00:00.000Z";
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
let learning: MemoryLearningService;
let registry: MatrixMcpCapabilityRegistry;
beforeEach(async () => {
  h = await createWs5TestApp();
  memory = new MemoryRepository(h.fixture.db as never);
  learning = new MemoryLearningService(h.chats, memory, { MATRIX_FLAGS: "all" });
  registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: ownerId });
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_bound_codex", title: "Refactor the parser" });
  await seedChatMessages(h.fixture.db, chatId, 2);
  await sql`UPDATE chat_messages SET search_text = 'Remember that I prefer short answers.' WHERE chat_id = ${chatId} AND seq = 1`.execute(h.fixture.db);
});
afterEach(async () => { registry.close(); await h?.destroy(); });

/** The memory routes behind the same bearer resolution gateway auth performs for a scoped run token. */
function gateway() {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const context = registry.resolveRunContext(c.req.header("authorization")?.replace(/^Bearer /, "") ?? "", c.req.method, c.req.path);
    if (!context) return c.json({ error: { code: "unauthorized" } }, 401);
    c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, context as never);
    await next();
  });
  app.route("/", createMemoryLearningRoutes({ learning, port: createMemoryPort(memory),
    getPrincipal: () => ({ source: "jwt", userId: ownerId }), env: { MATRIX_FLAGS: "all" } }));
  return async (token: string, path: string, body: unknown) => (await app.request(path, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  })).json() as Promise<Record<string, unknown> & { memories?: Array<{ content: string }> }>;
}

const event = (value: Record<string, unknown>): AgentThreadEvent => AgentThreadEventSchema.parse({ threadId: "thread_native", occurredAt, ...value });
const snapshot = (events: AgentThreadEvent[]) => AgentThreadSnapshotSchema.parse({
  thread: { id: "thread_native", providerId: "codex", title: "Canonical Chat", status: "completed", attention: "none", createdAt: occurredAt, updatedAt: occurredAt },
  events: { items: events, hasMore: false, limit: 200 },
});

/**
 * A canonical Codex/OpenCode chat run through the real adapter. The thread store stands in for the session manager
 * (Codex) and the OpenCode provider, which issue the Core grant for a session or turn id while the run launches.
 */
async function canonicalRunGrant(kind: "start" | "resume", scope: "call" | "discovery" = "call") {
  let token = "";
  const issue = (grantRunId: string) => { token = registry.issue({ owner, runId: grantRunId, scope })!.token; };
  const done = [event({ type: "thread.completed", eventId: `evt_done_${kind}`, outcome: "completed" })];
  const threads = {
    createThread: vi.fn(async () => { await Promise.resolve(); issue("sess_for_thread_native"); return { snapshot: snapshot(done), existing: false }; }),
    acceptTurn: vi.fn(async () => {
      await Promise.resolve(); issue("turn_native");
      return { threadId: "thread_native", turnId: "turn_native", status: "accepted" as const, acceptedAt: occurredAt };
    }),
    getThread: vi.fn(async () => snapshot([event({ type: "turn.accepted", eventId: "evt_accepted", turnId: "turn_native",
      // The adapter matches its own admission by the run's request id (`req_` + the run id without `run_`).
      clientRequestId: `req_bound_${kind}`, acceptedAt: occurredAt }), ...done])),
    abortThread: vi.fn(async () => snapshot([])), steerTurn: vi.fn(async () => undefined), submitApproval: vi.fn(async () => snapshot([])),
    registerEventSink: vi.fn(() => ({ dispose: vi.fn() })),
  } as unknown as CodingAgentThreadStore & CodingAgentTurnStore;
  const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads });
  const input = { owner, chatId, turnId: "cturn_bound", runId: `run_bound_${kind}`, prompt: "ship it", parts: [{ type: "text" as const, text: "ship it" }],
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    signal: new AbortController().signal };
  const run = kind === "start" ? adapter.start(input) : adapter.resume!({ ...input, resumeState: { conversationId: "thread_native" } });
  for await (const _item of run) { /* drain */ }
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  return token;
}

// Fault: a Codex/OpenCode chat run's Core grant is treated as chat-less, so "Remember this chat" off is ignored.
it.each(["start", "resume"] as const)("honours the chat's memory switch for a canonical coding run (%s)", async (kind) => {
  const token = await canonicalRunGrant(kind);
  const call = gateway();
  await learning.setChatLearning(h.owner(), chatId, "off", 0);
  const off = await call(token, "/api/memory/remember", { content: "I prefer short answers", kind: "preference" });
  expect(off).toMatchObject({ stored: false, reason: "chat_off" });
  expect([...(await memory.list(h.owner(), {})).items, ...(await memory.list(h.owner(), { state: "suggested" })).items]).toEqual([]);
  await learning.setChatLearning(h.owner(), chatId, "on", 1);
  // Sourced to the chat, so the chat shows its "Remembered" notice, and grounded in what the owner said there.
  const on = await call(token, "/api/memory/remember", { content: "I prefer short answers", kind: "preference" });
  expect(on).toEqual({ stored: true, state: "active", text: expect.any(String) });
  expect((await memory.list(owner, {})).items).toMatchObject([
    { source: { kind: "chat", ref: chatId, label: "Refactor the parser" } },
  ]);
});

// Fault: a shared chat's coding run learns into the owner's memory or recalls the owner's private memories.
it("treats a canonical coding run in a shared chat as shared", async () => {
  await memory.remember(h.owner(), { content: "Salary is private", kind: "fact", scope: "private", source: { kind: "chat", label: "x" }, state: "active" });
  const token = await canonicalRunGrant("start");
  await sql`UPDATE chats SET collaboration = '{}'::jsonb WHERE id = ${chatId}`.execute(h.fixture.db);
  const call = gateway();
  expect(await call(token, "/api/memory/remember", { content: "I prefer short answers" })).toMatchObject({ stored: false, reason: "shared_chat" });
  expect((await call(token, "/api/memory/recall", {})).memories).toEqual([]);
});

// Fault: the binding is lost when the bound chat is gone, and the grant quietly becomes a standalone owner tool.
it("stores nothing for a bound grant whose chat no longer exists", async () => {
  const token = await canonicalRunGrant("start");
  await sql`DELETE FROM chat_messages WHERE chat_id = ${chatId}`.execute(h.fixture.db);
  await sql`DELETE FROM chat_turns WHERE chat_id = ${chatId}`.execute(h.fixture.db);
  await sql`DELETE FROM chats WHERE id = ${chatId}`.execute(h.fixture.db);
  expect(await gateway()(token, "/api/memory/remember", { content: "Prefers tabs over spaces" })).toMatchObject({ stored: false });
  expect([...(await memory.list(h.owner(), {})).items, ...(await memory.list(h.owner(), { state: "suggested" })).items]).toEqual([]);
});

// Fault: tightening the chat binding stops a Codex workspace session (no chat at all) from offering memories.
it("keeps a Core session issued outside any chat run standalone", async () => {
  const session = registry.issue({ owner, runId: "codex_ws_session_1", scope: "call" })!;
  await learning.setChatLearning(h.owner(), chatId, "off", 0);
  const offered = await gateway()(session.token, "/api/memory/remember", { content: "Prefers tabs over spaces", kind: "preference" });
  expect(offered).toEqual({ stored: true, state: "suggested", text: expect.any(String) });
  expect((await memory.list(owner, { includeSuggested: true })).items).toMatchObject([{ source: { kind: "app" } }]);
});
