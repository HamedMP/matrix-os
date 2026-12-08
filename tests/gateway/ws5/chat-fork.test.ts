import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { CanonicalChatDetailResponseSchema, CanonicalForkChatResponseSchema } from "@matrix-os/contracts";
import { createChatBranchingRoutes } from "../../../packages/gateway/src/chat/branching-routes.js";
import { ChatForkRepository } from "../../../packages/gateway/src/chat/fork-repository.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let parentId: string;
let ids: string[];
beforeEach(async () => {
  h = await createWs5TestApp();
  const parent = await h.chats.create(h.owner(), { id: "chat_fork_parent", clientRequestId: "req_fork_parent", title: "Plan my week" });
  parentId = parent.chat.id;
  ids = await seedChatMessages(h.fixture.db, parentId, 30);
});
afterEach(async () => { await h?.destroy(); });

const fork = (body: unknown, chatId = parentId) => h.app.request(`/api/chats/${chatId}/fork`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

// Fault: fork copies past the cut, mutates the parent, or the copy is not readable through the real detail route.
it("copies committed messages up to and including the chosen reply into a new chat", async () => {
  const parentBefore = await h.chats.get(h.owner(), parentId);
  const response = await fork({ clientRequestId: "req_fork_a", throughMessageId: ids[11] });
  expect(response.status).toBe(201);
  const body = CanonicalForkChatResponseSchema.parse(await response.json());
  expect(body.copiedMessages).toBe(12);
  expect(body.record.chat.title).toBe("Fork · Plan my week");
  expect(body.record.chat.forkProvenance).toEqual({ parentChatId: parentId, throughMessageId: ids[11] });
  expect(body.parent).toEqual({ chatId: parentId, title: "Plan my week" });
  const detail = CanonicalChatDetailResponseSchema.parse(await (await h.app.request(`/api/chats/${body.record.chat.id}`)).json());
  expect(detail.messages.map((m) => m.parts[0])).toEqual(Array.from({ length: 12 }, (_, i) =>
    ({ type: "text", text: i % 2 === 0 ? `question ${i + 1}` : `answer ${i + 1}` })));
  expect(new Set(detail.messages.map((m) => m.id)).size).toBe(12);
  expect(detail.messages.every((m) => !ids.includes(m.id))).toBe(true);
  expect(detail.runs).toEqual([]);
  const parentAfter = await h.chats.get(h.owner(), parentId);
  expect(parentAfter?.chat.revision).toBe(parentBefore?.chat.revision);
  expect(parentAfter?.chat.messageCount).toBe(parentBefore?.chat.messageCount);
});

// Fault: a retried fork creates a second chat. (Concurrent retries on two connections: chat-fork-postgres.test.ts.)
it("is idempotent by clientRequestId", async () => {
  const a = await fork({ clientRequestId: "req_fork_same", throughMessageId: ids[3] });
  const b = await fork({ clientRequestId: "req_fork_same", throughMessageId: ids[3] });
  expect([a.status, b.status]).toEqual([201, 201]);
  const [ja, jb] = [await a.json(), await b.json()];
  expect(ja.record.chat.id).toBe(jb.record.chat.id);
  const forks = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE fork_provenance IS NOT NULL`.execute(h.fixture.db);
  expect(forks.rows[0]?.count).toBe("1");
  const messages = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${ja.record.chat.id}`.execute(h.fixture.db);
  expect(messages.rows[0]?.count).toBe("4");
});

// Fault: a request id already used to create a chat returns that unrelated chat as the fork, or copies into it.
it("rejects a clientRequestId that already created an unrelated chat", async () => {
  const response = await fork({ clientRequestId: "req_fork_parent", throughMessageId: ids[3] });
  expect(response.status).toBe(409);
  const parent = await h.chats.get(h.owner(), parentId);
  expect(parent?.chat.forkProvenance).toBeUndefined();
  const messages = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${parentId}`.execute(h.fixture.db);
  expect(messages.rows[0]?.count).toBe("30");
  const chats = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats`.execute(h.fixture.db);
  expect(chats.rows[0]?.count).toBe("1");
});

// Fault: a replayed request id answers with a fork of another parent, cut or model selection.
it("returns the same fork only for the same parent, cut and selection", async () => {
  const selection = { instanceId: "inst_claude", model: "claude-opus-5" };
  const first = await fork({ clientRequestId: "req_fork_bound", throughMessageId: ids[3] });
  expect(first.status).toBe(201);
  const forkId = (await first.json()).record.chat.id;
  expect((await fork({ clientRequestId: "req_fork_bound", throughMessageId: ids[5] })).status).toBe(409);
  expect((await fork({ clientRequestId: "req_fork_bound" })).status).toBe(409);
  expect((await fork({ clientRequestId: "req_fork_bound", throughMessageId: ids[3], selection })).status).toBe(409);
  const other = await h.chats.create(h.owner(), { id: "chat_fork_other_parent", clientRequestId: "req_fork_other_parent", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other.chat.id, 4);
  expect((await fork({ clientRequestId: "req_fork_bound", throughMessageId: otherIds[1] }, other.chat.id)).status).toBe(409);
  const again = await fork({ clientRequestId: "req_fork_bound", throughMessageId: ids[3] });
  expect(again.status).toBe(201);
  expect((await again.json()).record.chat.id).toBe(forkId);
  const copied = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${forkId}`.execute(h.fixture.db);
  expect(copied.rows[0]?.count).toBe("4");
  const forks = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE fork_provenance IS NOT NULL`.execute(h.fixture.db);
  expect(forks.rows[0]?.count).toBe("1");
});

// Fault: an outsider can read another owner's chat by forking it; a member cannot fork into their own chat.
it("lets members fork into their own chat and hides the parent from everyone else", async () => {
  h.actAs("user_outsider");
  expect((await fork({ clientRequestId: "req_fork_out", throughMessageId: ids[1] })).status).toBe(404);
  await h.fixture.db.insertInto("chat_members").values({ chat_id: parentId, principal_type: "user", principal_id: "user_viewer", role: "viewer" }).execute();
  h.actAs("user_viewer");
  const response = await fork({ clientRequestId: "req_fork_viewer", throughMessageId: ids[1] });
  expect(response.status).toBe(201);
  const forked = await h.fixture.db.selectFrom("chats").select(["owner_id"]).where("id", "=", (await response.json()).record.chat.id).executeTakeFirstOrThrow();
  expect(forked.owner_id).toBe("user_viewer");
});

// Fault: an uncommitted or foreign message is accepted as the cut.
it("refuses a cut that is not a committed message of this chat", async () => {
  const other = await h.chats.create(h.owner(), { id: "chat_fork_other", clientRequestId: "req_fork_other", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other.chat.id, 2);
  expect((await fork({ clientRequestId: "req_fork_foreign", throughMessageId: otherIds[0] })).status).toBe(409);
  await sql`UPDATE chat_messages SET state='pending' WHERE id=${ids[5]}`.execute(h.fixture.db);
  expect((await fork({ clientRequestId: "req_fork_pending", throughMessageId: ids[5] })).status).toBe(409);
  const leftovers = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE title LIKE 'Fork ·%'`.execute(h.fixture.db);
  expect(leftovers.rows[0]?.count).toBe("0");
});

// Fault: an unbounded fork copies a huge transcript in one request.
it("answers 413 when the copy would exceed 5,000 messages", async () => {
  const big = await h.chats.create(h.owner(), { id: "chat_fork_big", clientRequestId: "req_fork_big", title: "Big" });
  const bigIds = await seedChatMessages(h.fixture.db, big.chat.id, 5_001);
  const response = await fork({ clientRequestId: "req_fork_big_try", throughMessageId: bigIds[5_000] }, big.chat.id);
  expect(response.status).toBe(413);
  expect((await response.json()).error.safeMessage).toContain("Fork from an earlier reply");
});

it("validates input, limits the body, and is off with the host kill switch", async () => {
  const bad = await fork({ clientRequestId: "req_fork_bad", throughMessageId: "not-a-message" });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(await bad.json())).not.toContain("issues");
  expect((await fork({ clientRequestId: "req_fork_pad", throughMessageId: ids[1], title: "x".repeat(9_000) })).status).toBe(413);
  const off = createChatBranchingRoutes({ fork: new ChatForkRepository(h.chats), getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }),
    env: { MATRIX_FLAGS: "all", MATRIX_CHAT_BRANCHING: "off" } });
  const response = await off.request(`/api/chats/${parentId}/fork`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientRequestId: "req_fork_off", throughMessageId: ids[1] }) });
  expect(response.status).toBe(503);
  for (const env of [{}, { MATRIX_FLAGS: "studio_v2_chat" }, { MATRIX_FLAGS: "all,-studio_v2" }]) {
    const gated = createChatBranchingRoutes({ fork: new ChatForkRepository(h.chats), getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env });
    expect((await gated.request(`/api/chats/${parentId}/fork`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId: "req_fork_gated", throughMessageId: ids[1] }) })).status).toBe(503);
  }
  const missing = createChatBranchingRoutes({ fork: null, getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env: { MATRIX_FLAGS: "all" } });
  expect((await missing.request(`/api/chats/${parentId}/fork`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientRequestId: "req_fork_missing", throughMessageId: ids[1] }) })).status).toBe(503);
});

// Fault: a fork copies Google-sourced content outside the revocation and retention records that clean it up.
it("refuses to fork a chat that holds Google context, and creates nothing", async () => {
  await sql`CREATE TABLE IF NOT EXISTS google_context_markers (id UUID PRIMARY KEY, owner_id TEXT NOT NULL, chat_id TEXT NOT NULL)`.execute(h.fixture.db);
  await sql`INSERT INTO google_context_markers (id, owner_id, chat_id) VALUES (gen_random_uuid(), ${h.owner().ownerId}, ${parentId})`.execute(h.fixture.db);
  const response = await fork({ clientRequestId: "req_fork_google", throughMessageId: ids[3] });
  expect(response.status).toBe(409);
  expect((await response.json()).error.safeMessage).toContain("Google");
  const leftovers = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE title LIKE 'Fork ·%'`.execute(h.fixture.db);
  expect(leftovers.rows[0]?.count).toBe("0");
});

// Fault: the row menu's Fork (no chosen reply) copies nothing, or copies rewound messages.
it("forks through the latest visible reply when no message is chosen", async () => {
  await sql`UPDATE chat_messages SET rewound_by = 'rwd_seedseed1' WHERE chat_id = ${parentId} AND seq > 20`.execute(h.fixture.db);
  const response = await fork({ clientRequestId: "req_fork_row" });
  expect(response.status).toBe(201);
  const body = CanonicalForkChatResponseSchema.parse(await response.json());
  expect(body.copiedMessages).toBe(20);
  expect(body.record.chat.forkProvenance).toEqual({ parentChatId: parentId, throughMessageId: ids[19] });
});
