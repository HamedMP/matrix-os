// Spec 2797 → Data layer → Source rules; Gateway API → POST /views/:id/data;
// Failure modes; Resource limits. Faults caught: a browser receiving every
// row and field of a source when the view binds a few, a transform reading
// past the 10,000-row cap, one slow source failing the whole view, a source
// re-read on every request despite the 30 s cache, a view holding more than
// 12 live sources, a write operation run as a source, and the data route
// answering without an owner, past its body limit or for another owner.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlackboardRoutes } from "../../../packages/gateway/src/blackboard/routes.js";
import { createBlockCatalog } from "../../../packages/gateway/src/blackboard/validate.js";
import { createBlackboardOps } from "../../../packages/gateway/src/blackboard/ops/index.js";
import { createSourceResolver, SourceCache } from "../../../packages/gateway/src/blackboard/sources.js";
import { LiveSources } from "../../../packages/gateway/src/blackboard/live.js";
import { applyTransforms, boundFields } from "../../../packages/gateway/src/blackboard/transforms.js";
import { moneyView } from "../fixtures/money-view.js";
import { ctx, harness, OTHER, OWNER, type Harness } from "../app-os/setup.js";

const PRINCIPAL = ctx("view_x").principal;

function expenses(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `e${index}`, date: `2026-12-${String((index % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
    merchant: `Shop ${index % 5}`, amount: (index % 7) + 1, category: `cat${index % 9}`, secretNote: "card ends 4242",
  }));
}

function specOf(view: BlackboardView) {
  const { id: _id, ...rest } = view;
  return rest as Record<string, unknown>;
}

describe("transforms", () => {
  const rows = [
    { category: "food", amount: 10, date: "2026-12-01T09:00:00Z", user: "a" },
    { category: "food", amount: 5, date: "2026-12-01T18:00:00Z", user: "b" },
    { category: "rent", amount: 900, date: "2026-12-03T09:00:00Z", user: "a" },
  ];

  it("groups, aggregates, sorts, filters, picks, buckets and joins", () => {
    expect(applyTransforms(rows, [{ groupBy: "category", sum: "amount", count: true }, { sort: "-amount" }])).toEqual([
      { category: "rent", amount: 900, count: 1 }, { category: "food", amount: 15, count: 2 },
    ]);
    expect(applyTransforms(rows, [{ filter: { field: "category", eq: "food" } }, { pick: ["amount"] }, { limit: 1 }])).toEqual([{ amount: 10 }]);
    expect(applyTransforms(rows, [{ bucket: { unit: "day", field: "date" } }])).toEqual([{ date: "2026-12-01", count: 2 }, { date: "2026-12-03", count: 1 }]);
    const people = [{ user: "a", name: "Ada" }, { user: "b", name: "Bo" }];
    expect(applyTransforms(rows, [{ join: { source: "people", on: "user" } }, { pick: ["amount", "name"] }], (name) => (name === "people" ? people : null)))
      .toEqual([{ amount: 10, name: "Ada" }, { amount: 5, name: "Bo" }, { amount: 900, name: "Ada" }]);
  });

  it("never reads more than 10,000 rows", () => {
    const grouped = applyTransforms(expenses(12_000), [{ groupBy: "merchant", count: true }]);
    expect(grouped.reduce((total, row) => total + (row.count as number), 0)).toBe(10_000);
  });

  it("finds the fields each source's bindings and their blocks need", () => {
    const fields = boundFields(moneyView());
    expect([...fields.get("spend") as Set<string>].sort()).toEqual(["amount", "date", "id", "merchant"]);
    expect([...fields.get("byCategory") as Set<string>].sort()).toEqual(expect.arrayContaining(["amount", "category"]));
  });
});

describe("POST /views/:id/data", () => {
  let h: Harness;
  let enabled: boolean;
  let user: string;
  let find: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createBlackboardRoutes>;

  beforeEach(async () => {
    h = await harness();
    enabled = true;
    user = OWNER;
    find = vi.fn(async () => expenses(40));
    const service = new BlackboardService({ repository: h.repository, catalog: createBlockCatalog(), hub: new BlackboardSubscriptionHub(), log: { warn: vi.fn() } });
    const ops = createBlackboardOps({
      permissions: h.permissions, views: service, log: { warn: vi.fn() },
      db: { find, count: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn() } as never,
      apps: { list: async () => [{ slug: "notes", name: "Notes" }] },
    });
    app = createBlackboardRoutes({
      service, gate: { isEnabled: async () => enabled },
      getUserId: () => user,
      getPrincipal: () => ({ userId: user, source: "jwt" }),
      data: createSourceResolver({ ops, cache: new SourceCache() }),
    });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await h.destroy();
  });

  const post = (id: string, body: unknown) => app.request(`/views/${id}/data`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const createView = async (view: BlackboardView, owner = OWNER) =>
    (await h.repository.createView(owner, { kind: view.kind, name: view.name, createdBy: "owner", spec: specOf(view) })).id;

  it("runs transforms in the gateway and returns only the bound fields", async () => {
    const id = await createView(moneyView());
    const response = await post(id, { sources: ["spend", "byCategory"], state: { month: "2026-12" } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, { ok: boolean; data: Array<Record<string, unknown>> }>;
    expect(body.spend!.ok).toBe(true);
    expect(body.spend!.data).toHaveLength(40);
    expect(Object.keys(body.spend!.data[0]!).sort()).toEqual(["amount", "date", "id", "merchant"]);
    expect(JSON.stringify(body)).not.toContain("4242");
    expect(body.byCategory!.data).toHaveLength(6);
    expect(body.byCategory!.data[0]).toEqual({ category: expect.any(String), amount: expect.any(Number) });
    const amounts = body.byCategory!.data.map((row) => row.amount as number);
    expect([...amounts].sort((a, b) => b - a)).toEqual(amounts);
    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith("money", "expenses", expect.objectContaining({ filter: { month: "2026-12" } }));
  });

  it("caps a source at 10,000 rows and says it was cut", async () => {
    find.mockImplementation(async () => expenses(12_000));
    const view = moneyView();
    view.sources.spend = { op: "db.find", input: { app: "money", table: "expenses", limit: 10_000 } };
    const id = await createView(view);
    const body = (await (await post(id, { sources: ["spend"] })).json()) as Record<string, { data: unknown[]; truncated?: boolean }>;
    expect(body.spend!.data).toHaveLength(10_000);
    expect(body.spend!.truncated).toBe(true);
  });

  it("fails only the source that passes 10 s, and caches the others for 30 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const view = moneyView();
    view.sources.apps = { op: "apps.list" };
    const id = await createView(view);
    find.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = post(id, { sources: ["spend", "apps"] });
    await vi.advanceTimersByTimeAsync(10_001);
    const body = (await (await pending).json()) as Record<string, { ok: boolean; error?: { code: string } }>;
    expect(body.spend).toEqual({ ok: false, error: { code: "unavailable", message: expect.any(String) } });
    expect(body.apps!.ok).toBe(true);

    await post(id, { sources: ["spend"] });
    await post(id, { sources: ["spend"] });
    expect(find).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_001);
    await post(id, { sources: ["spend"] });
    expect(find).toHaveBeenCalledTimes(3);
    await post(id, { sources: ["spend"], state: { month: "2026-11" } });
    expect(find).toHaveBeenCalledTimes(4);
  });

  it("never runs a write operation as a source", async () => {
    const view = moneyView();
    view.sources.sneaky = { op: "db.delete", input: { app: "money", table: "expenses", id: "e1" } };
    const id = await createView(view);
    const body = (await (await post(id, { sources: ["sneaky"] })).json()) as Record<string, { ok: boolean; error?: { code: string } }>;
    expect(body.sneaky).toEqual({ ok: false, error: { code: "invalid_request", message: expect.any(String) } });
  });

  it("guards the route: owner, gate, body limit, known sources only", async () => {
    const id = await createView(moneyView());
    expect((await post(id, { sources: ["nope"] })).status).toBe(400);
    expect((await post(id, { sources: [] })).status).toBe(400);
    expect((await post("not-a-view", { sources: ["spend"] })).status).toBe(400);
    expect((await post(id, { sources: ["spend"], params: { pad: "x".repeat(9 * 1024) } })).status).toBe(413);
    user = OTHER;
    expect((await post(id, { sources: ["spend"] })).status).toBe(404);
    user = OWNER;
    enabled = false;
    expect((await post(id, { sources: ["spend"] })).status).toBe(404);
  });
});

describe("live sources", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await h.destroy();
  });

  function liveView(count: number): BlackboardView {
    const view = moneyView();
    view.sources = Object.fromEntries(Array.from({ length: count }, (_, index) => [`apps${index}`, { op: "apps.list", live: true }]));
    view.root.children = [];
    return view;
  }

  it("holds at most 12 live sources per view, polls calls every 15 s and stops on release", async () => {
    let apps = [{ slug: "notes", name: "Notes" }];
    const list = vi.fn(async () => apps);
    const ops = createBlackboardOps({ permissions: h.permissions, apps: { list }, log: { warn: vi.fn() } });
    const broadcast = vi.fn();
    const live = new LiveSources({ ops, views: h.repository, resolver: createSourceResolver({ ops, cache: new SourceCache() }), broadcast });
    const { id } = await h.repository.createView(OWNER, { kind: "app", name: "Live", createdBy: "owner", spec: specOf(liveView(13)) });
    await live.attach(OWNER, id, PRINCIPAL);
    expect(live.count(OWNER, id)).toBe(12);
    const refused = broadcast.mock.calls.filter(([, , frame]) => frame.type === "source.changed" && frame.result.ok === false);
    expect(refused).toHaveLength(1);
    expect(refused[0]![2].result.error.code).toBe("busy");

    broadcast.mockClear();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(broadcast).not.toHaveBeenCalled();
    apps = [...apps, { slug: "todo", name: "Todo" }];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(broadcast).toHaveBeenCalledTimes(12);
    expect(broadcast.mock.calls[0]![2]).toEqual({ type: "source.changed", viewId: id, source: expect.stringMatching(/^apps/), result: { ok: true, data: expect.any(Array) } });

    live.release(OWNER, id);
    expect(live.count(OWNER, id)).toBe(0);
    const calls = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list.mock.calls.length).toBe(calls);
    live.close();
  });

  it("forwards stream events of subscribe operations as they arrive", async () => {
    let subscriber: { send(frame: unknown): void; close(): void } | null = null;
    const agentEvents = { subscribe: vi.fn((next: typeof subscriber) => { subscriber = next; return { touch: vi.fn(), close: vi.fn(), markSeen: vi.fn() }; }) };
    const ops = createBlackboardOps({ permissions: h.permissions, agentEvents: agentEvents as never, log: { warn: vi.fn() } });
    const broadcast = vi.fn();
    const live = new LiveSources({ ops, views: h.repository, resolver: createSourceResolver({ ops, cache: new SourceCache() }), broadcast });
    const view = liveView(0);
    view.sources = { activity: { op: "agents.events", live: true } };
    const { id } = await h.repository.createView(OWNER, { kind: "app", name: "Agents", createdBy: "owner", spec: specOf(view) });
    await live.attach(OWNER, id, PRINCIPAL);
    subscriber!.send({ type: "snapshot", seq: 1, tabs: [{ ref: { workspaceId: "main", tabId: "t1" }, name: "codex", state: "live", agentStatus: "working" }] });
    expect(broadcast).toHaveBeenCalledWith(OWNER, id, { type: "source.changed", viewId: id, source: "activity", result: {
      ok: true, data: { type: "snapshot", agents: [{ id: "main:t1", name: "codex", state: "live", status: "working" }] },
    } });
    live.close();
    expect(live.count(OWNER, id)).toBe(0);
  });

  it("starts a view's streams again when a save changes its state or sources, and only then", async () => {
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    const agentEvents = { subscribe: vi.fn(() => {
      const close = vi.fn();
      closes.push(close);
      return { touch: vi.fn(), close, markSeen: vi.fn() };
    }) };
    const ops = createBlackboardOps({ permissions: h.permissions, agentEvents: agentEvents as never, log: { warn: vi.fn() } });
    const live = new LiveSources({ ops, views: h.repository, resolver: createSourceResolver({ ops, cache: new SourceCache() }), broadcast: vi.fn() });
    const view = liveView(0);
    view.state = { chat: null };
    view.sources = { activity: { op: "agents.events", live: true } };
    const { id } = await h.repository.createView(OWNER, { kind: "app", name: "Agents", createdBy: "owner", spec: specOf(view) });
    await live.attach(OWNER, id, PRINCIPAL);
    await live.attach(OWNER, id, PRINCIPAL);
    expect(agentEvents.subscribe).toHaveBeenCalledTimes(1);

    // A save that moves blocks only leaves the streams running.
    await h.repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m_name", ops: [{ op: "replace", path: "/name", value: "Agents now" }], summary: "Renamed", author: "owner" });
    await live.restart(OWNER, id);
    expect(agentEvents.subscribe).toHaveBeenCalledTimes(1);

    await h.repository.patchView(OWNER, id, { baseRevision: 2, mutationId: "m_state", ops: [{ op: "replace", path: "/state/chat", value: "chat_two" }], summary: "Opened a chat", author: "owner" });
    await live.restart(OWNER, id);
    expect(agentEvents.subscribe).toHaveBeenCalledTimes(2);
    expect(closes[0]).toHaveBeenCalled();
    // Both subscribers still hold it: one release keeps it, the second stops it.
    live.release(OWNER, id);
    expect(live.count(OWNER, id)).toBe(1);
    live.release(OWNER, id);
    expect(live.count(OWNER, id)).toBe(0);
    expect(closes[1]).toHaveBeenCalled();
    await live.restart(OWNER, id);
    expect(agentEvents.subscribe).toHaveBeenCalledTimes(2);
    live.close();
  });
});
