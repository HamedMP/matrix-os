import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
