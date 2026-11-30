import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageRow } from "../../../../packages/gateway/src/factory/store/repository.js";
import type { ThreadChannelAdapter } from "../../../../packages/gateway/src/factory/threads/types.js";
import { createControlTowerMessages } from "../../../../packages/gateway/src/factory/threads/adapters/control-tower.js";
import { createThreadsFixture, member, type ThreadsFixture } from "./helpers.js";

function spyAdapter(channel: ThreadChannelAdapter["channel"], extra: Partial<ThreadChannelAdapter> = {}) {
  const delivered: MessageRow[] = [];
  const adapter: ThreadChannelAdapter = {
    channel,
    async deliver(message) {
      delivered.push(message);
      return { state: "delivered", externalId: `ext_${message.seq}` };
    },
    ...extra,
  };
  return { adapter, delivered };
}

describe("factory thread service", () => {
  let fx: ThreadsFixture;
  afterEach(async () => {
    await fx?.threads.stop();
    await fx?.destroy();
  });

  it("stores a factory message once and hands it to every registered adapter", async () => {
    fx = await createThreadsFixture();
    const slack = spyAdapter("slack");
    const linear = spyAdapter("linear");
    fx.threads.registerAdapter(slack.adapter);
    fx.threads.registerAdapter(linear.adapter);

    const first = await fx.threads.postFactoryMessage(fx.threadId, "Ready to merge?", { author: "factory:matrix-os", sourceId: "ship:1" });
    const again = await fx.threads.postFactoryMessage(fx.threadId, "Ready to merge?", { author: "factory:matrix-os", sourceId: "ship:1" });
    await fx.threads.idle();

    expect(again?.messageId).toBe(first?.messageId);
    const messages = await fx.store.listMessages(fx.threadId);
    expect(messages).toHaveLength(1);
    expect(slack.delivered.map((message) => message.id)).toEqual([first!.messageId]);
    expect(linear.delivered.map((message) => message.id)).toEqual([first!.messageId]);
    const stored = await fx.store.getMessage(first!.messageId);
    expect(stored?.deliveries).toEqual({ slack: "delivered", linear: "delivered" });
    expect(stored?.agent_delivery).toBeNull();
    expect((await fx.store.getDelivery(first!.messageId, "slack"))?.external_id).toBe("ext_1");
  });

  it("opens one run thread per run bound to the card's chat, and one direct thread per employee", async () => {
    fx = await createThreadsFixture();
    const again = await fx.threads.openRunThread(fx.run, { chatId: "chat_card00001" });
    expect(again.threadId).toBe(fx.threadId);
    expect((await fx.store.getThread(fx.threadId))?.chat_id).toBe("chat_card00001");
    const direct = await fx.threads.openEmployeeThread({ id: fx.employeeId });
    expect((await fx.threads.openEmployeeThread({ id: fx.employeeId })).threadId).toBe(direct.threadId);
  });

  it("skips adapters that do not apply and retries a failed delivery from the outbox", async () => {
    let now = new Date("2026-11-29T10:00:00Z");
    fx = await createThreadsFixture({ now: () => now });
    let fail = true;
    const flaky: ThreadChannelAdapter = {
      channel: "slack",
      deliver: vi.fn(async () => (fail ? { state: "pending" as const, code: "slack_unavailable", retryAfterMs: 1000 } : "delivered" as const)),
    };
    const skipped = spyAdapter("linear", { appliesTo: () => false });
    fx.threads.registerAdapter(flaky);
    fx.threads.registerAdapter(skipped.adapter);

    const posted = await fx.threads.postFactoryMessage(fx.threadId, "Implement started on Ada.", { author: "factory:matrix-os" });
    await fx.threads.idle();
    expect((await fx.store.getMessage(posted!.messageId))?.deliveries).toEqual({ slack: "pending" });
    expect(skipped.delivered).toHaveLength(0);

    fail = false;
    expect(await fx.threads.flushDeliveries()).toBe(0); // Not due yet.
    now = new Date(now.getTime() + 2000);
    expect(await fx.threads.flushDeliveries()).toBe(1);
    expect((await fx.store.getMessage(posted!.messageId))?.deliveries).toEqual({ slack: "delivered" });
  });

  it("marks a delivery failed after repeated failures, and a throwing adapter never blocks the post", async () => {
    let now = new Date("2026-11-29T10:00:00Z");
    fx = await createThreadsFixture({ now: () => now });
    fx.threads.registerAdapter({ channel: "github", deliver: async () => { throw new Error("boom"); } });
    const posted = await fx.threads.postFactoryMessage(fx.threadId, "PR opened", { author: "factory:matrix-os" });
    expect(posted).not.toBeNull();
    await fx.threads.idle();
    for (let i = 0; i < 10; i += 1) {
      now = new Date(now.getTime() + 11 * 60_000);
      await fx.threads.flushDeliveries();
    }
    expect((await fx.store.getMessage(posted!.messageId))?.deliveries).toEqual({ github: "failed" });
  });

  it("mirrors people's messages only to adapters that mirror people, never back to where they were written", async () => {
    fx = await createThreadsFixture();
    const chat = spyAdapter("chat", { mirrorsPeople: true });
    const slack = spyAdapter("slack", { mirrorsPeople: true });
    const linear = spyAdapter("linear");
    for (const spy of [chat, slack, linear]) fx.threads.registerAdapter(spy.adapter);

    const result = await fx.threads.receiveMessage({
      runId: fx.run.id, channel: "slack", sourceId: "1732870000.000100", body: "use the existing settings toggle component", ...member(),
    });
    await fx.threads.idle();
    expect(result.ok).toBe(true);
    expect(chat.delivered).toHaveLength(1);
    expect(slack.delivered).toHaveLength(0);
    expect(linear.delivered).toHaveLength(0);
  });

  it("dedupes people's messages on channel and source id, and drops the factory's own events", async () => {
    fx = await createThreadsFixture();
    const input = { runId: fx.run.id, channel: "slack" as const, sourceId: "1732870000.000200", body: "hello", ...member() };
    const first = await fx.threads.receiveMessage(input);
    const second = await fx.threads.receiveMessage(input);
    expect(first.ok && second.ok && second.duplicate && second.message.id === first.message.id).toBe(true);
    expect(await fx.threads.receiveMessage({ ...input, sourceId: "x1", author: "employee:emp_ada000001" })).toEqual({ ok: false, code: "dropped_own_event" });
    expect(await fx.threads.receiveMessage({ ...input, sourceId: "x2", body: "x".repeat(9000) })).toEqual({ ok: false, code: "payload_too_large" });
    expect(await fx.threads.receiveMessage({ ...input, runId: "run_missing0001", sourceId: "x3" })).toEqual({ ok: false, code: "not_found" });
  });

  it("refuses more than 30 messages a minute and more than 100 undelivered per thread", async () => {
    let now = new Date("2026-11-29T10:00:00Z");
    fx = await createThreadsFixture({ now: () => now });
    const send = (i: number) => fx.threads.receiveMessage({ runId: fx.run.id, channel: "control_tower", sourceId: `req_${i}`, body: `note ${i}`, ...member() });
    for (let i = 0; i < 30; i += 1) expect((await send(i)).ok).toBe(true);
    expect(await send(30)).toEqual({ ok: false, code: "rate_limited" });

    for (let minute = 1; minute <= 3; minute += 1) {
      now = new Date(now.getTime() + 61_000);
      for (let i = 0; i < 30; i += 1) await send(minute * 100 + i);
    }
    // 30 + 30 + 30 + 10 accepted before the undelivered cap (nobody can take them: no stage, no employee yet).
    expect(await fx.store.countUndelivered(fx.threadId)).toBe(100);
    now = new Date(now.getTime() + 61_000);
    expect(await send(999)).toEqual({ ok: false, code: "rate_limited" });
  });

  it("keys Control Tower posts per caller and keeps direct threads owner-only", async () => {
    fx = await createThreadsFixture();
    const ct = createControlTowerMessages({ store: fx.store, threads: fx.threads });
    const nima = { userId: "user_nima", owner: false, projectIds: ["proj_demo"] }, owner = { userId: "user_owner", owner: true, projectIds: "all" as const };
    await ct.post({ caller: nima, target: { runId: fx.run.id }, clientMessageId: "req_ct000001", body: "private note" });
    const other = await ct.post({ caller: { ...nima, userId: "user_bob" }, target: { runId: fx.run.id }, clientMessageId: "req_ct000001", body: "mine" });
    expect(other).toMatchObject({ status: 201, body: { duplicate: false, message: { body: "mine", author: "user:user_bob" } } });
    await ct.post({ caller: owner, target: { runId: fx.run.id }, clientMessageId: "req_ct000002", body: "run note" });
    expect((await ct.post({ caller: owner, target: { employeeId: fx.employeeId }, clientMessageId: "req_ct000002", body: "x" })).status).toBe(400);
    expect((await ct.post({ caller: nima, target: { employeeId: fx.employeeId }, clientMessageId: "req_ct000003", body: "hi Ada" })).status).toBe(404);
  });
});
