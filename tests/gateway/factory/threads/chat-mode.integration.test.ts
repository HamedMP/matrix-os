import { afterEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import { ChatRepository } from "../../../../packages/gateway/src/chat/repository.js";
import type { ChatDatabase } from "../../../../packages/gateway/src/chat/database.js";
import { CanonicalChatOrchestrationError } from "../../../../packages/gateway/src/chat/orchestration-errors.js";
import {
  createFactoryChatMode, FACTORY_CHAT_NOT_DELIVERED, FACTORY_CHAT_TEXT_ONLY, FACTORY_MODE_NOTICE, type FactoryChatMode,
} from "../../../../packages/gateway/src/factory/threads/chat-mode.js";
import { createFactoryMembership } from "../../../../packages/gateway/src/factory/threads/membership.js";
import { OWNER_ID } from "../store/helpers.js";
import { createThreadsFixture, member, type ThreadsFixture } from "./helpers.js";

const owner = { type: "personal" as const, ownerId: OWNER_ID };
const CHAT_ID = "chat_card00001";
const principal = { userId: "user_owner", source: "jwt" as const };
const turn = (clientRequestId: string, text: string) => ({
  clientRequestId, baseRevision: 0, parts: [{ type: "text", text }], selection: {}, interactionMode: "default", permissionMode: "default",
});

describe("card chat factory mode", () => {
  let fx: ThreadsFixture;
  let chats: ChatRepository;
  let mode: FactoryChatMode;
  let original: { admitTurn: ReturnType<typeof vi.fn>; enqueueQueuedTurn: ReturnType<typeof vi.fn>; cancelRun: ReturnType<typeof vi.fn> };
  const outboxEvents: unknown[] = [];

  async function setup() {
    fx = await createThreadsFixture();
    chats = new ChatRepository(fx.db as unknown as Kysely<ChatDatabase>);
    await chats.bootstrap();
    await chats.create(owner, { id: CHAT_ID, clientRequestId: "req_chatcreate1", title: "Card chat" });
    chats.addOutboxObserver(({ event }) => { outboxEvents.push(event); });
    await fx.threads.openRunThread(fx.run, { chatId: CHAT_ID });
    mode = createFactoryChatMode({
      store: fx.store, threads: fx.threads, chatDb: fx.db as unknown as Kysely<ChatDatabase>, chatOutbox: chats,
      membership: createFactoryMembership({ isProjectMember: async (_projectId, userId) => userId === "user_owner" }), log: () => undefined,
    });
    fx.threads.registerAdapter(mode.adapter);
    original = { admitTurn: vi.fn(async () => "agent turn"), enqueueQueuedTurn: vi.fn(async () => "queued turn"), cancelRun: vi.fn(async () => "cancelled") };
  }

  afterEach(async () => {
    outboxEvents.length = 0;
    await fx?.threads.stop();
    await chats?.release();
    await fx?.destroy();
  });

  const chatTexts = async () => (await chats.getMessages(owner, CHAT_ID, { afterSeq: 0, limit: 100 }))
    .map((message) => [message.role, message.parts.map((part) => ("text" in part ? part.text : "")).join("")]);

  it("routes a new turn to the factory thread instead of starting the chat's agent", async () => {
    await setup();
    const wrapped = mode.wrapOrchestrator(original);
    const error = await wrapped.admitTurn(principal, owner, CHAT_ID, turn("req_turn00001", "use the existing toggle")).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CanonicalChatOrchestrationError);
    expect((error as CanonicalChatOrchestrationError).safeError).toMatchObject({ code: "chat_busy", safeMessage: FACTORY_MODE_NOTICE });
    expect(original.admitTurn).not.toHaveBeenCalled();

    const thread = await fx.store.listMessages(fx.threadId);
    expect(thread.map((message) => [message.channel, message.author, message.member, message.body]))
      .toEqual([["chat", "user:user_owner", true, "use the existing toggle"]]);
    expect(await chatTexts()).toEqual([["user", "use the existing toggle"]]);
    expect(outboxEvents).toContainEqual(expect.objectContaining({ chatId: CHAT_ID, eventType: "chat.updated" }));

    // A retried request with the same client id is stored once.
    await expect(wrapped.enqueueQueuedTurn(principal, owner, CHAT_ID, turn("req_turn00001", "use the existing toggle"))).rejects.toBeInstanceOf(CanonicalChatOrchestrationError);
    expect(await fx.store.listMessages(fx.threadId)).toHaveLength(1);
    expect(await chatTexts()).toHaveLength(1);
    expect(await wrapped.cancelRun()).toBe("cancelled");
    // Fault detected: a request id shared across callers matched the first caller's message, and the second message was dropped.
    await expect(wrapped.admitTurn({ userId: "user_other" }, owner, CHAT_ID, turn("req_turn00001", "a different message"))).rejects.toBeInstanceOf(CanonicalChatOrchestrationError);
    expect((await fx.store.listMessages(fx.threadId)).map((message) => message.body)).toEqual(["use the existing toggle", "a different message"]);
  });

  // Fault detected: a turn the factory never received is reported to the client as a hand-off.
  it("does not report an attachment-only or over-limit turn as handed to the factory", async () => {
    await setup();
    const wrapped = mode.wrapOrchestrator(original);
    const attachmentOnly = { ...turn("req_turn00010", ""), parts: [{ type: "attachment_reference", path: "uploads/spec.pdf", name: "spec.pdf" }] };
    const withFile = { ...turn("req_turn00013", "see file"), parts: [{ type: "text", text: "see file" }, attachmentOnly.parts[0]] };
    const first = await wrapped.admitTurn(principal, owner, CHAT_ID, attachmentOnly).catch((caught: unknown) => caught);
    expect((first as CanonicalChatOrchestrationError).safeError).toMatchObject({ code: "chat_busy", safeMessage: FACTORY_CHAT_TEXT_ONLY });
    const long = await wrapped.admitTurn(principal, owner, CHAT_ID, turn("req_turn00011", "x".repeat(9 * 1024))).catch((caught: unknown) => caught);
    expect((long as CanonicalChatOrchestrationError).safeError).toMatchObject({ code: "chat_busy", safeMessage: FACTORY_CHAT_TEXT_ONLY });
    const mixed = await wrapped.admitTurn(principal, owner, CHAT_ID, withFile).catch((caught: unknown) => caught);
    expect((mixed as CanonicalChatOrchestrationError).safeError).toMatchObject({ code: "chat_busy", safeMessage: FACTORY_CHAT_TEXT_ONLY });
    for (const error of [first, long, mixed]) expect((error as CanonicalChatOrchestrationError).safeError.safeMessage).not.toBe(FACTORY_MODE_NOTICE);
    expect(original.admitTurn).not.toHaveBeenCalled();
    expect(await fx.store.listMessages(fx.threadId)).toHaveLength(0);
    expect(await chatTexts()).toHaveLength(0);
  });

  it("reports other receive failures as not delivered", async () => {
    await setup();
    const failing = createFactoryChatMode({
      store: fx.store, threads: { ...fx.threads, receiveMessage: async () => ({ ok: false as const, code: "not_found" as const }) },
      chatDb: fx.db as unknown as Kysely<ChatDatabase>, chatOutbox: chats,
      membership: createFactoryMembership({ isProjectMember: async () => true }), log: () => undefined,
    });
    const error = await failing.wrapOrchestrator(original).admitTurn(principal, owner, CHAT_ID, turn("req_turn00012", "hello")).catch((caught: unknown) => caught);
    expect((error as CanonicalChatOrchestrationError).safeError).toMatchObject({ code: "chat_busy", safeMessage: FACTORY_CHAT_NOT_DELIVERED });
    expect(original.admitTurn).not.toHaveBeenCalled();
  });

  it("shows factory messages, agent replies and other channels' messages in the chat", async () => {
    await setup();
    await fx.threads.postFactoryMessage(fx.threadId, "Implement started on Ada.", { author: "factory:matrix-os" });
    await fx.threads.receiveMessage({ runId: fx.run.id, channel: "slack", sourceId: "1732870000.000100", body: "rename the flag", ...member("Nima") });
    await fx.threads.postFactoryMessage(fx.threadId, "Renaming it now.", { author: "employee:emp_ada000001", authorName: "Ada" });
    await fx.threads.idle();
    expect(await chatTexts()).toEqual([
      ["assistant", "Implement started on Ada."],
      ["user", "Nima via Slack: rename the flag"],
      ["assistant", "Renaming it now."],
    ]);
    const stored = await fx.store.listMessages(fx.threadId);
    expect(stored.every((message) => message.deliveries.chat === "delivered")).toBe(true);
  });

  it("commits a chat message only together with its live update event", async () => {
    await setup();
    const failing = vi.spyOn(ChatRepository.prototype, "appendOutboxEvent").mockRejectedValueOnce(new Error("outbox down"));
    const wrapped = mode.wrapOrchestrator(original);
    await expect(wrapped.admitTurn(principal, owner, CHAT_ID, turn("req_turn00004", "hi"))).rejects.toMatchObject({ safeError: { safeMessage: FACTORY_CHAT_NOT_DELIVERED } });
    expect(await chatTexts()).toEqual([]);
    failing.mockRestore();
    await expect(wrapped.admitTurn(principal, owner, CHAT_ID, turn("req_turn00004", "hi"))).rejects.toMatchObject({ safeError: { safeMessage: FACTORY_MODE_NOTICE } });
    expect(await chatTexts()).toEqual([["user", "hi"]]);
    expect(outboxEvents).toContainEqual(expect.objectContaining({ chatId: CHAT_ID, eventType: "chat.updated" }));
  });

  // Fault detected: another owner's caller wrote into this card chat and its factory thread by naming the chat ID.
  it("leaves another owner's turn to the original owner-scoped check", async () => {
    await setup();
    const other = { type: "personal" as const, ownerId: "owner_other01" };
    expect(await mode.wrapOrchestrator(original).admitTurn({ userId: "user_other", source: "jwt" }, other, CHAT_ID, turn("req_turn00005", "hi"))).toBe("agent turn");
    expect([original.admitTurn.mock.calls[0]?.[1], await fx.store.listMessages(fx.threadId), await chatTexts()]).toEqual([other, [], []]);
  });

  it("labels a non-member's chat message and never applies their command", async () => {
    await setup();
    const wrapped = mode.wrapOrchestrator(original);
    await expect(wrapped.admitTurn({ userId: "user_guest", source: "jwt" }, owner, CHAT_ID, turn("req_turn00002", "/stop"))).rejects.toBeInstanceOf(CanonicalChatOrchestrationError);
    const [message] = await fx.store.listMessages(fx.threadId);
    expect(message).toMatchObject({ member: false, command: null, agent_delivery: "pending" });
    expect(fx.coordinator.applyCommand).not.toHaveBeenCalled();
  });

  it("returns to normal once the run ends", async () => {
    await setup();
    await fx.store.updateRun(fx.run.id, Number(fx.run.revision), { status: "done", outcome: "merged_clean", finishedAt: new Date() });
    expect(await mode.bindingForChat(CHAT_ID)).toBeNull();
    const wrapped = mode.wrapOrchestrator(original);
    expect(await wrapped.admitTurn(principal, owner, CHAT_ID, turn("req_turn00003", "thanks"))).toBe("agent turn");
    expect(await fx.store.listMessages(fx.threadId)).toHaveLength(0);
  });

  it("skips the mirror when the card's chat no longer exists", async () => {
    await setup();
    await fx.db.deleteFrom("chats" as never).where("id" as never, "=", CHAT_ID as never).execute();
    const posted = await fx.threads.postFactoryMessage(fx.threadId, "Still working.", { author: "factory:matrix-os" });
    await fx.threads.idle();
    expect((await fx.store.getMessage(posted!.messageId))?.deliveries).toEqual({ chat: "skipped" });
  });
});
