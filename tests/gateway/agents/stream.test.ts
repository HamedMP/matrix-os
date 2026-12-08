import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseAgentsServerFrame, type AgentsServerFrame } from "@matrix-os/contracts/agents-orchestration";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService, type InboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsStreamHub, type AgentsStreamHub } from "../../../packages/gateway/src/agents/stream-hub.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";

function recorder(options: { backlog?: () => number; failAfter?: number } = {}) {
  const frames: AgentsServerFrame[] = [];
  let closed = false;
  let sends = 0;
  return {
    frames,
    get closed() { return closed; },
    events: () => frames.filter((frame): frame is Extract<AgentsServerFrame, { type: "event" }> => frame.type === "event"),
    subscriber: {
      send(frame: AgentsServerFrame) {
        sends += 1;
        if (options.failAfter !== undefined && sends > options.failAfter) throw new Error("socket gone");
        // Every frame the hub produces must parse with the consumer's real parser.
        const parsed = parseAgentsServerFrame(JSON.stringify(frame));
        if (!parsed) throw new Error(`unparseable frame ${JSON.stringify(frame)}`);
        frames.push(parsed);
      },
      close() { closed = true; },
      ...(options.backlog ? { backlog: options.backlog } : {}),
    },
  };
}

describe("agents stream hub", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let hub: AgentsStreamHub;
  let inbox: InboxService;
  let clock: number;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    await bootstrapAgentsDatabase(fixture.db);
    clock = Date.parse("2026-12-08T01:00:00Z");
    hub = createAgentsStreamHub({ db: fixture.db, now: () => clock, heartbeatMs: 60_000 });
    inbox = createInboxService({ db: fixture.db, now: () => new Date(clock), onChange: (change) => hub.notify(change.ownerId) });
  });
  afterEach(async () => {
    hub.shutdown();
    await fixture.close();
  });

  it("sends live events in seq order to a subscriber that starts at the head", async () => {
    const client = recorder();
    await hub.subscribe(OWNER, null, client.subscriber);
    expect(client.frames[0]).toEqual({ type: "ready", seq: 0 });
    await inbox.upsert(OWNER, terminalItem("w1:a"));
    await inbox.upsert(OWNER, terminalItem("w1:b"));
    await hub.settled(OWNER);
    const seqs = client.events().map((frame) => frame.seq);
    expect(seqs).toHaveLength(2);
    expect(seqs[1]).toBeGreaterThan(seqs[0]!);
    expect(client.events()[0]!.event.type).toBe("inbox.item.upserted");
  });

  it("replays everything after a cursor in order, then continues live", async () => {
    const a = (await inbox.upsert(OWNER, terminalItem("w1:a")))!;
    await inbox.upsert(OWNER, terminalItem("w1:b"));
    await inbox.upsert(OWNER, terminalItem("w1:c"));
    const client = recorder();
    await hub.subscribe(OWNER, a.seq, client.subscriber);
    await inbox.upsert(OWNER, terminalItem("w1:d"));
    await hub.settled(OWNER);
    const refs = client.events().map((frame) => (frame.event.payload as { item: { sourceRef: string } }).item.sourceRef);
    expect(refs).toEqual(["w1:b", "w1:c", "w1:d"]);
  });

  it("asks for a resnapshot when the cursor is older than the retained log or past the head", async () => {
    for (const ref of ["w1:a", "w1:b", "w1:c"]) await inbox.upsert(OWNER, terminalItem(ref));
    clock += 8 * 86_400_000;
    await inbox.upsert(OWNER, terminalItem("w1:d"));
    expect(await hub.sweepEvents()).toBe(3);
    const stale = recorder();
    await hub.subscribe(OWNER, 1, stale.subscriber);
    expect(stale.frames[0]).toMatchObject({ type: "snapshot-required", seq: 4 });
    const future = recorder();
    await hub.subscribe(OWNER, 999, future.subscriber);
    expect(future.frames[0]).toMatchObject({ type: "snapshot-required" });
  });

  it("forces a resnapshot for a subscriber whose transport backlog is over 1 MiB", async () => {
    let backlog = 0;
    const slow = recorder({ backlog: () => backlog });
    const fast = recorder();
    await hub.subscribe(OWNER, null, slow.subscriber);
    await hub.subscribe(OWNER, null, fast.subscriber);
    backlog = 2 * 1024 * 1024;
    await inbox.upsert(OWNER, terminalItem("w1:a"));
    await hub.settled(OWNER);
    expect(slow.frames.at(-1)).toMatchObject({ type: "snapshot-required" });
    expect(fast.events()).toHaveLength(1);
  });

  it("evicts only the subscriber whose send fails", async () => {
    const broken = recorder({ failAfter: 1 });
    const healthy = recorder();
    await hub.subscribe(OWNER, null, broken.subscriber);
    await hub.subscribe(OWNER, null, healthy.subscriber);
    await inbox.upsert(OWNER, terminalItem("w1:a"));
    await hub.settled(OWNER);
    expect(broken.closed).toBe(true);
    expect(healthy.closed).toBe(false);
    expect(healthy.events()).toHaveLength(1);
    expect(hub.size(OWNER)).toBe(1);
  });

  it("evicts the stalest subscriber when a 65th arrives", async () => {
    const clients = [];
    for (let i = 0; i < 64; i += 1) {
      clock += 1;
      const client = recorder();
      clients.push(client);
      await hub.subscribe(OWNER, null, client.subscriber);
    }
    clock += 1;
    await hub.subscribe(OWNER, null, recorder().subscriber);
    expect(hub.size(OWNER)).toBe(64);
    expect(clients[0]!.closed).toBe(true);
    expect(clients[1]!.closed).toBe(false);
  });

  it("drains on shutdown: every subscriber gets a shutdown frame and the registry is empty", async () => {
    const client = recorder();
    await hub.subscribe(OWNER, null, client.subscriber);
    hub.shutdown();
    expect(client.frames.at(-1)).toEqual({ type: "shutdown" });
    expect(client.closed).toBe(true);
    expect(hub.size()).toBe(0);
    // Writes after shutdown never reach a closed subscriber.
    await inbox.upsert(OWNER, terminalItem("w1:z"));
    expect(client.events()).toHaveLength(0);
  });

  it("resumes from a cursor sent by the client after a refetch", async () => {
    const client = recorder();
    const handle = await hub.subscribe(OWNER, null, client.subscriber);
    const a = (await inbox.upsert(OWNER, terminalItem("w1:a")))!;
    await inbox.upsert(OWNER, terminalItem("w1:b"));
    await hub.settled(OWNER);
    handle.resume(a.seq);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await hub.settled(OWNER);
    const refs = client.events().map((frame) => (frame.event.payload as { item: { sourceRef: string } }).item.sourceRef);
    expect(refs).toEqual(["w1:a", "w1:b", "w1:b"]);
  });
});
