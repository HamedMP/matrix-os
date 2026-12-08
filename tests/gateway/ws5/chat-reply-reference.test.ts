import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { CanonicalCreateChatTurnRequestSchema } from "@matrix-os/contracts";
import { ChatAgentContext, ChatAgentContextError, contextPrompt } from "../../../packages/gateway/src/chat/agent-context.js";
import { createReplyResolver } from "../../../packages/gateway/src/chat/reply-reference.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
const chatId = "chat_reply";
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_reply", title: "Backoff" });
  ids = await seedChatMessages(h.fixture.db, chatId, 6);
  await sql`UPDATE chat_messages SET search_text = 'Step 2: add a backoff helper with jitter' WHERE id = ${ids[3]}`.execute(h.fixture.db);
});
afterEach(async () => { await h?.destroy(); });

const resolver = () => new ChatAgentContext({ repository: h.chats, agents: { get: async () => { throw new Error("none"); } } as never,
  enabled: () => true, replyResolver: createReplyResolver(h.fixture.db as never) });
const turn = (replyTo: unknown) => ({ clientRequestId: "req_reply_turn", baseRevision: 0, parts: [{ type: "text", text: "Make it 3 retries" }],
  selection: { instanceId: "inst_claude", model: "claude-opus-5" }, interactionMode: "default", permissionMode: "supervised", replyTo }) as never;

// Fault: the quoted excerpt comes from the client, or a reply reaches the model without its quote.
it("quotes the stored message, server-side, into the run context and the prompt", async () => {
  const prepared = await resolver().prepare(h.owner(), chatId, turn({ messageId: ids[3] }));
  expect(prepared.context?.reply).toEqual({ messageId: ids[3], role: "assistant", excerpt: "Step 2: add a backoff helper with jitter" });
  const prompt = contextPrompt("Make it 3 retries", prepared.context);
  expect(prompt).toContain("replying to an earlier answer of yours");
  expect(prompt).toContain("\"replyingTo\":\"Step 2: add a backoff helper with jitter\"");
  expect(CanonicalCreateChatTurnRequestSchema.safeParse({ ...(turn({ messageId: ids[3], excerpt: "client text" }) as object) }).success).toBe(false);
});

it("refuses a message from another chat, a rewound message, or a pending one", async () => {
  const other = await h.chats.create(h.owner(), { id: "chat_reply_other", clientRequestId: "req_reply_other", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other.chat.id, 2);
  await expect(resolver().prepare(h.owner(), chatId, turn({ messageId: otherIds[0] }))).rejects.toBeInstanceOf(ChatAgentContextError);
  await sql`UPDATE chat_messages SET rewound_by = 'rwd_reply000001' WHERE id = ${ids[5]}`.execute(h.fixture.db);
  await expect(resolver().prepare(h.owner(), chatId, turn({ messageId: ids[5] }))).rejects.toBeInstanceOf(ChatAgentContextError);
  await sql`UPDATE chat_messages SET state = 'pending' WHERE id = ${ids[1]}`.execute(h.fixture.db);
  await expect(resolver().prepare(h.owner(), chatId, turn({ messageId: ids[1] }))).rejects.toBeInstanceOf(ChatAgentContextError);
  const plain = await resolver().prepare(h.owner(), chatId, turn(undefined));
  expect(plain.context?.reply).toBeUndefined();
});

// Fault: a retried request id with a different reply target is accepted as the earlier turn.
it("makes the reply target part of the turn request identity, without changing it for ordinary turns", async () => {
  const { canonicalChatTurnRequestIdentity } = await import("@matrix-os/contracts");
  const base = { parts: [{ type: "text" as const, text: "Make it 3 retries" }], selection: { instanceId: "inst", model: "m" },
    interactionMode: "default" as const, permissionMode: "supervised" as const };
  const plain = canonicalChatTurnRequestIdentity(base);
  expect(plain).not.toContain("replyTo");
  const toA = canonicalChatTurnRequestIdentity({ ...base, replyTo: { messageId: "msg_a" } });
  const toB = canonicalChatTurnRequestIdentity({ ...base, replyTo: { messageId: "msg_b" } });
  expect(new Set([plain, toA, toB]).size).toBe(3);
});
