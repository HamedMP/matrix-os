import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { AgentsError } from "../../../packages/gateway/src/agents/errors.js";
import { createInboxService, type InboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";

describe("agents inbox service", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let inbox: InboxService;
  let clock: number;
  let changes: number[];

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    await bootstrapAgentsDatabase(fixture.db);
    clock = Date.parse("2026-12-08T01:00:00Z");
    changes = [];
    inbox = createInboxService({ db: fixture.db, now: () => new Date(clock), onChange: (change) => changes.push(change.seq) });
  });
  afterEach(async () => { await fixture.close(); });

  const tick = () => { clock += 1_000; };

  it("upserts by (source, sourceRef) without duplicating, and a repeat writes nothing", async () => {
    const first = await inbox.upsert(OWNER, terminalItem("w1:t1"));
    tick();
    const repeat = await inbox.upsert(OWNER, terminalItem("w1:t1"));
    tick();
    const changed = await inbox.upsert(OWNER, terminalItem("w1:t1", { preview: "wants to run tests" }));
    expect(first?.revision).toBe(1);
    expect(repeat).toBeNull();
    expect(changed?.id).toBe(first?.id);
    expect(changed?.revision).toBe(2);
    const { items, counts } = await inbox.list(OWNER, { filter: "all", limit: 50 });
    expect(items).toHaveLength(1);
    expect(counts.needsYou).toBe(1);
    expect(changes).toHaveLength(2);
  });

  it("rejects an action on a stale revision with stale_revision, and an unknown item with not_found", async () => {
    const item = (await inbox.upsert(OWNER, terminalItem("w1:t1")))!;
    tick();
    await inbox.upsert(OWNER, terminalItem("w1:t1", { preview: "newer prompt" }));
    await expect(inbox.act(OWNER, item.id, { type: "dismiss", baseRevision: item.revision }))
      .rejects.toMatchObject(new AgentsError("stale_revision"));
    await expect(inbox.act(OWNER, "00000000-0000-4000-8000-000000000000", { type: "dismiss", baseRevision: 1 }))
      .rejects.toMatchObject(new AgentsError("not_found"));
    // Another owner's item is not found, never stale.
    await expect(inbox.act("someone_else", item.id, { type: "dismiss", baseRevision: 2 }))
      .rejects.toMatchObject(new AgentsError("not_found"));
  });

  it("keeps a dismissed item dismissed while the source repeats it, reopens on a new condition, and undo reopens", async () => {
    const item = (await inbox.upsert(OWNER, terminalItem("w1:t1")))!;
    const dismissed = await inbox.act(OWNER, item.id, { type: "dismiss", baseRevision: item.revision });
    expect(dismissed.state).toBe("dismissed");
    expect(await inbox.upsert(OWNER, terminalItem("w1:t1"))).toBeNull();
    const undone = await inbox.act(OWNER, item.id, { type: "reopen", baseRevision: dismissed.revision });
    expect(undone.state).toBe("open");
    const again = await inbox.act(OWNER, item.id, { type: "dismiss", baseRevision: undone.revision });
    const reopened = await inbox.upsert(OWNER, terminalItem("w1:t1", { kind: "failed", preview: "exited 1" }));
    expect(reopened?.state).toBe("open");
    expect(reopened?.revision).toBe(again.revision + 1);
  });

  it("resolves by source and reopens when the condition returns", async () => {
    await inbox.upsert(OWNER, terminalItem("w1:t1"));
    const resolved = await inbox.resolveBySource(OWNER, "terminal", "w1:t1");
    expect(resolved?.state).toBe("resolved");
    expect(await inbox.resolveBySource(OWNER, "terminal", "w1:t1")).toBeNull();
    expect((await inbox.list(OWNER, { filter: "all", limit: 50 })).items).toHaveLength(0);
    const back = await inbox.upsert(OWNER, terminalItem("w1:t1"));
    expect(back?.state).toBe("open");
  });

  it("hides a snoozed item until its snooze ends", async () => {
    const item = (await inbox.upsert(OWNER, terminalItem("w1:t1")))!;
    await inbox.act(OWNER, item.id, { type: "snooze", baseRevision: 1, hours: 24 });
    expect((await inbox.list(OWNER, { filter: "all", limit: 50 })).items).toHaveLength(0);
    clock += 25 * 3_600_000;
    expect((await inbox.list(OWNER, { filter: "all", limit: 50 })).items).toHaveLength(1);
  });

  it("auto-resolves the oldest done items past the soft cap and never a needs-you item", async () => {
    const capped = createInboxService({ db: fixture.db, now: () => new Date(clock), softCap: 3, hardCap: 10 });
    await capped.upsert(OWNER, terminalItem("w1:q1"));
    tick();
    await capped.upsert(OWNER, terminalItem("w1:d1", { kind: "done" }));
    tick();
    await capped.upsert(OWNER, terminalItem("w1:d2", { kind: "done" }));
    tick();
    await capped.upsert(OWNER, terminalItem("w1:q2"));
    const refs = (await capped.list(OWNER, { filter: "all", limit: 50 })).items.map((item) => item.sourceRef).sort();
    expect(refs).toEqual(["w1:d2", "w1:q1", "w1:q2"]);
  });

  it("rejects new items at the hard cap with rate_limited", async () => {
    const capped = createInboxService({ db: fixture.db, now: () => new Date(clock), softCap: 2, hardCap: 2 });
    await capped.upsert(OWNER, terminalItem("w1:q1"));
    await capped.upsert(OWNER, terminalItem("w1:q2"));
    await expect(capped.upsert(OWNER, terminalItem("w1:q3"))).rejects.toMatchObject(new AgentsError("rate_limited"));
    // An update to an existing open item still goes through.
    expect(await capped.upsert(OWNER, terminalItem("w1:q1", { preview: "changed" }))).not.toBeNull();
  });

  it("pages newest first with an opaque cursor and filters by tab", async () => {
    for (let i = 0; i < 5; i += 1) {
      await inbox.upsert(OWNER, terminalItem(`w1:t${i}`));
      tick();
    }
    await inbox.upsert(OWNER, { ...terminalItem("r1:x"), source: "rabbit", target: { kind: "rabbit", rabbitId: "r1" } });
    const page1 = await inbox.list(OWNER, { filter: "agents", limit: 2 });
    expect(page1.items.map((item) => item.sourceRef)).toEqual(["w1:t4", "w1:t3"]);
    const page2 = await inbox.list(OWNER, { filter: "agents", limit: 2, cursor: page1.nextCursor! });
    expect(page2.items.map((item) => item.sourceRef)).toEqual(["w1:t2", "w1:t1"]);
    const page3 = await inbox.list(OWNER, { filter: "agents", limit: 2, cursor: page2.nextCursor! });
    expect(page3.items.map((item) => item.sourceRef)).toEqual(["w1:t0"]);
    expect(page3.nextCursor).toBeNull();
    expect(page1.counts.byFilter).toEqual({ all: 6, agents: 5, rabbits: 1, computers: 0 });
    await expect(inbox.list(OWNER, { filter: "all", limit: 2, cursor: "bm90LWEtY3Vyc29y" })).rejects.toMatchObject(new AgentsError("invalid_request"));
  });

  it("marks read per item and up to a seq, recording the device", async () => {
    const a = (await inbox.upsert(OWNER, terminalItem("w1:a")))!;
    const b = (await inbox.upsert(OWNER, terminalItem("w1:b")))!;
    await inbox.upsert(OWNER, terminalItem("w1:c"));
    expect((await inbox.markRead(OWNER, { upToSeq: b.seq, device: "iPhone" })).itemIds.sort()).toEqual([a.id, b.id].sort());
    const items = (await inbox.list(OWNER, { filter: "all", limit: 50 })).items;
    expect(items.find((item) => item.id === a.id)?.readDevice).toBe("iPhone");
    expect(items.find((item) => item.sourceRef === "w1:c")?.readAt).toBeNull();
    expect((await inbox.markRead(OWNER, { upToSeq: b.seq, device: "iPhone" })).itemIds).toEqual([]);
  });

  it("sweeps resolved rows after 30 days only", async () => {
    await inbox.upsert(OWNER, terminalItem("w1:a"));
    await inbox.resolveBySource(OWNER, "terminal", "w1:a");
    expect(await inbox.sweep()).toBe(0);
    clock += 31 * 86_400_000;
    expect(await inbox.sweep()).toBe(1);
  });
});
