import { Hono, type MiddlewareHandler } from "hono";
import { describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { markDelegatedRunPrincipal, requireRequestPrincipal, type RequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createTerminalSpawnRoutes, type TerminalSpawnDeps } from "../../packages/gateway/src/terminal/spawn-routes.js";
import { WaitGraph } from "../../packages/gateway/src/terminal/wait-graph.js";
import { ProjectFenceError } from "../../packages/gateway/src/collaboration/project-fence.js";

const key = (n: number) => `${ref(n).workspaceId}:${ref(n).tabId}`;

const ref = (n: number) => ({ workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` });
const record = (n: number, labels: Record<string, string>, parent?: number) => ({
  ref: ref(n), labels, outliveParent: false, createdAt: "2026-12-08T01:00:00.000Z", ...(parent ? { parent: ref(parent) } : {}),
});

// A second space: a project workspace with one terminal (tab 50) and a labelled worker (tab 51).
const OTHER = `tws_${"1".repeat(32)}`;
const otherRef = (n: number) => ({ workspaceId: OTHER, tabId: ref(n).tabId });
const otherKey = (n: number) => `${OTHER}:${ref(n).tabId}`;

interface SetupOptions {
  /** How the caller authenticated: an owner session (jwt) or a local agent credential (configured-container). */
  source?: RequestPrincipal["source"];
  use?: MiddlewareHandler;
  getPrincipal?: TerminalSpawnDeps["getPrincipal"];
  env?: unknown;
}

function setup(overrides: Partial<TerminalSpawnDeps> = {}, userId = "owner", options: SetupOptions = {}) {
  const graph = new WaitGraph();
  // The terminals that exist and what each agent last reported; tests change them mid-wait.
  const world = {
    tabs: new Map<string, "running" | "exited">([[key(1), "running"], [key(2), "running"], [key(3), "running"], [otherKey(50), "running"], [otherKey(51), "running"]]),
    statuses: new Map<string, string>(),
  };
  const tabsOf = (workspaceId: string) => [...world.tabs].filter(([tabKey]) => tabKey.startsWith(workspaceId))
    .map(([tabKey, status]) => ({ id: tabKey.split(":")[1], workspaceId, status, accessScope: "owner" }));
  const deps: TerminalSpawnDeps = {
    workspaces: { list: vi.fn(async () => [
      { id: ref(1).workspaceId, scope: "main", tabs: tabsOf(ref(1).workspaceId) },
      { id: OTHER, scope: "project", projectId: "proj-b", tabs: tabsOf(OTHER) },
    ] as never) },
    status: { list: vi.fn(async () => new Map([...world.statuses].map(([tabKey, status]) => [tabKey, {
      ref: { workspaceId: tabKey.split(":")[0]!, tabId: tabKey.split(":")[1]! }, status, reportedAt: "2026-12-08T01:00:00.000Z", source: "hook",
    }])) as never) },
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
    projectAdmission: {
      withProject: vi.fn(async (_owner, _project, _kind, operation) => operation()),
      withWorkspace: vi.fn(async (_owner, _workspace, _kind, operation) => operation()),
    },
    getPrincipal: options.getPrincipal ?? (() => ({ userId, source: options.source ?? "jwt" })),
    terminalOwnerIds: ["owner"],
    enabled: () => true,
    graph,
    sleep: async () => undefined,
    ...overrides,
  };
  const app = new Hono();
  if (options.use) app.use("*", options.use);
  app.route("/api/terminal", createTerminalSpawnRoutes(deps));
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(`/api/terminal/${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  }, options.env as never);
  return { deps, post, graph, world };
}

describe("terminal spawn primitives", () => {
  // Detects a flag check that is not awaited: a pending Promise is truthy and would leave the routes on.
  it("spawn, wait and send answer 503 when the async feature gate says off", async () => {
    const { deps, post } = setup({ enabled: async () => false });
    expect((await post("spawn", { name: "worker", parent: ref(1) })).status).toBe(503);
    expect((await post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 1_000 })).status).toBe(503);
    expect((await post("send", { to: { ref: ref(2) }, text: "hi" })).status).toBe(503);
    expect(deps.agents.run).not.toHaveBeenCalled();
  });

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
    expect(deps.verbs.send).toHaveBeenCalledWith(ref(2), expect.objectContaining({ text: expect.stringMatching(/^<matrix from="tt_0+1 lead">rebase on main<\/matrix>$/) }));
    expect((await post("send", { text: "x", to: { labels: { role: "nobody" } } })).status).toBe(404);
  });

  it("partial delivery is reported as partial, never as success", async () => {
    let calls = 0;
    const { post } = setup({ verbs: { send: vi.fn(async () => { calls += 1; if (calls === 2) throw new Error("socket closed"); return { sent: true as const, heldMs: 0 }; }) } });
    const res = await post("send", { text: "x", to: { labels: { role: "worker" } } });
    expect(res.status).toBe(207);
    expect(await res.json()).toMatchObject({ error: "partial", sent: [ref(2)] });
  });

  // Fault detected (review of #4093): /spawn and /send skipped the project fences the
  // agent routes apply, so a shared or recovering project still ran and received commands.
  it("spawn runs inside project admission and send inside workspace admission; a refused project runs nothing", async () => {
    const { deps, post } = setup();
    expect((await post("spawn", { name: "w", projectId: "proj-a" })).status).toBe(201);
    expect(deps.projectAdmission.withProject).toHaveBeenCalledWith("owner", "proj-a", "run", expect.any(Function));
    expect((await post("send", { text: "hi", to: { ref: ref(2) } })).status).toBe(200);
    expect(deps.projectAdmission.withWorkspace).toHaveBeenCalledWith("owner", ref(2).workspaceId, "run", expect.any(Function));

    const refused = setup({ projectAdmission: {
      withProject: vi.fn(async () => { throw new ProjectFenceError("scope_required"); }),
      withWorkspace: vi.fn(async () => { throw new ProjectFenceError("fenced"); }),
    } });
    const spawn = await refused.post("spawn", { name: "w", projectId: "proj-shared" });
    expect(spawn.status).toBe(403);
    expect(await spawn.json()).toEqual({ error: "forbidden" });
    expect(refused.deps.agents.run).not.toHaveBeenCalled();
    const send = await refused.post("send", { text: "hi", to: { ref: ref(2) } });
    expect(send.status).toBe(503);
    expect(await send.json()).toEqual({ error: "runtime_unavailable" });
    expect(refused.deps.verbs.send).not.toHaveBeenCalled();
  });

  // Fault detected (review of #4093): the route dropped firstMessage, so a task that
  // never arrived looked delivered.
  it("spawn reports whether the task arrived, still 201 once the terminal exists", async () => {
    const { post } = setup({ agents: {
      run: vi.fn(async () => ({ ref: ref(9), tab: { id: ref(9).tabId } as never, firstMessage: { sent: false, reason: "blocked" as const } })),
      waitChildren: vi.fn(),
    } });
    const res = await post("spawn", { name: "w", task: "review" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ref: ref(9), firstMessage: { sent: false, reason: "blocked" } });
  });

  // Fault detected (review of #4093): /wait ignored `until`, so an idle agent ended a
  // wait for its exit.
  it("a target wait returns only on a requested event", async () => {
    const results = [{ reason: "stopped", status: "idle" }, { reason: "stopped", status: "done" }, { reason: "exited", exitCode: 0 }];
    const wait = vi.fn(async () => results.shift() as never);
    const { post } = setup({ waiter: { wait } });
    const res = await post("wait", { waiter: ref(1), targets: [ref(2)], until: ["exit"], timeoutMs: 60_000 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "target", target: ref(2), result: { reason: "exited", exitCode: 0 } });
    expect(wait).toHaveBeenCalledTimes(3);

    const blocked = setup({ waiter: { wait: vi.fn(async () => ({ reason: "stopped", status: "blocked" }) as never) } });
    expect(await (await blocked.post("wait", { waiter: ref(1), targets: [ref(2)], until: ["needs-you"], timeoutMs: 1_000 })).json())
      .toMatchObject({ result: { reason: "stopped", status: "blocked" } });
  });

  it("an unrequested exit drops that target; the others keep the wait open", async () => {
    const wait = vi.fn(async (target: { tabId: string }) => (target.tabId === ref(2).tabId
      ? { reason: "exited", exitCode: 1 }
      : { reason: "stopped", status: "done" }) as never);
    const { post } = setup({ waiter: { wait } });
    expect(await (await post("wait", { waiter: ref(1), targets: [ref(2), ref(3)], until: ["done"], timeoutMs: 1_000 })).json())
      .toEqual({ kind: "target", target: ref(3), result: { reason: "stopped", status: "done" } });
  });

  it("a children wait skips child changes the caller did not ask for", async () => {
    const waitChildren = vi.fn(async () => {
      // The agent service wakes the wait for each change; the facts say what changed.
      const call = waitChildren.mock.calls.length;
      if (call === 1) { ctx.world.statuses.set(key(2), "idle"); return { reason: "changed" as const, child: ref(2), status: "idle" as const }; }
      if (call === 2) return { reason: "changed" as const, child: ref(2), reported: true };
      ctx.world.tabs.set(key(2), "exited");
      return { reason: "changed" as const, child: ref(2), exited: true };
    });
    const ctx = setup({ agents: { run: vi.fn(), waitChildren } });
    const res = await ctx.post("wait", { waiter: ref(1), children: true, until: ["exit"], timeoutMs: 1_000 });
    expect(await res.json()).toEqual({ kind: "children", result: { reason: "changed", child: ref(2), exited: true }, cursor: expect.stringMatching(/^wc_[a-f0-9]{32}$/) });
    expect(waitChildren).toHaveBeenCalledTimes(3);
  });

  // Fault detected (Codex review of #4094, P1-6): child A's exit and child B's block in
  // the same poll; the wait consumed A's exit, dropped its cursor and took B's block as
  // its new baseline, so an until:["blocked"] wait never returned B.
  it("a children wait returns a requested block though another child's exit came first in the same poll", async () => {
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number }) => {
      if (waitChildren.mock.calls.length === 1) {
        ctx.world.tabs.set(key(2), "exited");
        ctx.world.statuses.set(key(3), "blocked");
        return { reason: "changed" as const, child: ref(2), exited: true };
      }
      clock += input.timeoutMs;
      return { reason: "timeout" as const, cursor: "wc_service" };
    });
    const ctx = setup({ now: () => clock, agents: { run: vi.fn(), waitChildren } });
    const res = await ctx.post("wait", { waiter: ref(1), children: true, until: ["blocked"], timeoutMs: 60_000 });
    expect(await res.json()).toMatchObject({ kind: "children", result: { reason: "changed", child: ref(3), status: "blocked" } });
    expect(waitChildren).toHaveBeenCalledTimes(1);
  });

  it("two children that block in one poll are returned one per wait when the caller passes the cursor back", async () => {
    const waitChildren = vi.fn(async () => {
      ctx.world.statuses.set(key(2), "blocked");
      ctx.world.statuses.set(key(3), "error");
      return { reason: "changed" as const, child: ref(2), status: "blocked" as const };
    });
    const ctx = setup({ agents: { run: vi.fn(), waitChildren } });
    const first = await (await ctx.post("wait", { waiter: ref(1), children: true, until: ["needs-you"], timeoutMs: 1_000 })).json() as { result: unknown; cursor: string };
    expect(first.result).toEqual({ reason: "changed", child: ref(2), status: "blocked" });
    const second = await (await ctx.post("wait", { waiter: ref(1), children: true, until: ["needs-you"], timeoutMs: 1_000, cursor: first.cursor })).json() as { result: unknown };
    expect(second.result).toEqual({ reason: "changed", child: ref(3), status: "error" });
    // The second wait found its event in the kept baseline, before asking the agent service again.
    expect(waitChildren).toHaveBeenCalledTimes(1);
  });

  // Fault detected (Greptile review of #4093): a blocked child went back to work and
  // blocked again inside one check-in. The agent service saw it and returned the new
  // block; the route dropped that and compared facts that still said blocked, so the
  // wait timed out on a child asking for help.
  it("a children wait returns a child that blocks again, though it was blocked when the wait began", async () => {
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number }) => {
      if (waitChildren.mock.calls.length === 1) return { reason: "changed" as const, child: ref(2), status: "blocked" as const };
      clock += input.timeoutMs;
      return { reason: "timeout" as const };
    });
    const ctx = setup({ now: () => clock, agents: { run: vi.fn(), waitChildren } });
    ctx.world.statuses.set(key(2), "blocked");
    const first = await (await ctx.post("wait", { waiter: ref(1), children: true, until: ["blocked"], timeoutMs: 60_000 })).json() as { result: unknown; cursor: string };
    expect(first.result).toEqual({ reason: "changed", child: ref(2), status: "blocked" });
    expect(waitChildren).toHaveBeenCalledTimes(1);
    // The new block is returned once: the next wait on the same cursor has no news.
    const second = await (await ctx.post("wait", { waiter: ref(1), children: true, until: ["blocked"], timeoutMs: 5_000, cursor: first.cursor })).json() as { result: unknown };
    expect(second.result).toEqual({ reason: "timeout" });
  });

  it("a children wait returns a new block the agent service saw across two check-ins", async () => {
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number; cursor?: string }) => {
      // First check-in: the service sees the child work, then times out; second: it blocks again.
      if (!input.cursor) { clock += input.timeoutMs; return { reason: "timeout" as const, cursor: "wc_service" }; }
      return { reason: "changed" as const, child: ref(3), status: "blocked" as const };
    });
    const ctx = setup({ now: () => clock, agents: { run: vi.fn(), waitChildren } });
    ctx.world.statuses.set(key(3), "blocked");
    const res = await ctx.post("wait", { waiter: ref(1), children: true, until: ["needs-you"], timeoutMs: 60_000 });
    expect((await res.json()).result).toEqual({ reason: "changed", child: ref(3), status: "blocked" });
    expect(waitChildren).toHaveBeenCalledTimes(2);
  });

  it("returns both children's reports across two waits and consumes each only once", async () => {
    const reports = new Map<string, number>();
    const waitChildren = vi.fn(async () => {
      if (reports.size) return { reason: "timeout" as const };
      reports.set(key(2), 1);
      reports.set(key(3), 1);
      return { reason: "changed" as const, child: ref(2), reported: true };
    });
    const ctx = setup({ agents: { run: vi.fn(), waitChildren, childReportCounts: async () => new Map(reports) } });
    const wait = async (cursor?: string) => (await ctx.post("wait", {
      waiter: ref(1), children: true, until: ["done"], timeoutMs: 1_000, cursor,
    })).json();
    const first = await wait();
    expect(first.result).toEqual({ reason: "changed", child: ref(2), reported: true });
    const second = await wait(first.cursor);
    expect(second.result).toEqual({ reason: "changed", child: ref(3), reported: true });
    expect((await wait(second.cursor)).result).toEqual({ reason: "timeout" });
  });

  it("a child's report ends a wait for done, blocked or needs-you, never a wait for exit only", async () => {
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number }) => {
      if (waitChildren.mock.calls.length === 1) return { reason: "changed" as const, child: ref(3), reported: true };
      clock += input.timeoutMs;
      return { reason: "timeout" as const };
    });
    const ctx = setup({ agents: { run: vi.fn(), waitChildren }, now: () => clock });
    expect(await (await ctx.post("wait", { waiter: ref(1), children: true, until: ["done"], timeoutMs: 1_000 })).json())
      .toMatchObject({ result: { reason: "changed", child: ref(3), reported: true } });
    waitChildren.mockClear();
    expect(await (await ctx.post("wait", { waiter: ref(1), children: true, until: ["exit"], timeoutMs: 1_000 })).json())
      .toMatchObject({ result: { reason: "timeout" } });
  });

  it("a children wait checks in every 5 s or less and keeps the agent service's cursor between check-ins", async () => {
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number; cursor?: string }) => {
      clock += input.timeoutMs;
      if (input.cursor !== "wc_1") return { reason: "timeout" as const, cursor: "wc_1" };
      ctx.world.tabs.delete(key(2));
      return { reason: "changed" as const, child: ref(2), exited: true };
    });
    const ctx = setup({ now: () => clock, agents: { run: vi.fn(), waitChildren } });
    const res = await ctx.post("wait", { waiter: ref(1), children: true, until: ["exit"], timeoutMs: 60_000 });
    expect((await res.json()).result).toEqual({ reason: "changed", child: ref(2), exited: true });
    expect(waitChildren.mock.calls.map(([, input]) => input.cursor)).toEqual([undefined, "wc_1"]);
    expect(Math.max(...waitChildren.mock.calls.map(([, input]) => input.timeoutMs))).toBeLessThanOrEqual(5_000);
  });

  // Fault detected (review of #4093): the waiter refuses check-ins over 90 s, so every
  // wait longer than that failed with 503 at once.
  it("a ten-minute target wait checks in every 90 s or less until its deadline", async () => {
    let clock = 0;
    const wait = vi.fn(async (_target, input: { timeoutMs?: number }) => {
      clock += input.timeoutMs ?? 0;
      return { reason: "timeout", status: "working" } as never;
    });
    const { post, graph } = setup({ waiter: { wait }, now: () => clock });
    const res = await post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 600_000 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "target", target: ref(2), result: { reason: "timeout", status: "working" } });
    const asked = wait.mock.calls.map(([, input]) => input.timeoutMs ?? 0);
    expect(Math.max(...asked)).toBeLessThanOrEqual(90_000);
    expect(asked.reduce((sum, ms) => sum + ms, 0)).toBe(600_000);
    expect(graph.size.waits).toBe(0);
  });

  // Fault detected (review of #4093): 16 targets, the schema maximum, exceeded the 1 KiB body limit (413).
  it("accepts a wait on the maximum 16 targets", async () => {
    const wait = vi.fn(async () => ({ reason: "stopped", status: "done" }) as never);
    const { post } = setup({ waiter: { wait } });
    const targets = Array.from({ length: 16 }, (_, i) => ref(i + 2));
    const res = await post("wait", { waiter: ref(1), targets, until: ["done", "blocked", "needs-you", "exit"], timeoutMs: 86_400_000 });
    expect(res.status).toBe(200);
  });

  it("a long wait ends at once when the waiter shuts down", async () => {
    const wait = vi.fn(async () => ({ reason: "shutdown" }) as never);
    const { post } = setup({ waiter: { wait } });
    expect(await (await post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 3_600_000 })).json())
      .toEqual({ kind: "target", target: ref(2), result: { reason: "shutdown" } });
    expect(wait).toHaveBeenCalledTimes(1);
  });

  // Fault detected (review of #4093): a children wait kept its first edges while it
  // watched a child added later, so that child could wait on its parent with no wait_cycle.
  // Fault detected (review of #4093): when the agent service closed, its child wait returned
  // early as a timeout and the route kept calling the closed service until the deadline.
  it("a children wait ends when the agent service ends it early (shutdown)", async () => {
    let clock = 0;
    const waitChildren = vi.fn(async () => {
      clock += 10; // returned long before its 5 s check-in: the service ended it
      return { reason: "timeout" as const };
    });
    const { post } = setup({ agents: { run: vi.fn(), waitChildren }, now: () => clock });
    const res = await post("wait", { waiter: ref(1), children: true, timeoutMs: 3_600_000 });
    expect(await res.json()).toMatchObject({ kind: "children", result: { reason: "timeout" } });
    expect(waitChildren).toHaveBeenCalledTimes(1);
  });

  it("a child added during a children wait that waits on the parent ends the parent's wait with wait_cycle", async () => {
    let graphRef: WaitGraph | undefined;
    const children = [[ref(2), ref(3)], [ref(2), ref(3)], [ref(2), ref(3), ref(4)]];
    const registry = { list: vi.fn(async () => []), children: vi.fn(async () => (children.shift() ?? []).map((r) => ({ ref: r }) as never)) };
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number }) => {
      clock += input.timeoutMs; // a real check-in returns at its deadline
      // Child 4 appears and, before the next check-in, waits on its parent.
      if (waitChildren.mock.calls.length === 1) graphRef!.begin(key(4), [key(1)]);
      return { reason: "timeout" as const, cursor: "wc_1" };
    });
    const { post, graph } = setup({ agents: { run: vi.fn(), waitChildren }, registry, now: () => clock });
    graphRef = graph;
    const res = await post("wait", { waiter: ref(1), children: true, timeoutMs: 60_000 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "wait_cycle", cycle: [ref(1), ref(4), ref(1)] });
    expect(graph.size.waits).toBe(1);
  });

  // Fault detected (review of #4093): the route took 64 KiB but a terminal send takes
  // 8 KiB with the envelope, so an accepted message failed with 503.
  it("send refuses text over the terminal limit, envelope included, before typing anything", async () => {
    const { deps, post } = setup();
    expect((await post("send", { text: "x".repeat(9_000), to: { ref: ref(2) } })).status).toBe(400);
    const res = await post("send", { text: "x".repeat(8_150), to: { ref: ref(2) }, sender: ref(1) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "invalid_request", reason: "text_too_long" });
    expect(deps.verbs.send).not.toHaveBeenCalled();
    expect((await post("send", { text: "x".repeat(8_000), to: { ref: ref(2) }, sender: ref(1) })).status).toBe(200);
  });

  // Fault detected (review of #4093): the contract accepted labels the registry refuses
  // after the terminal started, so the spawn failed and the terminal was killed.
  it("labels the registry would refuse are refused before anything starts", async () => {
    const { deps, post } = setup();
    for (const labels of [{ "1team": "a" }, { [`k${"a".repeat(63)}`]: "v" }, { team: "a\u0007b" }]) {
      expect((await post("spawn", { name: "x", labels })).status).toBe(400);
    }
    expect(deps.agents.run).not.toHaveBeenCalled();
    expect((await post("spawn", { name: "x", labels: { [`k${"a".repeat(62)}`]: "v".repeat(128) } })).status).toBe(201);
  });

  it("collaborators are refused; the flag off answers 503", async () => {
    expect((await setup({}, "guest").post("spawn", { name: "x" })).status).toBe(403);
    expect((await setup({ enabled: () => false }).post("spawn", { name: "x" })).status).toBe(503);
  });
});

