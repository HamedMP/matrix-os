import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackThreadAdapter, type SlackThreadAdapter } from "../../../../../packages/gateway/src/factory/adapters/slack/adapter.js";
import type { FactorySlackClient, SlackPostOutcome } from "../../../../../packages/gateway/src/factory/adapters/slack/client.js";
import { createFactoryThreads, type FactoryThreads } from "../../../../../packages/gateway/src/factory/threads/thread-service.js";
import { createFactoryStoreFixture, claimInput, employeeInput, type FactoryStoreFixture } from "../../store/helpers.js";
import { CHANNEL } from "./fixtures.js";

let fx: FactoryStoreFixture;
let clock: Date;
let adapter: SlackThreadAdapter;
let threads: FactoryThreads;
let threadId: string;
let taskId: string;
let outcomes: SlackPostOutcome[];
let tsCounter: number;
let channelForThread: string | null;
const post = vi.fn<FactorySlackClient["post"]>();

function nextTs() { tsCounter += 1; return `17123457${String(tsCounter).padStart(2, "0")}.000100`; }

beforeEach(async () => {
  clock = new Date("2026-11-20T10:00:00Z");
  fx = await createFactoryStoreFixture(() => clock);
  outcomes = []; tsCounter = 0; channelForThread = CHANNEL;
  post.mockReset();
  post.mockImplementation(async () => outcomes.shift() ?? { kind: "posted", ts: nextTs(), duplicate: false });
  const card = await fx.card("task_slack1");
  taskId = card.id;
  const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_outbox001"));
  adapter = createSlackThreadAdapter({
    store: fx.store, client: { post, react: async () => true }, resolveChannel: async () => channelForThread,
  });
  threads = createFactoryThreads({ store: fx.store, now: () => clock, log: () => undefined });
  threads.registerAdapter(adapter);
  threadId = (await threads.openRunThread(run, null)).threadId;
});
afterEach(async () => { await threads.stop(); adapter.close(); await fx.destroy(); });

async function say(body: string) {
  const posted = await threads.postFactoryMessage(threadId, body, { author: "employee:emp_ada000001", authorName: "Ada" });
  await threads.idle();
  return posted!.messageId;
}
const state = async (messageId: string) => (await fx.store.getDelivery(messageId, "slack"))?.state;
const linkThread = () => fx.store.updateThreadLinks(threadId, { slackChannel: CHANNEL, slackThreadTs: "1712345600.000100" });

describe("Slack employee persona", () => {
  // Fault detected: employee replies posted as the Matrix bot, or factory messages borrowed an employee's identity.
  it("posts employee replies under the employee's name and avatar and keeps the bot for factory messages", async () => {
    adapter.close();
    const persona = vi.fn(async (employeeId: string) => (employeeId === "emp_ada000001"
      ? { username: "Ada Lovelace", iconUrl: "https://app.example.com/factory/avatars/abc" } : null));
    const personaAdapter = createSlackThreadAdapter({
      store: fx.store, client: { post, react: async () => true }, resolveChannel: async () => channelForThread, persona,
    });
    const personaThreads = createFactoryThreads({ store: fx.store, now: () => clock, log: () => undefined });
    personaThreads.registerAdapter(personaAdapter);
    await linkThread();
    await personaThreads.postFactoryMessage(threadId, "Starting implement", { author: "employee:emp_ada000001", authorName: "Ada" });
    await personaThreads.postFactoryMessage(threadId, "Run queued", { author: "factory:matrix-os", authorName: "Factory" });
    await personaThreads.idle();
    const [employee, factory] = post.mock.calls.map(([input]) => input);
    expect(employee).toMatchObject({ text: "Starting implement", username: "Ada Lovelace", iconUrl: "https://app.example.com/factory/avatars/abc" });
    expect(factory).toMatchObject({ text: "Factory: Run queued" });
    expect(factory).not.toHaveProperty("username");
    expect(persona).toHaveBeenCalledTimes(1);
    await personaThreads.stop();
    personaAdapter.close();
  });

  it("keeps the bot identity and the name prefix when the persona lookup fails", async () => {
    adapter.close();
    const failing = createSlackThreadAdapter({
      store: fx.store, client: { post, react: async () => true }, resolveChannel: async () => channelForThread,
      persona: async () => { throw new Error("StoreDown"); },
    });
    const failingThreads = createFactoryThreads({ store: fx.store, now: () => clock, log: () => undefined });
    failingThreads.registerAdapter(failing);
    await linkThread();
    const posted = await failingThreads.postFactoryMessage(threadId, "hello", { author: "employee:emp_ada000001", authorName: "Ada" });
    await failingThreads.idle();
    expect(post.mock.calls[0]![0]).toMatchObject({ text: "Ada: hello" });
    expect(post.mock.calls[0]![0]).not.toHaveProperty("username");
    expect(await state(posted!.messageId)).toBe("delivered");
    await failingThreads.stop();
    failing.close();
  });
});

