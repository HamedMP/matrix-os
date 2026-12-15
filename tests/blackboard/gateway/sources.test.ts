// Spec 2797 → Data layer → Source rules (slice). Faults caught: a source that
// reaches a route it was not registered for, raw route responses leaking whole
// objects or secrets into a view, an unbounded result, one failing source
// breaking the others, and derived sources computed wrong.
import { describe, expect, it, vi } from "vitest";
import { applyTransforms, BLACKBOARD_SOURCE_OPS, resolveViewSources } from "../../../packages/gateway/src/blackboard/sources.js";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";

function view(sources: BlackboardView["sources"]): BlackboardView {
  return { id: "view_01JF9M4TAAAAAAAAAAAAAAAAAA", kind: "app", name: "Test", sources, root: { id: "n_root", type: "text" } };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("blackboard sources", () => {
  it("registers only read operations, each on a fixed gateway path", () => {
    expect(Object.keys(BLACKBOARD_SOURCE_OPS).sort()).toEqual(["agents.list", "apps.list", "chats.list", "usage.summary"]);
    for (const op of Object.values(BLACKBOARD_SOURCE_OPS)) expect(op.path).toMatch(/^\/api\//);
  });

  it("resolves operation sources through the gateway and keeps only flat fields", async () => {
    const fetchInternal = vi.fn(async (path: string) => {
      if (path.startsWith("/api/apps")) return json([{ slug: "notes", name: "Notes", nested: { secret: "x" }, tags: ["a"] }]);
      return json({ chats: [] });
    });
    const result = await resolveViewSources(view({ apps: { op: "apps.list" } }), fetchInternal);
    expect(fetchInternal).toHaveBeenCalledWith("/api/apps");
    expect(result.apps).toEqual({ rows: [{ slug: "notes", name: "Notes" }] });
  });

  it("refuses an operation that is not registered, without calling anything", async () => {
    const fetchInternal = vi.fn();
    const result = await resolveViewSources(view({ x: { op: "terminal.tab.attach" } }), fetchInternal);
    expect(result.x).toEqual({ error: "unavailable" });
    expect(fetchInternal).not.toHaveBeenCalled();
  });

  it("isolates a failing source and answers it generically", async () => {
    const errors = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchInternal = vi.fn(async (path: string) => (path.startsWith("/api/apps") ? json({ error: "db at 10.0.0.5 down" }, 500) : json({ agents: [{ id: "a", name: "Claude", installed: true }] })));
    const result = await resolveViewSources(view({ apps: { op: "apps.list" }, agents: { op: "agents.list" } }), fetchInternal);
    expect(result.apps).toEqual({ error: "unavailable" });
    expect(result.agents).toEqual({ rows: [{ id: "a", name: "Claude", installed: true }] });
    errors.mockRestore();
  });

  it("computes derived sources with transforms", async () => {
    const fetchInternal = vi.fn(async () => json({ chats: [{ id: "1", status: "working" }, { id: "2", status: "idle" }, { id: "3", status: "working" }] }));
    const result = await resolveViewSources(view({
      chats: { op: "chats.list" },
      byStatus: { from: "chats", transform: [{ groupBy: "status", count: true }, { sort: "-count" }] },
    }), fetchInternal);
    expect(result.byStatus).toEqual({ rows: [{ status: "working", count: 2 }, { status: "idle", count: 1 }] });
    expect(fetchInternal).toHaveBeenCalledTimes(1);
  });

  it("caps rows", async () => {
    const fetchInternal = vi.fn(async () => json(Array.from({ length: 2_000 }, (_, index) => ({ slug: `a${index}` }))));
    const result = await resolveViewSources(view({ apps: { op: "apps.list" } }), fetchInternal);
    expect((result.apps as { rows: unknown[] }).rows.length).toBe(500);
  });
});

describe("transforms", () => {
  const rows = [
    { category: "Food", amount: 4, date: "2026-12-01" },
    { category: "Home", amount: 20, date: "2026-12-01" },
    { category: "Food", amount: 6, date: "2026-12-03" },
  ];

  it("groups, sums, sorts and limits", () => {
    expect(applyTransforms(rows, [{ groupBy: "category", sum: "amount" }, { sort: "-amount" }, { limit: 1 }])).toEqual([{ category: "Home", amount: 20 }]);
  });

  it("filters, picks and buckets by day", () => {
    expect(applyTransforms(rows, [{ filter: { field: "category", eq: "Food" } }, { pick: ["amount"] }])).toEqual([{ amount: 4 }, { amount: 6 }]);
    expect(applyTransforms(rows, [{ bucket: { unit: "day", field: "date" } }])).toEqual([
      { date: "2026-12-01", count: 2 },
      { date: "2026-12-03", count: 1 },
    ]);
  });
});
