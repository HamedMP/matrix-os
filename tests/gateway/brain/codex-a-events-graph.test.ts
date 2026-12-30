import { describe, expect, it } from "vitest";
import { BRAIN_GRAPH_MAX_EDGES } from "@matrix-os/contracts/brain";
import { BrainEventBus } from "../../../packages/gateway/src/brain/events.js";
import { BrainGraphService } from "../../../packages/gateway/src/brain/graph-service.js";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

const DAY = 24 * 60 * 60_000;

function sink() {
  const seen = { events: [] as string[], resyncs: 0 };
  return {
    seen,
    sink: {
      event: (event: { seq: string }) => { seen.events.push(event.seq); return true; },
      heartbeat: () => true,
      resyncRequired: () => { seen.resyncs++; },
      shutdown: () => undefined,
    },
  };
}

describe("Codex P2-1: a cursor older than retention always gets resync_required", () => {
  it("asks for a resync after every event of the owner was swept", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      let now = Date.now();
      const bus = new BrainEventBus({ db: store.db, timers: false, now: () => now });
      const first = await bus.append(OWNER, { type: "brain.note.changed", payload: { path: "Inbox/a.md", change: "created", etag: null } });
      const last = await bus.append(OWNER, { type: "brain.note.changed", payload: { path: "Inbox/b.md", change: "created", etag: null } });
      now += 2 * DAY;
      await bus.sweepRetention();
      expect(await store.db.selectFrom("brain_events").select("seq").where("owner_id", "=", OWNER).execute()).toEqual([]);

      const stale = sink();
      await bus.subscribe(OWNER, first.seq, stale.sink);
      expect(stale.seen.resyncs).toBe(1);

      // A client that saw the last swept event missed nothing.
      const current = sink();
      await bus.subscribe(OWNER, last.seq, current.sink);
      expect(current.seen.resyncs).toBe(0);

      // The watermark survives a later sweep that removes nothing.
      await bus.sweepRetention();
      const again = sink();
      await bus.subscribe(OWNER, first.seq, again.sink);
      expect(again.seen.resyncs).toBe(1);
      bus.close();
    } finally {
      await store.destroy();
    }
  });

  it("keeps one owner's watermark apart from another's", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      let now = Date.now();
      const bus = new BrainEventBus({ db: store.db, timers: false, now: () => now });
      const mine = await bus.append(OWNER, { type: "brain.note.changed", payload: { path: "Inbox/a.md", change: "created", etag: null } });
      now += 2 * DAY;
      await bus.sweepRetention();
      const other = sink();
      await bus.subscribe("user_other", mine.seq, other.sink);
      expect(other.seen.resyncs).toBe(0);
      bus.close();
    } finally {
      await store.destroy();
    }
  });
});

describe("Codex P2-2: the graph reports edges hidden by the response cap", () => {
  it("says so when fewer than 2,000 nodes carry more than 8,000 edges", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const index = new VaultIndex(store.db, OWNER);
      const count = 95;
      const links = Array.from({ length: count }, (_, i) => `[[n${i}]]`).join(" ");
      for (let i = 0; i < count; i += 1) await index.upsertNote(`Mesh/n${i}.md`, links, `e${i}`, new Date());
      const graph = await new BrainGraphService(store.db, index).graph({ depth: 2, orphans: true });
      const total = count * (count - 1);
      expect(total).toBeGreaterThan(BRAIN_GRAPH_MAX_EDGES);
      expect(graph.nodes).toHaveLength(count);
      expect(graph.edges).toHaveLength(BRAIN_GRAPH_MAX_EDGES);
      expect(graph.linksTruncated).toBe(true);
      expect(graph.hiddenEdgeCount).toBe(total - BRAIN_GRAPH_MAX_EDGES);
    } finally {
      await store.destroy();
    }
  }, 60_000);

  it("reports nothing hidden for a small graph", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const index = new VaultIndex(store.db, OWNER);
      await index.upsertNote("Inbox/a.md", "[[b]]", "e1", new Date());
      await index.upsertNote("Inbox/b.md", "[[a]]", "e2", new Date());
      const graph = await new BrainGraphService(store.db, index).graph({ depth: 2, orphans: true });
      expect(graph.linksTruncated).toBe(false);
      expect(graph.hiddenEdgeCount).toBe(0);
    } finally {
      await store.destroy();
    }
  });
});
