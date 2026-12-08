import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { CanonicalSideChatSnapshotSchema } from "@matrix-os/contracts";
import { SideChatRepository } from "../../../packages/gateway/src/chat/side-chat-repository.js";
import { createSideChatRoutes } from "../../../packages/gateway/src/chat/side-chat-routes.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
const chatId = "chat_side_fork";
const generate = vi.fn(async (_prompt: string, _signal: AbortSignal) => ({ text: "Side answer" }));
beforeEach(async () => {
  generate.mockClear();
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_side_fork", title: "Reconnect plan" });
  ids = await seedChatMessages(h.fixture.db, chatId, 8);
});
afterEach(async () => { await h?.destroy(); });

const app = () => createSideChatRoutes({ repository: new SideChatRepository(h.fixture.db as never), generate,
  getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }) });
const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Fault: a side chat forked at turn 2 still reads later turns, or the fork point is lost after a reload.
it("reads the main chat only up to the forked turn and reports it as forked from turn N", async () => {
  const created = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[3] })).json());
  expect(created.forkedFrom).toEqual({ seq: 4, turn: 2 });
  const asked = await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_q1", text: "What did we decide?" });
  expect(asked.status).toBe(200);
  const prompt = generate.mock.calls[0]![0];
  expect(prompt).toContain("answer 4");
  expect(prompt).not.toContain("question 5");
  const reread = CanonicalSideChatSnapshotSchema.parse(await (await app().request(`/api/chats/${chatId}/side-chat`)).json());
  expect(reread.forkedFrom).toEqual({ seq: 4, turn: 2 });
  expect(reread.messages.map((m) => m.content)).toEqual(["What did we decide?", "Side answer"]);
});

it("keeps the whole chat for an ordinary /btw side chat", async () => {
  const created = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, {})).json());
  expect(created.forkedFrom).toBeUndefined();
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_q2", text: "Anything else?" });
  expect(generate.mock.calls[0]![0]).toContain("answer 8");
});

it("refuses a fork point outside this chat and bodies over 512 bytes", async () => {
  const other = await h.chats.create(h.owner(), { id: "chat_side_other", clientRequestId: "req_side_other", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other.chat.id, 2);
  expect((await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: otherIds[0] })).status).toBe(404);
  expect((await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: "msg_" + "x".repeat(600) })).status).toBe(413);
  expect((await post(`/api/chats/${chatId}/side-chat`, { extra: true })).status).toBe(400);
});

// Fault: re-forking keeps answers produced from the earlier context, so the side chat still "reads past the fork".
it("starts the side conversation over when the fork point moves", async () => {
  await post(`/api/chats/${chatId}/side-chat`, {});
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_whole", text: "Summarize everything" });
  const reforked = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[1] })).json());
  expect(reforked.forkedFrom).toEqual({ seq: 2, turn: 1 });
  expect(reforked.messages).toEqual([]);
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_after", text: "And now?" });
  expect(generate.mock.calls.at(-1)![0]).not.toContain("Summarize everything");
  const same = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[1] })).json());
  expect(same.messages.map((m) => m.content)).toEqual(["And now?", "Side answer"]);
});

// Fault: choosing another anchor hard-deletes the side conversation the owner already had.
it("keeps every anchor's side conversation when the owner asks at another turn", async () => {
  await post(`/api/chats/${chatId}/side-chat`, {});
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_keep_whole", text: "Summarize everything" });
  await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[1] });
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_keep_t1", text: "About turn one" });
  const other = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[5] })).json());
  expect(other.forkedFrom).toEqual({ seq: 6, turn: 3 });
  expect(other.messages).toEqual([]);
  const saved = await sql<{ content: string }>`SELECT content FROM chat_side_messages WHERE role='user' ORDER BY seq`.execute(h.fixture.db);
  expect(saved.rows.map((row) => row.content)).toEqual(["Summarize everything", "About turn one"]);
  // An empty create keeps the current anchor; `null` returns to the whole-chat conversation.
  const kept = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, {})).json());
  expect(kept.forkedFrom).toEqual({ seq: 6, turn: 3 });
  const turnOne = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[1] })).json());
  expect(turnOne.messages.map((m) => m.content)).toEqual(["About turn one", "Side answer"]);
  const whole = CanonicalSideChatSnapshotSchema.parse(await (await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: null })).json());
  expect(whole.forkedFrom).toBeUndefined();
  expect(whole.messages.map((m) => m.content)).toEqual(["Summarize everything", "Side answer"]);
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_keep_more", text: "One more" });
  const prompt = generate.mock.calls.at(-1)![0];
  expect(prompt).toContain("Summarize everything");
  expect(prompt).not.toContain("About turn one");
  const reread = CanonicalSideChatSnapshotSchema.parse(await (await app().request(`/api/chats/${chatId}/side-chat`)).json());
  expect(reread.messages.map((m) => m.content)).toEqual(["Summarize everything", "Side answer", "One more", "Side answer"]);
});

// Fault: the anchor moves while an answer is in flight, so the answer lands in a conversation it was not written for.
it("refuses to move the anchor while a side answer is in flight", async () => {
  await post(`/api/chats/${chatId}/side-chat`, {});
  await post(`/api/chats/${chatId}/side-chat/turns`, { clientRequestId: "req_side_busy_first", text: "First" });
  await sql`UPDATE chat_side_threads SET active_request_id='req_side_inflight', busy_until=now() + interval '1 minute'`.execute(h.fixture.db);
  expect((await post(`/api/chats/${chatId}/side-chat`, { forkedFromMessageId: ids[1] })).status).toBe(409);
  await sql`UPDATE chat_side_threads SET active_request_id=NULL, busy_until=NULL`.execute(h.fixture.db);
  const still = CanonicalSideChatSnapshotSchema.parse(await (await app().request(`/api/chats/${chatId}/side-chat`)).json());
  expect(still.forkedFrom).toBeUndefined();
  expect(still.messages.map((m) => m.content)).toEqual(["First", "Side answer"]);
});
