// Outcome: every computer row paints independently and honestly. Faults detected: one stalled computer
// delaying the others; a late response from before sign-out (or from an older load) landing; an older
// revision overwriting a newer one; more than 6 summaries in flight; per-computer Maps outliving their
// computer; the 86th computer accepted; invalid inventory entries blanking the whole list.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { STUDIO_MAX_COMPUTERS, type StudioComputerSummary } from "@matrix-os/contracts/studio";
import { computersToTree, createStudioComputersStore, type StudioComputersSource } from "@matrix-os/ui/studio";

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const summary = (revision: number, working = 0): StudioComputerSummary => ({
  revision, generatedAt: "2026-12-08T02:00:00.000Z", terminals: { total: working, working, needsYou: 0, failed: 0 }, chats: { working: 0, needsYou: 0 }, ports: 0, version: "0.1.33",
});
const inventory = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => ({ runtimeSlot: `c${i + offset}`, label: `Computer ${i + offset}`, kind: "customer" }));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function source(list: unknown, summaries: Map<string, Deferred<unknown>> | ((slot: string) => Promise<unknown>), calls: string[] = []): StudioComputersSource {
  return {
    list: async () => list,
    clientFor: (slot) => ({
      summary: () => {
        calls.push(slot);
        if (typeof summaries === "function") return summaries(slot);
        const d = summaries.get(slot) ?? deferred<unknown>();
        summaries.set(slot, d);
        return d.promise;
      },
    }),
  };
}

describe("computers store", () => {
  it("a computer whose summary never resolves does not delay the others", async () => {
    const pending = new Map<string, Deferred<unknown>>();
    const store = createStudioComputersStore({ source: source(inventory(3), pending), summaryTimeoutMs: 60_000 });
    await store.refresh();
    await flush();
    pending.get("c0")!.resolve(summary(1, 2));
    pending.get("c2")!.resolve(summary(1));
    await flush();
    const s = store.getState();
    expect(s.computers["computer:c0"]!.summaryState).toBe("ready");
    expect(s.computers["computer:c2"]!.summaryState).toBe("ready");
    expect(s.computers["computer:c1"]!.summaryState).toBe("loading");
    expect(computersToTree(s, Date.now()).map((c) => c.meta)).toEqual(["2 running", "…", "idle"]);
    store.dispose();
  });

  it("keeps at most 6 summaries in flight", async () => {
    const pending = new Map<string, Deferred<unknown>>();
    const calls: string[] = [];
    const store = createStudioComputersStore({ source: source(inventory(10), pending, calls), summaryTimeoutMs: 60_000 });
    await store.refresh();
    await flush();
    expect(calls).toHaveLength(6);
    pending.get("c0")!.resolve(summary(1));
    await flush();
    expect(calls).toHaveLength(7);
    store.dispose();
  });

  it("drops a response that arrives after sign-out", async () => {
    const pending = new Map<string, Deferred<unknown>>();
    const store = createStudioComputersStore({ source: source(inventory(1), pending), summaryTimeoutMs: 60_000 });
    await store.refresh();
    await flush();
    store.signOut();
    pending.get("c0")!.resolve(summary(5, 3));
    await flush();
    expect(store.getState().order).toEqual([]);
    expect(store.debugSizes()).toEqual({ entries: 0, generations: 0, controllers: 0, queued: 0, machines: 0, timers: 0 });
  });

  it("an older revision never overwrites a newer one", async () => {
    let next: StudioComputerSummary = summary(7, 4);
    const store = createStudioComputersStore({ source: source(inventory(1), async () => next) });
    await store.refresh();
    await flush();
    next = summary(3, 0);
    await store.refreshComputer("computer:c0");
    await flush();
    expect(store.getState().computers["computer:c0"]!.summary!.revision).toBe(7);
    store.dispose();
  });

  it("rejects the 86th computer and invalid entries without blanking the list", async () => {
    const list = [...inventory(STUDIO_MAX_COMPUTERS + 1), { runtimeSlot: "../x", label: "bad", kind: "customer" }];
    const store = createStudioComputersStore({ source: source(list, async () => summary(1)) });
    await store.refresh();
    expect(store.getState().order).toHaveLength(STUDIO_MAX_COMPUTERS);
    expect(store.getState().dropped).toBe(2);
    store.dispose();
  });

  it("removing a computer from the inventory clears every per-computer Map", async () => {
    let list = inventory(3);
    const pending = new Map<string, Deferred<unknown>>();
    const store = createStudioComputersStore({ source: { ...source([], pending), list: async () => list }, summaryTimeoutMs: 60_000 });
    await store.refresh();
    await flush();
    list = inventory(1);
    await store.refresh();
    await flush();
    const sizes = store.debugSizes();
    expect(sizes.entries).toBe(1);
    expect(sizes.generations).toBeLessThanOrEqual(1);
    expect(sizes.controllers).toBeLessThanOrEqual(1);
    store.dispose();
  });

  it("a failed summary keeps the last good one and says so", async () => {
    let fail = false;
    const store = createStudioComputersStore({ source: source(inventory(1), async () => { if (fail) throw new Error("boom"); return summary(1, 1); }), now: () => Date.parse("2026-12-08T14:02:00") });
    await store.refresh();
    await flush();
    fail = true;
    await store.refreshComputer("computer:c0");
    await flush();
    const entry = store.getState().computers["computer:c0"]!;
    expect(entry.summary!.terminals.working).toBe(1);
    expect(computersToTree(store.getState(), Date.parse("2026-12-08T14:02:10"))[0]!.meta).toBe("couldn't refresh · 14:02");
    store.dispose();
  });

  it("property: responses in any order never land on another computer and revisions only grow", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.record({ slot: fc.integer({ min: 0, max: 3 }), revision: fc.integer({ min: 0, max: 20 }), working: fc.integer({ min: 0, max: 9 }) }), { minLength: 1, maxLength: 30 }),
      async (responses) => {
        const queues = new Map<string, StudioComputerSummary[]>();
        for (const r of responses) queues.set(`c${r.slot}`, [...(queues.get(`c${r.slot}`) ?? []), summary(r.revision, r.working)]);
        const store = createStudioComputersStore({ source: source(inventory(4), async (slot) => queues.get(slot)?.shift() ?? summary(0)) });
        await store.refresh();
        await flush();
        const maxSeen = new Map<string, number>();
        for (let round = 0; round < 8; round += 1) {
          for (const id of store.getState().order) {
            await store.refreshComputer(id);
          }
          await flush();
          for (const id of store.getState().order) {
            const rev = store.getState().computers[id]!.summary?.revision ?? -1;
            expect(rev).toBeGreaterThanOrEqual(maxSeen.get(id) ?? -1);
            maxSeen.set(id, rev);
          }
        }
        for (const [slot, list] of queues) expect(list.length === 0 || store.getState().computers[`computer:${slot}`] !== undefined).toBe(true);
        store.dispose();
      },
    ), { numRuns: 60 });
  });
});

