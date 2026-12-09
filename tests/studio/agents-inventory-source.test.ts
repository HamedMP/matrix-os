// D63 (requests/ws4-to-ws3-agents-computer-scope.md): the Agents inbox reads every authorized inventory row,
// each through its own slot-bound client and socket, instead of one current-computer source. Owner change
// aborts the previous rows' lifetime. A failed inventory keeps today's current-computer source.
import { describe, expect, it, vi } from "vitest";
import type { AgentsInboxComputer, SharedAgentsInbox } from "@matrix-os/ui/agents";
import { createInventoryAgentsSource, listInventory } from "@matrix-os/ui/studio";

const row = (runtimeSlot: string) => ({ runtimeSlot, label: runtimeSlot === "primary" ? "Main computer" : "Preview computer" });

function fakeInbox() {
  const factories: Array<() => readonly AgentsInboxComputer[]> = [];
  const inbox: SharedAgentsInbox = { store: vi.fn() as never, reset: (next) => { factories.push(next); } };
  return { inbox, latest: () => factories.at(-1)!(), resets: () => factories.length };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("listInventory", () => {
  it("pages with nextCursor, de-duplicates slots and stops at the cap", async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ items: [row("primary"), row("preview-1")], nextCursor: "c1" })
      .mockResolvedValueOnce({ items: [row("preview-1"), row("preview-2")], nextCursor: null });
    const rows = await listInventory(list, new AbortController().signal);
    expect(rows.map((r) => r.runtimeSlot)).toEqual(["primary", "preview-1", "preview-2"]);
    expect(list).toHaveBeenNthCalledWith(2, { after: "c1", limit: 50 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const endless = vi.fn(async () => ({ items: [], nextCursor: "again" }));
    await listInventory(endless, new AbortController().signal);
    expect(endless).toHaveBeenCalledTimes(4);
  });
});

describe("createInventoryAgentsSource", () => {
  it("serves the fallback at once, then one bound computer per inventory slot", async () => {
    const { inbox, latest } = fakeInbox();
    const bind = vi.fn((r: { runtimeSlot: string; label: string }) => ({ computerId: r.runtimeSlot, name: r.label, client: {} as never }));
    const source = createInventoryAgentsSource(inbox, {
      fallback: () => [{ computerId: "this", name: "This computer", client: {} as never }],
      list: async () => [row("primary"), row("preview-1")],
      bind,
    });
    const generation = source.getGeneration();
    source.refresh();
    expect(latest().map((c) => c.computerId)).toEqual(["this"]);
    await flush();
    expect(latest().map((c) => c.computerId)).toEqual(["primary", "preview-1"]);
    expect(source.getGeneration()).toBeGreaterThan(generation);
    expect(bind.mock.calls[1]![1]).toBeInstanceOf(AbortSignal);
  });

  it("aborts the previous rows' lifetime on refresh and ignores a superseded list", async () => {
    const { inbox, latest } = fakeInbox();
    const signals: AbortSignal[] = [];
    let resolveFirst!: (rows: ReturnType<typeof row>[]) => void;
    const list = vi.fn()
      .mockImplementationOnce((signal: AbortSignal) => { signals.push(signal); return new Promise((resolve) => { resolveFirst = resolve; }); })
      .mockImplementationOnce(async (signal: AbortSignal) => { signals.push(signal); return [row("preview-9")]; });
    const source = createInventoryAgentsSource(inbox, {
      fallback: () => [], list,
      bind: (r) => ({ computerId: r.runtimeSlot, name: r.label, client: {} as never }),
    });
    source.refresh();
    source.refresh();
    expect(signals[0]!.aborted).toBe(true);
    await flush();
    resolveFirst([row("primary")]);
    await flush();
    expect(source.rowFor("primary")).toBeNull();
    expect(source.rowFor("preview-9")).toEqual(row("preview-9"));
    expect(latest().map((c) => c.computerId)).toEqual(["preview-9"]);
    source.stop();
    expect(source.rowFor("preview-9")).toBeNull();
    expect(signals[1]!.aborted).toBe(true);
    expect(latest()).toEqual([]);
  });

  it("keeps the fallback when the inventory fails or is empty", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const list of [async () => { throw new Error("401 secret"); }, async () => []]) {
      const { inbox, latest, resets } = fakeInbox();
      const source = createInventoryAgentsSource(inbox, {
        fallback: () => [{ computerId: "this", name: "This computer", client: {} as never }], list,
        bind: (r: { runtimeSlot: string; label: string }) => ({ computerId: r.runtimeSlot, name: r.label, client: {} as never }),
      });
      source.refresh();
      await flush();
      expect(resets()).toBe(1);
      expect(latest().map((c) => c.computerId)).toEqual(["this"]);
    }
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    warn.mockRestore();
  });
});