// Fault detected (Codex review of #4094, P1-7): the routes checked the owner id only, so
// any credential that resolves to the owner (an agent's local token, a run bearer) could
// spawn, wait on and type into every space. Spec 2772: "owner; delegated agent
// principals only for their own space".
describe("terminal spawn primitives: an agent caller stays in its own space", () => {
  /** An agent whose credential the gateway verified as belonging to the terminal `self`. */
  const agent = (overrides: Partial<TerminalSpawnDeps> = {}, self: { workspaceId: string; tabId: string } = ref(1)) => (
    setup({ agentTerminal: () => self, ...overrides }, "owner", { source: "configured-container" })
  );
  const forbidden = async (res: Response) => {
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  };

  // Fault detected (Greptile review of #4093): the space came from the terminal the
  // request body named, so an agent could name a terminal in another workspace as its
  // parent, waiter or sender and act there, under that terminal's name.
  it("an agent cannot act as another terminal: not one in another space, not one in its own", async () => {
    const { deps, post, graph } = agent();
    for (const other of [otherRef(50), ref(2)]) {
      await forbidden(await post("spawn", { name: "w", parent: other }));
      await forbidden(await post("send", { text: "hi", to: { ref: otherRef(51) }, sender: other }));
      await forbidden(await post("send", { text: "hi", to: { labels: { role: "worker" } }, sender: other }));
      await forbidden(await post("wait", { waiter: other, targets: [otherRef(51)], timeoutMs: 1_000 }));
      await forbidden(await post("wait", { waiter: other, children: true, timeoutMs: 1_000 }));
    }
    expect(deps.agents.run).not.toHaveBeenCalled();
    expect(deps.verbs.send).not.toHaveBeenCalled();
    expect(deps.waiter.wait).not.toHaveBeenCalled();
    expect(deps.agents.waitChildren).not.toHaveBeenCalled();
    expect(graph.size.waits).toBe(0);
  });

  // No credential carries a terminal identity the gateway can verify yet, so an agent
  // caller has no space of its own: every spawn, wait and send is refused, whatever it names.
  it("an agent caller without a verified terminal is refused", async () => {
    const { deps, post } = setup({}, "owner", { source: "configured-container" });
    await forbidden(await post("spawn", { name: "w", parent: ref(1) }));
    await forbidden(await post("send", { text: "hi", to: { ref: ref(2) }, sender: ref(1) }));
    await forbidden(await post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 1_000 }));
    await forbidden(await post("wait", { waiter: ref(1), children: true, timeoutMs: 1_000 }));
    expect(deps.agents.run).not.toHaveBeenCalled();
    expect(deps.verbs.send).not.toHaveBeenCalled();
    expect(deps.waiter.wait).not.toHaveBeenCalled();
    expect(deps.agents.waitChildren).not.toHaveBeenCalled();
  });

  it("a failed terminal identity check refuses the call as unavailable, never as allowed", async () => {
    const { deps, post } = agent({ agentTerminal: async () => { throw new Error("identity store down"); } });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await post("spawn", { name: "w", parent: ref(1) })).status).toBe(503);
    expect((await post("send", { text: "hi", to: { ref: ref(2) }, sender: ref(1) })).status).toBe(503);
    expect((await post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 1_000 })).status).toBe(503);
    errors.mockRestore();
    expect(deps.agents.run).not.toHaveBeenCalled();
    expect(deps.verbs.send).not.toHaveBeenCalled();
    expect(deps.waiter.wait).not.toHaveBeenCalled();
  });

  it("an agent spawn names itself as the running parent and starts the child in its own space", async () => {
    const { deps, post, world } = agent();
    await forbidden(await post("spawn", { name: "w" }));
    await forbidden(await post("spawn", { name: "w", parent: ref(1), projectId: "proj-b" }));
    const project = agent({}, otherRef(50));
    await forbidden(await project.post("spawn", { name: "w", parent: otherRef(50), projectId: "proj-a" }));
    expect(deps.agents.run).not.toHaveBeenCalled();
    expect(project.deps.agents.run).not.toHaveBeenCalled();

    expect((await project.post("spawn", { name: "w", parent: otherRef(50) })).status).toBe(201);
    expect(project.deps.projectAdmission.withProject).toHaveBeenLastCalledWith("owner", "proj-b", "run", expect.any(Function));
    expect(project.deps.agents.run).toHaveBeenLastCalledWith(expect.objectContaining({ parent: otherRef(50), projectId: "proj-b" }));
    expect((await post("spawn", { name: "w", parent: ref(1) })).status).toBe(201);
    expect(deps.agents.run).toHaveBeenLastCalledWith(expect.not.objectContaining({ projectId: expect.anything() }));

    world.tabs.set(key(1), "exited");
    await forbidden(await post("spawn", { name: "w", parent: ref(1) }));
    expect(deps.agents.run).toHaveBeenCalledTimes(1);
  });

  it("an agent wait is refused for a waiter that is not running or a target in another space", async () => {
    const { deps, post, graph } = agent();
    await forbidden(await agent({ graph }, ref(99)).post("wait", { waiter: ref(99), children: true, timeoutMs: 1_000 }));
    await forbidden(await post("wait", { waiter: ref(1), targets: [ref(2), otherRef(50)], timeoutMs: 1_000 }));
    expect(deps.waiter.wait).not.toHaveBeenCalled();
    expect(deps.agents.waitChildren).not.toHaveBeenCalled();
    expect(graph.size.waits).toBe(0);
    const wait = vi.fn(async () => ({ reason: "stopped", status: "done" }) as never);
    expect((await agent({ waiter: { wait } }).post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 1_000 })).status).toBe(200);
  });

  it("an agent's children wait watches only the children in its space", async () => {
    let edges = -1;
    let clock = 0;
    const waitChildren = vi.fn(async (_parent: unknown, input: { timeoutMs: number }) => {
      edges = ctx.graph.size.edges;
      // A child in another space reports and blocks: neither is this agent's news.
      ctx.world.statuses.set(otherKey(51), "blocked");
      if (waitChildren.mock.calls.length === 1) return { reason: "changed" as const, child: otherRef(51), reported: true };
      clock += input.timeoutMs;
      return { reason: "timeout" as const };
    });
    const registry = {
      list: vi.fn(async () => []),
      children: vi.fn(async () => [record(2, {}, 1), { ...record(51, {}, 1), ref: otherRef(51) }] as never),
    };
    const ctx = agent({ agents: { run: vi.fn(), waitChildren }, registry, now: () => clock });
    const res = await ctx.post("wait", { waiter: ref(1), children: true, timeoutMs: 1_000 });
    expect(await res.json()).toMatchObject({ kind: "children", result: { reason: "timeout" } });
    expect(edges).toBe(1);
  });

  it("an agent send names its sender, refuses a terminal in another space and selects by label within its space", async () => {
    const registry = {
      list: vi.fn(async () => [record(1, { name: "lead" }), record(2, { role: "worker" }, 1), { ...record(51, { role: "worker" }), ref: otherRef(51) }] as never),
      children: vi.fn(async () => []),
    };
    const { deps, post } = agent({ registry });
    await forbidden(await post("send", { text: "hi", to: { ref: ref(2) } }));
    await forbidden(await post("send", { text: "hi", to: { ref: ref(2) }, sender: ref(99) }));
    await forbidden(await post("send", { text: "hi", to: { ref: otherRef(51) }, sender: ref(1) }));
    expect(deps.verbs.send).not.toHaveBeenCalled();

    const res = await post("send", { text: "hi", to: { labels: { role: "worker" } }, sender: ref(1) });
    expect(await res.json()).toEqual({ sent: [ref(2)] });
    expect(deps.verbs.send).toHaveBeenCalledTimes(1);
    // Only its own space holds a match: nothing in another space is reached or revealed.
    const project = agent({ registry }, otherRef(50));
    expect(await (await project.post("send", { text: "hi", to: { labels: { role: "worker" } }, sender: otherRef(50) })).json()).toEqual({ sent: [otherRef(51)] });
    expect((await agent({ registry: { ...registry, list: vi.fn(async () => [record(2, { role: "worker" }, 1)] as never) } }, otherRef(50))
      .post("send", { text: "hi", to: { labels: { role: "worker" } }, sender: otherRef(50) })).status).toBe(404);
  });

  it("an owner session is not confined to one space", async () => {
    const { deps, post } = setup();
    expect((await post("send", { text: "hi", to: { ref: otherRef(51) } })).status).toBe(200);
    expect((await post("wait", { waiter: ref(1), targets: [otherRef(50)], timeoutMs: 1 })).status).toBe(200);
    expect(deps.verbs.send).toHaveBeenCalledWith(otherRef(51), expect.anything());
    // Local development without auth has one caller, the developer.
    expect((await setup({}, "owner", { source: "dev-default" }).post("spawn", { name: "w" })).status).toBe(201);
  });

  it("a run bearer that projects the owner (Matrix MCP, Hermes) is an agent caller", async () => {
    const delegated = setup({}, "owner", { source: "platform-verified", use: async (c, next) => { markDelegatedRunPrincipal(c); await next(); } });
    await forbidden(await delegated.post("spawn", { name: "w" }));
    await forbidden(await delegated.post("spawn", { name: "w", parent: ref(1) }));
    expect(delegated.deps.agents.run).not.toHaveBeenCalled();
    expect((await setup({}, "owner", { source: "platform-verified" }).post("spawn", { name: "w" })).status).toBe(201);
  });

  describe("behind the gateway's auth middleware", () => {
    const RUNTIME = "owner-runtime-token-that-is-long";
    const LOCAL = "c".repeat(64);
    const real = () => setup({}, "owner", {
      use: authMiddleware(RUNTIME, { localTerminalAgentToken: () => LOCAL }),
      getPrincipal: (c) => requireRequestPrincipal(c, { configuredUserId: "owner", isTrustedSingleUserGateway: true, authEnabled: true }),
      env: { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    });
    const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

    it("no credential is refused before the routes run", async () => {
      const { deps, post } = real();
      expect((await post("spawn", { name: "w" })).status).toBe(401);
      expect(deps.agents.run).not.toHaveBeenCalled();
    });

    // The runtime bearer proves the owner's machine, not which terminal is calling.
    it("a bearer without an owner session names no terminal the gateway can verify, so it is refused", async () => {
      const { deps, post } = real();
      await forbidden(await post("spawn", { name: "w" }, bearer(RUNTIME)));
      await forbidden(await post("spawn", { name: "w", parent: ref(1) }, bearer(RUNTIME)));
      await forbidden(await post("send", { text: "hi", to: { ref: ref(2) }, sender: ref(1) }, bearer(RUNTIME)));
      await forbidden(await post("send", { text: "hi", to: { ref: otherRef(51) }, sender: otherRef(50) }, bearer(RUNTIME)));
      await forbidden(await post("wait", { waiter: ref(1), targets: [ref(2)], timeoutMs: 1_000 }, bearer(RUNTIME)));
      expect(deps.agents.run).not.toHaveBeenCalled();
      expect(deps.verbs.send).not.toHaveBeenCalled();
      expect(deps.waiter.wait).not.toHaveBeenCalled();
    });

    it("a bearer the gateway ties to a terminal acts in that terminal's space only", async () => {
      const { deps, post } = setup({ agentTerminal: () => ref(1) }, "owner", {
        use: authMiddleware(RUNTIME, { localTerminalAgentToken: () => LOCAL }),
        getPrincipal: (c) => requireRequestPrincipal(c, { configuredUserId: "owner", isTrustedSingleUserGateway: true, authEnabled: true }),
        env: { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
      });
      await forbidden(await post("send", { text: "hi", to: { ref: otherRef(51) }, sender: otherRef(50) }, bearer(RUNTIME)));
      await forbidden(await post("send", { text: "hi", to: { ref: otherRef(51) }, sender: ref(1) }, bearer(RUNTIME)));
      expect((await post("spawn", { name: "w", parent: ref(1) }, bearer(RUNTIME))).status).toBe(201);
      expect((await post("send", { text: "hi", to: { ref: ref(2) }, sender: ref(1) }, bearer(RUNTIME))).status).toBe(200);
      expect(deps.verbs.send).toHaveBeenCalledTimes(1);
    });

    // Holds before and after the terminal-agent token is admitted on these routes
    // (the allowlist is in terminal-agent/local-token.ts): it never acts outside a space.
    it("the local terminal-agent token never spawns without a parent or reaches another space", async () => {
      const { deps, post } = real();
      const attempts = [
        await post("spawn", { name: "w" }, bearer(LOCAL)),
        await post("spawn", { name: "w", parent: ref(1), projectId: "proj-b" }, bearer(LOCAL)),
        await post("send", { text: "hi", to: { ref: otherRef(51) }, sender: ref(1) }, bearer(LOCAL)),
        await post("send", { text: "hi", to: { ref: ref(2) } }, bearer(LOCAL)),
        await post("wait", { waiter: ref(1), targets: [otherRef(50)], timeoutMs: 1_000 }, bearer(LOCAL)),
      ];
      for (const res of attempts) expect([401, 403]).toContain(res.status);
      expect(deps.agents.run).not.toHaveBeenCalled();
      expect(deps.verbs.send).not.toHaveBeenCalled();
      expect(deps.waiter.wait).not.toHaveBeenCalled();
    });
  });
});
