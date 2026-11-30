import { afterEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import { FACTORY_LIMITS, utf8Bytes, type FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import { ChatRepository } from "../../../../packages/gateway/src/chat/repository.js";
import type { ChatDatabase } from "../../../../packages/gateway/src/chat/database.js";
import { FactoryRepository, type MessageRow } from "../../../../packages/gateway/src/factory/store/repository.js";
import { createGithubThreadIntake } from "../../../../packages/gateway/src/factory/threads/adapters/github.js";
import { createFactoryChatMode } from "../../../../packages/gateway/src/factory/threads/chat-mode.js";
import { createFactoryAgentDelivery } from "../../../../packages/gateway/src/factory/threads/delivery.js";
import { createFactoryMembership } from "../../../../packages/gateway/src/factory/threads/membership.js";
import { createRespondEventHandler } from "../../../../packages/gateway/src/factory/threads/respond-events.js";
import type { ThreadChannelAdapter } from "../../../../packages/gateway/src/factory/threads/types.js";
import { OWNER_ID } from "../store/helpers.js";
import { createThreadsFixture, member, staticRespondContext, type ThreadsFixture } from "./helpers.js";

type StageMessage = FactoryRelayMessageOf<"stage.message">;
type RespondDispatch = FactoryRelayMessageOf<"respond.dispatch">;
const at = "2026-11-29T10:00:00.000Z";

// Fault detected in each case: work that was accepted (a message, a reply, a delivery) is lost or duplicated after a partial failure.
describe("factory conversation recovery", () => {
  let fx: ThreadsFixture;
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx?.threads.stop();
    await fx?.destroy();
  });

  const send = (body: string, i: number) =>
    fx.threads.receiveMessage({ runId: fx.run.id, channel: "slack", sourceId: `17328711${String(i).padStart(2, "0")}.000100`, body, ...member() });

  async function idleRun() {
    const done = await fx.stage("running");
    await fx.store.updateStageRun(done, ["running"], { status: "finished" });
  }

  it("keeps messages pending when building the respond context throws", async () => {
    fx = await createThreadsFixture();
    const starting = await fx.stage("dispatched");
    await send("status please", 1);
    await fx.delivery.deliverPending(fx.threadId); // Held while the stage starts.
    await fx.store.updateStageRun(starting, ["dispatched"], { status: "finished" });
    const delivery = createFactoryAgentDelivery({
      store: fx.store, db: fx.db, relay: fx.relay, log: () => undefined,
      respondContext: { build: async () => { throw new Error("registry unavailable"); } },
    });
    await expect(delivery.deliverPending(fx.threadId)).rejects.toThrow("registry unavailable");
    expect((await fx.store.pendingAgentMessages(fx.threadId)).map((message) => message.body)).toEqual(["status please"]);
    expect(await fx.store.activeStageRunForEmployee(fx.employeeId)).toBeUndefined();
  });

  it("recovers a respond step lost before its dispatch was sent, then delivers the batch again", async () => {
    let now = new Date("2026-11-29T10:00:00Z");
    fx = await createThreadsFixture({ now: () => now });
    const starting = await fx.stage("dispatched");
    await send("status please", 1);
    await fx.delivery.deliverPending(fx.threadId); // Held while the stage starts.
    await fx.store.updateStageRun(starting, ["dispatched"], { status: "finished" });
    // A restart between the stored step and the relay send: the step stays dispatched with its batch claimed.
    const lost = createFactoryAgentDelivery({
      store: fx.store, db: fx.db, relay: { send: async () => { throw new Error("gateway stopped"); } }, respondContext: staticRespondContext,
      now: () => now, log: () => undefined,
    });
    await expect(lost.deliverPending(fx.threadId)).rejects.toThrow("gateway stopped");
    expect(await fx.store.pendingAgentMessages(fx.threadId)).toHaveLength(0);
    const stranded = await fx.store.activeStageRunForEmployee(fx.employeeId);
    expect(stranded?.kind).toBe("respond");

    const delivery = createFactoryAgentDelivery({ store: fx.store, db: fx.db, relay: fx.relay, respondContext: staticRespondContext, now: () => now, log: () => undefined });
    await delivery.sweep();
    expect(fx.relay.sent).toHaveLength(0); // Not yet: the step may still be starting.

    now = new Date(now.getTime() + 11 * 60_000);
    expect(await delivery.sweep()).toBe(1);
    expect((await fx.store.getStageRun(stranded!.id))?.status).toBe("failed");
    const dispatch = fx.relay.sent.at(-1)?.message as RespondDispatch;
    expect(dispatch.type).toBe("respond.dispatch");
    expect(dispatch.messages.map((message) => message.body)).toEqual(["status please"]);
    await delivery.stop();
  });

  it("splits a burst of long messages into relay-sized batches instead of stalling", async () => {
    fx = await createThreadsFixture();
    const stageRunId = await fx.stage("dispatched");
    const long = (i: number) => `${i} ${"x".repeat(FACTORY_LIMITS.messageBytes - 16)}`;
    for (let i = 0; i < 9; i += 1) expect((await send(long(i), i)).ok).toBe(true);
    await fx.store.updateStageRun(stageRunId, ["dispatched"], { status: "running" });

    for (let i = 0; i < 3 && (await fx.store.pendingAgentMessages(fx.threadId)).length > 0; i += 1) {
      expect((await fx.delivery.deliverPending(fx.threadId)).state).toBe("typed");
    }
    expect(await fx.store.pendingAgentMessages(fx.threadId)).toHaveLength(0);
    const typed = fx.relay.sent.map((entry) => entry.message as StageMessage);
    expect(typed.length).toBeGreaterThan(1);
    for (const message of typed) expect(utf8Bytes(JSON.stringify(message))).toBeLessThanOrEqual(FACTORY_LIMITS.relayBodyBytes);
    expect(typed.flatMap((message) => message.messages.map((entry) => entry.body.split(" ")[0]))).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8"]);
  });

  it("finishes a respond step's reply and batch when the first attempt failed after recording the event", async () => {
    fx = await createThreadsFixture();
    await idleRun();
    await send("please rename the flag", 1);
    await fx.delivery.deliverPending(fx.threadId);
    const dispatch = fx.relay.sent.at(-1)!.message as RespondDispatch;
    const respond = createRespondEventHandler(fx.threads);
    const finished = {
      type: "stage.event" as const, stageRunId: dispatch.stageRunId, runId: fx.run.id, employeeId: fx.employeeId, seq: 1, at,
      event: { kind: "finished" as const, result: { reply: "Will do.", action: "rework" as const } },
    };
    vi.spyOn(fx.threads, "postFactoryMessage").mockRejectedValueOnce(new Error("database unavailable"));
    await expect(respond.handle(finished)).rejects.toThrow("database unavailable");

    expect(await respond.handle(finished)).toEqual({ status: 200, applied: false });
    const messages = await fx.store.listMessages(fx.threadId);
    expect(messages.filter((message) => message.body === "Will do.")).toHaveLength(1);
    expect(messages.find((message) => message.body === "please rename the flag")?.agent_delivery).toBe("handled");
    expect(fx.coordinator.requestRework).toHaveBeenCalledTimes(1);
    await fx.delivery.stop();
  });

  it("records a usage event's cost together with its sequence number", async () => {
    fx = await createThreadsFixture();
    await idleRun();
    await send("status please", 1);
    await fx.delivery.deliverPending(fx.threadId);
    const dispatch = fx.relay.sent.at(-1)!.message as RespondDispatch;
    const respond = createRespondEventHandler(fx.threads);
    const usage = {
      type: "stage.event" as const, stageRunId: dispatch.stageRunId, runId: fx.run.id, employeeId: fx.employeeId, seq: 1, at,
      event: { kind: "usage" as const, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.25, costBasis: "metered" as const },
    };
    vi.spyOn(FactoryRepository.prototype, "addStageUsage").mockRejectedValueOnce(new Error("database unavailable"));
    await expect(respond.handle(usage)).rejects.toThrow("database unavailable");
    expect(await respond.handle(usage)).toEqual({ status: 200, applied: true });
    expect(Number((await fx.store.getStageRun(dispatch.stageRunId))?.cost_usd)).toBeCloseTo(0.25);
    await fx.delivery.stop();
  });

  it("stores a rate-limited PR comment when GitHub redelivers it", async () => {
    let now = new Date("2026-11-29T10:00:00Z");
    fx = await createThreadsFixture({ now: () => now });
    fx.run = await fx.store.updateRun(fx.run.id, Number(fx.run.revision), { prNumber: 42, currentStage: "review", status: "running" });
    const intake = createGithubThreadIntake({
      store: fx.store, db: fx.db, threads: fx.threads, appLogins: [], log: () => undefined,
      registry: { getFactory: async () => ({ definition: { repo: "HamedMP/matrix-os", stages: [{ id: "review" }] } }) } as never,
      membership: createFactoryMembership({ isProjectMember: async () => false }, () => undefined),
      coordinator: () => ({ requestRework: fx.coordinator.requestRework }),
    });
    for (let i = 0; i < FACTORY_LIMITS.messagesPerMinutePerThread; i += 1) {
      await fx.threads.receiveMessage({ runId: fx.run.id, channel: "control_tower", sourceId: `req_${i}`, body: `note ${i}`, ...member() });
    }
    const comment: FactoryRelayMessageOf<"github.event"> = {
      type: "github.event", deliveryId: "delivery-1", event: "issue_comment", repo: "HamedMP/matrix-os", receivedAt: at,
      payload: { action: "created", issue: { number: 42, pull_request: {} }, comment: { id: 501, body: "Why this name?", user: { login: "eve-gh" } } },
    };
    expect((await intake.handle(comment)).status).toBe(429);
    now = new Date(now.getTime() + 61_000);
    expect((await intake.handle(comment)).status).toBe(200);
    expect((await fx.store.listMessages(fx.threadId, { limit: 200 })).some((message) => message.source_id === "issue_comment:501")).toBe(true);
  });

  it("stores a message and its channel deliveries together, so a retried post is mirrored", async () => {
    fx = await createThreadsFixture();
    const delivered: MessageRow[] = [];
    fx.threads.registerAdapter({ channel: "slack", deliver: async (message) => { delivered.push(message); return "delivered"; } });
    vi.spyOn(FactoryRepository.prototype, "enqueueDelivery").mockRejectedValueOnce(new Error("database unavailable"));
    await expect(fx.threads.postFactoryMessage(fx.threadId, "PR opened", { author: "factory:matrix-os", sourceId: "pr:1" })).rejects.toThrow("database unavailable");
    const posted = await fx.threads.postFactoryMessage(fx.threadId, "PR opened", { author: "factory:matrix-os", sourceId: "pr:1" });
    await fx.threads.idle();
    expect(delivered.map((message) => message.id)).toEqual([posted!.messageId]);
    expect((await fx.store.getMessage(posted!.messageId))?.deliveries).toEqual({ slack: "delivered" });
  });

  it("never sends a delivery twice when the outbox flush runs during the first send", async () => {
    fx = await createThreadsFixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const deliver = vi.fn(async () => { await gate; return "delivered" as const; });
    const adapter: ThreadChannelAdapter = { channel: "github", deliver };
    fx.threads.registerAdapter(adapter);
    await fx.threads.postFactoryMessage(fx.threadId, "Reply", { author: "factory:matrix-os", sourceId: "reply:1" });
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    const flushes = Promise.all([fx.threads.flushDeliveries(), fx.threads.flushDeliveries()]);
    release();
    await flushes;
    await fx.threads.idle();
    await fx.threads.flushDeliveries();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("writes a retried card-chat turn into the chat when the first chat write failed", async () => {
    fx = await createThreadsFixture();
    const owner = { type: "personal" as const, ownerId: OWNER_ID };
    const chats = new ChatRepository(fx.db as unknown as Kysely<ChatDatabase>);
    await chats.bootstrap();
    await chats.create(owner, { id: "chat_card00009", clientRequestId: "req_chatcreate9", title: "Card chat" });
    await fx.threads.openRunThread(fx.run, { chatId: "chat_card00009" });
    let failOnce = true;
    const chatDb = fx.db as unknown as Kysely<ChatDatabase>;
    const failingDb = new Proxy(chatDb, {
      get(target, property) {
        if (property === "transaction" && failOnce) { failOnce = false; return () => ({ execute: async () => { throw new Error("chat database unavailable"); } }); }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const mode = createFactoryChatMode({
      store: fx.store, threads: fx.threads, chatDb: failingDb, chatOutbox: chats,
      membership: createFactoryMembership({ isProjectMember: async () => true }), log: () => undefined,
    });
    const input = { userId: "user_owner", chatId: "chat_card00009", clientRequestId: "req_turn00099", text: "use the toggle" };
    await expect(mode.routeTurn(input)).rejects.toThrow("chat database unavailable");
    const retried = await mode.routeTurn(input);
    expect(retried.routed && retried.chatMessageId).toBeTruthy();
    const texts = (await chats.getMessages(owner, "chat_card00009", { afterSeq: 0, limit: 10 }))
      .map((message) => message.parts.map((part) => ("text" in part ? part.text : "")).join(""));
    expect(texts).toEqual(["use the toggle"]);
    await chats.release();
  });
});