describe("Slack thread adapter", () => {
  it("posts the run's root once, then each message as a reply", async () => {
    const first = await say("Starting implement");
    const second = await say("Opened PR #12");
    const keys = post.mock.calls.map(([input]) => input.clientMessageId);
    expect(keys).toEqual([`root.${threadId}`, `msg.${first}`, `msg.${second}`]);
    expect(post.mock.calls[0]![0].text).toContain("MOS-1 · Fix login");
    expect(post.mock.calls[1]![0]).toMatchObject({ channel: CHANNEL, threadTs: "1712345701.000100", text: "Ada: Starting implement" });
    expect(await fx.store.getThread(threadId)).toMatchObject({ slack_channel: CHANNEL, slack_thread_ts: "1712345701.000100" });
    expect(await state(second)).toBe("delivered");
    expect((await fx.store.getMessage(second))!.deliveries).toMatchObject({ slack: "delivered" });
  });

  it("serializes two first messages so only one root is posted, in order", async () => {
    const [a, b] = await Promise.all([
      threads.postFactoryMessage(threadId, "one", { author: "employee:emp_ada000001", authorName: "Ada" }),
      threads.postFactoryMessage(threadId, "two", { author: "employee:emp_ada000001", authorName: "Ada" }),
    ]);
    await threads.idle();
    const roots = post.mock.calls.filter(([input]) => input.clientMessageId.startsWith("root."));
    expect(roots).toHaveLength(1);
    expect(await state(a!.messageId)).toBe("delivered");
    expect(await state(b!.messageId)).toBe("delivered");
  });

  it("mirrors people from other channels with a label and never echoes Slack's own messages", async () => {
    await linkThread();
    await threads.receiveMessage({ threadId, channel: "linear", sourceId: "lin-1", author: "user:user_nima", authorName: "Nima", member: true, body: "please add a test" });
    await threads.receiveMessage({ threadId, channel: "slack", sourceId: `${CHANNEL}:1712345690.000200`, author: "user:user_nima", authorName: "Nima", member: true, body: "already in Slack" });
    await threads.idle();
    expect(post.mock.calls.map(([input]) => input.text)).toEqual(["[Nima via Linear] please add a test"]);
  });

  it("adopts the mention that created the card instead of posting a new root", async () => {
    await adapter.rememberOrigin(taskId, { channel: CHANNEL, ts: "1712345600.000100" });
    const message = await say("Received. Starting.");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ clientMessageId: `msg.${message}`, threadTs: "1712345600.000100" });
  });

  // Fault: the origin lived only in memory for 1 h, so a card queued longer, or across a restart, lost its Slack thread.
  it("adopts the mention after a restart and hours in the queue, then forgets the origin", async () => {
    await adapter.rememberOrigin(taskId, { channel: CHANNEL, ts: "1712345600.000100" });
    adapter.close();
    clock = new Date(clock.getTime() + 2 * 60 * 60 * 1000);
    adapter = createSlackThreadAdapter({ store: fx.store, client: { post, react: async () => true }, resolveChannel: async () => channelForThread });
    threads.registerAdapter(adapter);
    const message = await say("Received. Starting.");
    expect(post.mock.calls.map(([input]) => input)).toEqual([expect.objectContaining({ clientMessageId: `msg.${message}`, threadTs: "1712345600.000100" })]);
    expect(await fx.store.slackCardOrigin(taskId)).toBeNull();
  });

  it("retries a 429 after Slack's delay", async () => {
    await linkThread();
    outcomes.push({ kind: "rate_limited", retryAfterSeconds: 30 });
    const message = await say("one");
    const row = await fx.store.getDelivery(message, "slack");
    expect(row).toMatchObject({ state: "pending", last_code: "rate_limited" });
    expect(new Date(row!.next_attempt_at).getTime() - clock.getTime()).toBe(30_000);
    clock = new Date(clock.getTime() + 31_000);
    await threads.flushDeliveries();
    expect(await state(message)).toBe("delivered");
    expect(post.mock.calls.map(([input]) => input.clientMessageId)).toEqual([`msg.${message}`, `msg.${message}`]);
  });

  it("leaves a transient failure pending for the outbox backoff", async () => {
    await linkThread();
    outcomes.push({ kind: "retry" });
    const message = await say("flaky");
    expect(await fx.store.getDelivery(message, "slack")).toMatchObject({ state: "pending", last_code: "slack_unavailable" });
  });

  it("marks an uncertain post as uncertain, never replays it, and moves on", async () => {
    await linkThread();
    outcomes.push({ kind: "uncertain" });
    const first = await say("maybe posted");
    const second = await say("next");
    clock = new Date(clock.getTime() + 3_600_000);
    await threads.flushDeliveries();
    expect(await state(first)).toBe("uncertain");
    expect(await state(second)).toBe("delivered");
    expect(post.mock.calls.filter(([input]) => input.clientMessageId === `msg.${first}`)).toHaveLength(1);
  });

  it("posts a fresh root after an uncertain root instead of reusing its key", async () => {
    outcomes.push({ kind: "uncertain" });
    const first = await say("one");
    expect(await state(first)).toBe("uncertain");
    const second = await say("two");
    expect(post.mock.calls.map(([input]) => input.clientMessageId)).toEqual([`root.${threadId}`, `root.${threadId}.${first}`, `msg.${second}`]);
  });

  // Fault detected: after a restart the next message reused the uncertain root key, got the old unknown outcome back,
  // and was marked uncertain without ever being posted.
  it("posts a fresh root after an uncertain root even when the gateway restarted in between", async () => {
    outcomes.push({ kind: "uncertain" });
    const first = await say("one");
    expect(await fx.store.getDelivery(first, "slack")).toMatchObject({ state: "uncertain", last_code: "slack_root_uncertain" });
    adapter.close(); // A restart (or eviction at the cap) drops the in-memory replacement key.
    const second = await say("two");
    expect(post.mock.calls.map(([input]) => input.clientMessageId)).toEqual([`root.${threadId}`, `root.${threadId}.${first}`, `msg.${second}`]);
    expect(await state(second)).toBe("delivered");
  });

  it("marks a permanent refusal as failed", async () => {
    await linkThread();
    outcomes.push({ kind: "rejected", status: 403 });
    expect(await state(await say("refused"))).toBe("failed");
  });

  it("skips Slack when the factory has no Slack channel, and leaves unlinked employee threads out", async () => {
    channelForThread = null;
    expect(await state(await say("no slack"))).toBe("skipped");
    await fx.store.createEmployee(employeeInput("emp_ada000001", "ada"));
    const { threadId: direct } = await threads.openEmployeeThread({ id: "emp_ada000001" });
    const posted = await threads.postFactoryMessage(direct, "hi", { author: "employee:emp_ada000001", authorName: "Ada" });
    await threads.idle();
    expect(await fx.store.getDelivery(posted!.messageId, "slack")).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  });

  it("cuts long bodies to Slack's 4 KiB limit", async () => {
    await linkThread();
    await say("ü".repeat(4_000));
    expect(Buffer.byteLength(post.mock.calls[0]![0].text)).toBeLessThanOrEqual(4 * 1024);
  });
});
