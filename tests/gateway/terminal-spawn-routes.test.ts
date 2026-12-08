import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createTerminalSpawnRoutes, type TerminalSpawnDeps } from "../../packages/gateway/src/terminal/spawn-routes.js";
import { WaitGraph } from "../../packages/gateway/src/terminal/wait-graph.js";

const ref = (n: number) => ({ workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` });
const record = (n: number, labels: Record<string, string>, parent?: number) => ({
  ref: ref(n), labels, outliveParent: false, createdAt: "2026-12-08T01:00:00.000Z", ...(parent ? { parent: ref(parent) } : {}),
});

function setup(overrides: Partial<TerminalSpawnDeps> = {}, userId = "owner") {
  const graph = new WaitGraph();
  const deps: TerminalSpawnDeps = {
    agents: {
      run: vi.fn(async (input) => ({ ref: ref(9), tab: { id: ref(9).tabId } as never, ...(input.parent ? { parent: input.parent } : {}) })),
      waitChildren: vi.fn(async () => ({ reason: "idle" as const })),
    },
    verbs: { send: vi.fn(async () => ({ sent: true as const, heldMs: 0 })) },
    waiter: { wait: vi.fn(async () => ({ state: "idle" }) as never) },
    registry: {
      list: vi.fn(async () => [record(1, { name: "lead" }), record(2, { role: "worker", team: "a" }, 1), record(3, { role: "worker", team: "a" }, 1)] as never),
      children: vi.fn(async (parent) => (parent.tabId === ref(1).tabId ? [record(2, {}, 1), record(3, {}, 1)] : []) as never),
    },
    getPrincipal: () => ({ userId, source: "jwt" }),
    terminalOwnerIds: ["owner"],
    enabled: () => true,
    graph,
    ...overrides,
  };
  const app = new Hono().route("/api/terminal", createTerminalSpawnRoutes(deps));
  const post = (path: string, body: unknown) => app.request(`/api/terminal/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { deps, post, graph };
}

describe("terminal spawn primitives", () => {
  it("child carries matrix.parent and lifetime labels; focus and placement ride along without stealing focus", async () => {
    const { deps, post } = setup();
    const res = await post("spawn", { name: "worker", parent: ref(1), lifetime: "dies-with-parent", placement: "split-right", labels: { role: "worker" } });
    expect(res.status).toBe(201);
    expect(deps.agents.run).toHaveBeenCalledWith(expect.objectContaining({
      parent: ref(1),
      outliveParent: false,
      labels: { role: "worker", "matrix.lifetime": "dies-with-parent", "matrix.focus": "false", "matrix.placement": "split-right" },
    }));
    const body = await res.json() as { parent: unknown };
    expect(body.parent).toEqual(ref(1));
  });

  it("defaults to outlives-parent and refuses reserved or invalid label keys", async () => {
    const { deps, post } = setup();
    await post("spawn", { name: "free", labels: {} });
    expect(deps.agents.run).toHaveBeenCalledWith(expect.objectContaining({ noParent: true, outliveParent: true }));
    expect((await post("spawn", { name: "x", labels: { "matrix.parent": "t1" } })).status).toBe(400);
    expect((await post("spawn", { name: "x", labels: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, "v"])) })).status).toBe(400);
  });

  it("a wait that would close a cycle is refused with wait_cycle and the cycle", async () => {
    const { post, graph } = setup();
    graph.begin(`${ref(2).workspaceId}:${ref(2).tabId}`, [`${ref(1).workspaceId}:${ref(1).tabId}`]);
    const res = await post("wait", { waiter: ref(1), children: true, timeoutMs: 1_000 });
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; cycle: unknown[] };
    expect(body.error).toBe("wait_cycle");
    expect(body.cycle[0]).toEqual(ref(1));
  });

  it("wait children returns the ending event and releases its edges", async () => {
    const { post, graph } = setup();
    const res = await post("wait", { waiter: ref(1), children: true, timeoutMs: 5_000 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "children", result: { reason: "idle" } });
    expect(graph.size.waits).toBe(0);
  });

  it("timeouts are bounded at 24h and either targets or children is required", async () => {
    const { post } = setup();
    expect((await post("wait", { waiter: ref(1), children: true, timeoutMs: 24 * 3_600_000 + 1 })).status).toBe(400);
    expect((await post("wait", { waiter: ref(1), timeoutMs: 1_000 })).status).toBe(400);
  });

  it("send carries the sender envelope; send by label reaches every match, at most 16", async () => {
    const { deps, post } = setup();
    const res = await post("send", { text: "rebase on main", to: { labels: { role: "worker", team: "a" } }, sender: ref(1) });
    expect(res.status).toBe(200);
    expect(deps.verbs.send).toHaveBeenCalledTimes(2);
    expect(deps.verbs.send).toHaveBeenCalledWith(ref(2), { text: expect.stringMatching(/^<matrix from="tt_0+1 lead">rebase on main<\/matrix>$/) });
    expect((await post("send", { text: "x", to: { labels: { role: "nobody" } } })).status).toBe(404);
  });

  it("partial delivery is reported as partial, never as success", async () => {
    let calls = 0;
    const { post } = setup({ verbs: { send: vi.fn(async () => { calls += 1; if (calls === 2) throw new Error("socket closed"); return { sent: true as const, heldMs: 0 }; }) } });
    const res = await post("send", { text: "x", to: { labels: { role: "worker" } } });
    expect(res.status).toBe(207);
    expect(await res.json()).toMatchObject({ error: "partial", sent: [ref(2)] });
  });

  it("collaborators are refused; the flag off answers 503", async () => {
    expect((await setup({}, "guest").post("spawn", { name: "x" })).status).toBe(403);
    expect((await setup({ enabled: () => false }).post("spawn", { name: "x" })).status).toBe(503);
  });
});
