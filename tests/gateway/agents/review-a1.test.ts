import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsStreamHub } from "../../../packages/gateway/src/agents/stream-hub.js";
import { createTerminalStatusInboxSource } from "../../../packages/gateway/src/agents/sources/terminal-status.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";

/** Review round 1 on #4176 (Greptile + Codex): each test reproduces one finding. */
describe("inbox and stream review fixes (#4176)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    await bootstrapAgentsDatabase(fixture.db);
  });
  afterEach(async () => { await fixture.close(); });

  const events = async (type: string) => (await fixture.db.selectFrom("agent_events").select(["seq", "payload"]).where("type", "=", type).orderBy("seq").execute())
    .map((row) => ({ seq: Number(row.seq), payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as Record<string, unknown> }));

  it("mark all read emits events covering every changed item, not the first 200", async () => {
    const inbox = createInboxService({ db: fixture.db, softCap: 500, hardCap: 500 });
    for (let i = 0; i < 250; i += 1) await inbox.upsert(OWNER, terminalItem(`w1:t${i}`));
    const { itemIds } = await inbox.markRead(OWNER, { upToSeq: 1_000_000, device: "mac" });
    expect(itemIds).toHaveLength(250);
    const covered = new Set((await events("inbox.read")).flatMap((event) => event.payload.itemIds as string[]));
    expect(covered.size).toBe(250);
  });

  it("a published item carries its own stream position", async () => {
    const inbox = createInboxService({ db: fixture.db });
    await inbox.upsert(OWNER, terminalItem("w1:t1"));
    const [event] = await events("inbox.item.upserted");
    expect((event!.payload.item as { seq: number }).seq).toBe(event!.seq);
  });

  it("an item resolved by the soft cap is returned and last published as resolved", async () => {
    const inbox = createInboxService({ db: fixture.db, softCap: 2, hardCap: 10 });
    await inbox.upsert(OWNER, terminalItem("w1:q1"));
    await inbox.upsert(OWNER, terminalItem("w1:q2"));
    const done = await inbox.upsert(OWNER, terminalItem("w1:d1", { kind: "done" }));
    expect(done?.state).toBe("resolved");
    const all = [...await events("inbox.item.upserted"), ...await events("inbox.item.resolved")].sort((a, b) => a.seq - b.seq);
    const last = all.filter((event) => (event.payload.item as { sourceRef: string }).sourceRef === "w1:d1").at(-1)!;
    expect((last.payload.item as { state: string }).state).toBe("resolved");
  });

  it("counts read the head before the counts, so a resumed client never misses a write", async () => {
    const inbox = createInboxService({ db: fixture.db });
    let queries: string[] = [];
    const spy = new Proxy(fixture.db, {
      get(target, prop, receiver) {
        if (prop === "selectFrom") return (table: string) => { queries.push(table); return target.selectFrom(table as never); };
        return Reflect.get(target, prop, receiver);
      },
    });
    queries = [];
    await createInboxService({ db: spy as never }).counts(OWNER);
    expect(queries[0]).toBe("agent_events");
    expect(inbox).toBeDefined();
  });

  it("two quick resumes never replay an older range after a newer one", async () => {
    const inbox = createInboxService({ db: fixture.db });
    for (let i = 0; i < 5; i += 1) await inbox.upsert(OWNER, terminalItem(`w1:r${i}`));
    const hub = createAgentsStreamHub({ db: fixture.db, heartbeatMs: 60_000 });
    const frames: Array<{ type: string; seq: number }> = [];
    const sub = await hub.subscribe(OWNER, null, { send: (frame) => frames.push(frame as never), close: () => undefined });
    frames.length = 0;
    sub.resume(3);
    sub.resume(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await hub.settled(OWNER);
    const seqs = frames.filter((frame) => frame.type === "event").map((frame) => frame.seq);
    expect(seqs).toEqual([2, 3, 4, 5]);
    sub.close();
    hub.shutdown();
  });

  it("a heartbeat to a dead socket evicts it", async () => {
    const hub = createAgentsStreamHub({ db: fixture.db, heartbeatMs: 10 });
    let closed = false;
    let failing = false;
    await hub.subscribe(OWNER, null, { send: () => { if (failing) throw new Error("dead"); }, close: () => { closed = true; } });
    failing = true;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(closed).toBe(true);
    expect(hub.size(OWNER)).toBe(0);
    hub.shutdown();
  });

  it("after a restart, finished tabs keep their unreviewed results and gone tabs are cleared", async () => {
    const inbox = createInboxService({ db: fixture.db });
    await inbox.upsert(OWNER, { ...terminalItem("w1:a"), kind: "done" });
    await inbox.upsert(OWNER, terminalItem("w1:gone"));
    let send!: (frame: unknown) => void;
    const hub = { subscribe: (subscriber: { send(frame: unknown): void }) => { send = subscriber.send; return { close() {}, touch() {} }; } };
    const source = createTerminalStatusInboxSource({ hub: hub as never, inbox, ownerId: OWNER, computerId: "main" });
    source.start();
    send({ type: "snapshot", tabs: [{ ref: { workspaceId: "w1", tabId: "a" }, name: "api", cwd: "", state: "finished", exitCode: 0 }] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const refs = (await inbox.list(OWNER, { filter: "all", limit: 50 })).items.map((item) => item.sourceRef);
    expect(refs).toEqual(["w1:a"]);
    await source.close();
  });
});