describe("computers store connection", () => {
  it("a failing computer goes reconnecting, then offline with retries, and recovers on success", async () => {
    let t = 0;
    let fail = false;
    const timers: Array<{ at: number; fn: () => void; id: number }> = [];
    let nextId = 0;
    const store = createStudioComputersStore({
      source: source(inventory(1), async () => { if (fail) throw new Error("down"); return summary(t + 1); }),
      now: () => t,
      setTimer: (fn, ms) => { const id = nextId++; timers.push({ at: t + ms, fn, id }); return id; },
      clearTimer: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    });
    const advance = async (to: number) => {
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > to) break;
        timers.shift();
        t = due.at;
        due.fn();
        await flush();
      }
      t = to;
    };
    await store.refresh();
    await flush();
    expect(store.getState().computers["computer:c0"]!.connection).toBe("connected");
    fail = true;
    await store.refreshComputer("computer:c0");
    await flush();
    await advance(799);
    expect(store.getState().computers["computer:c0"]!.connection).toBe("connected");
    await advance(800);
    expect(store.getState().computers["computer:c0"]!.connection).toBe("reconnecting");
    await advance(5_000);
    expect(store.getState().computers["computer:c0"]!.connection).toBe("offline");
    await advance(6_100);
    expect(computersToTree(store.getState(), t)[0]!.meta).toBe("retry 1");
    await advance(200_000);
    expect(store.getState().computers["computer:c0"]).toMatchObject({ connection: "offline", retryStopped: true });
    fail = false;
    store.reconnect("computer:c0");
    await flush();
    expect(store.getState().computers["computer:c0"]!.connection).toBe("connected");
    store.evict("computer:c0");
    expect(store.debugSizes()).toMatchObject({ machines: 0, timers: 0 });
    store.dispose();
  });
});
