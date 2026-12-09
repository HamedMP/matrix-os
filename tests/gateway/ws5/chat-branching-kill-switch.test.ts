import { Hono } from "hono";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { registerWs5ChatRoutes } from "../../../packages/gateway/src/chat/ws5-chat-routes.js";
import { ws5GateEnabled } from "../../../packages/gateway/src/chat/ws5-gates.js";
import { createCollaborationTestDatabase } from "../collaboration-test-support.js";

const KILLED = { MATRIX_FLAGS: "all", MATRIX_CHAT_BRANCHING: "off" } as const;
let fixture: Awaited<ReturnType<typeof createCollaborationTestDatabase>>;
let app: Hono;

beforeEach(async () => {
  fixture = await createCollaborationTestDatabase();
  const chats = new ChatRepository(fixture.db);
  await chats.bootstrap();
  app = new Hono();
  registerWs5ChatRoutes({ app, chatRepository: chats, orchestrator: null, getPrincipal: () => ({ source: "jwt", userId: "user_kill_owner" }), env: KILLED });
});
afterEach(async () => { await fixture?.destroy(); });

const post = (path: string, body: unknown) => app.request(path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

// Fault: an operator turning off fork and rewind with MATRIX_CHAT_BRANCHING=off also takes Memory, recall,
// learning and the master chat offline (spec 2783 "Kill switches" scopes it to the branching routes).
it("turns off only fork and rewind with MATRIX_CHAT_BRANCHING=off; Memory and master chats keep working", async () => {
  expect((await post("/api/chats/chat_kill_parent/fork", { clientRequestId: "req_kill_fork", throughMessageId: "msg_kill_1" })).status).toBe(503);
  expect((await post("/api/chats/chat_kill_parent/rewind", { clientRequestId: "req_kill_rewind", toMessageId: "msg_kill_1" })).status).toBe(503);
  expect((await app.request("/api/chats/chat_kill_parent/rewinds/latest")).status).toBe(503);

  expect((await post("/api/chats/master", { scope: "global" })).status).toBe(200);
  expect((await app.request("/api/chats/master")).status).toBe(200);
  expect((await app.request("/api/memory")).status).toBe(200);
  expect(ws5GateEnabled("studio_v2_chat", KILLED)).toBe(true);
  expect(ws5GateEnabled("chat_memory_learning", KILLED)).toBe(true);
  expect(ws5GateEnabled("chat_memory_learning", { ...KILLED, MATRIX_MEMORY_LEARNING: "off" })).toBe(false);
});
