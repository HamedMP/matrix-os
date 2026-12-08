import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectFenceError } from "../../../packages/gateway/src/collaboration/project-fence.js";
import { markVerifiedRuntimeBearer } from "../../../packages/gateway/src/request-principal.js";
import { mountAgentOrchestration, type AgentOrchestrationMount } from "../../../packages/gateway/src/server/agents-routes.js";
import { createTerminalAgentServices } from "../../../packages/gateway/src/terminal-agent/services.js";
import { TerminalAgentVerbError } from "../../../packages/gateway/src/terminal-agent/verbs.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createApprovalsService } from "../../../packages/gateway/src/agents/approvals-service.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsNodeRoutes } from "../../../packages/gateway/src/agents/routes/nodes.js";
import { createAgentsSessionRoutes } from "../../../packages/gateway/src/agents/routes/sessions.js";
import { createAgentsSpawnRoutes } from "../../../packages/gateway/src/agents/routes/spawn.js";
import { createTabSerializer, createTerminalStatusInboxSource, serializeApprovalRegistration } from "../../../packages/gateway/src/agents/sources/terminal-status.js";
import type { SpawnRunner, TabRef } from "../../../packages/gateway/src/agents/spawn-service.js";
import type { TerminalEventFrame } from "../../../packages/gateway/src/terminal-agent/events.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const CALLER = { sessionName: `matrix-w-${"5".repeat(32)}`, paneId: "7" };
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const requestId = () => `req-${Math.random().toString(16).slice(2, 12)}`;
const spawnInput = (overrides: Record<string, unknown> = {}) => ({
  name: "worker", harness: "claude" as const, clientRequestId: requestId(), target: "tab" as const, background: true,
  lifetime: "outlive" as const, keep: true, pinSide: false, ...overrides,
});

/** Review round 1 on #4178 and Codex P0-3 / P1-3: each test reproduces one finding. */

// Fault detected (Codex P0-3, Greptile agents-routes.ts:56): WS-4 starts agents and types into
// terminals of a fenced or shared project that the terminal routes refuse.
describe("project execution fence for WS-4 terminal calls", () => {
  const workspaceId = `tws_${"0".repeat(32)}`;
  const tabId = `tt_${"1".repeat(32)}`;
  const roots: string[] = [];
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function terminalServices(fenced: boolean) {
    const home = await mkdtemp(join(tmpdir(), "matrix-ws4-fence-"));
    roots.push(home);
    const writes: string[] = [];
    const created: string[] = [];
    const terminated: Array<string | undefined> = [];
    const runtime = {
      listWorkspaces: async () => [{
        id: workspaceId, scope: "project", projectId: "app", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
        createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
        tabs: [{ id: tabId, workspaceId, name: "t", cwd: "", status: "running", revision: 1, order: 0, accessScope: "owner",
          incarnation: `ti_${"a".repeat(32)}`, createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z" }],
      }],
      getSnapshot: async () => undefined,
      writeInput: async (_ref: unknown, data: string) => { writes.push(data); },
      listAgentStatuses: async () => [],
      ensureWorkspace: async () => ({ id: workspaceId }),
      createTab: async (_workspace: string, input: { name: string }) => { created.push(input.name); return { id: tabId, incarnation: `ti_${"a".repeat(32)}` }; },
      terminateTab: async (_ref: unknown, incarnation?: string) => { terminated.push(incarnation); },
    };
    const admit = async (operation: () => Promise<unknown>) => {
      if (fenced) throw new ProjectFenceError("fenced");
      return operation();
    };
    const withWorkspace = vi.fn(async (_owner: string, _workspace: string, _kind: string, operation: () => Promise<unknown>) => admit(operation));
    const withProject = vi.fn(async (_owner: string, _project: string | undefined, _kind: string, operation: () => Promise<unknown>) => admit(operation));
    const built = createTerminalAgentServices({
      runtime: runtime as never, homePath: home, terminalOwnerIds: ["user_owner"], projectAdmission: { withWorkspace, withProject } as never,
    });
    closers.push(() => built.close());
    return { built, writes, created, terminated, withWorkspace, withProject };
  }

  it("the terminal services hand WS-4 launch, send, interrupt and stop through project admission", async () => {
    const { built, writes, created, terminated, withWorkspace, withProject } = await terminalServices(false);
    const ref = { workspaceId, tabId };
    await built.admitted.run({ projectId: "app", name: "tests", cwd: "", argv: ["bun", "test"], noParent: true, requestId: "req-12345678" });
    expect(withProject).toHaveBeenCalledWith("user_owner", "app", "run", expect.any(Function));
    expect(created).toEqual(["tests"]);
    // An interrupted spawn finds the terminal it started by its request id (exact incarnation).
    expect(await built.admitted.findLaunch("req-12345678")).toEqual({ ref, incarnation: `ti_${"a".repeat(32)}` });
    expect(await built.admitted.findLaunch("req-unknown-1")).toBeNull();
    await built.admitted.send(ref, "npm test");
    await built.admitted.interrupt(ref);
    await built.admitted.stop(ref);
    expect(withWorkspace).toHaveBeenCalledTimes(3);
    expect(writes).toEqual(["npm test\r", "\u0003"]);
    expect(terminated).toEqual([`ti_${"a".repeat(32)}`]);
  });

  it("a fenced project gets no launch and no terminal input", async () => {
    const { built, writes, created, terminated } = await terminalServices(true);
    const ref = { workspaceId, tabId };
    await expect(built.admitted.run({ projectId: "app", name: "tests", cwd: "", argv: ["bun", "test"], noParent: true })).rejects.toBeInstanceOf(ProjectFenceError);
    await expect(built.admitted.send(ref, "npm test")).rejects.toBeInstanceOf(ProjectFenceError);
    await expect(built.admitted.interrupt(ref)).rejects.toBeInstanceOf(ProjectFenceError);
    await expect(built.admitted.stop(ref)).rejects.toBeInstanceOf(ProjectFenceError);
    expect([created, writes, terminated]).toEqual([[], [], []]);
  });

  describe("the mounted routes", () => {
    let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
    let mount: AgentOrchestrationMount | null = null;
    beforeEach(async () => { fixture = await createAgentsTestDb(); });
    afterEach(async () => {
      await mount?.close();
      mount = null;
      await fixture.close();
    });

    it("spawn, send and stop reach only the admitted terminal calls and answer 409 when the project is fenced", async () => {
      const raw: string[] = [];
      const admitted: string[] = [];
      let fenced = false;
      const gate = () => { if (fenced) throw new ProjectFenceError("fenced"); };
      let tab = 0;
      const terminalAgents = {
        events: { subscribe: () => ({ touch() {}, close() {}, markSeen: () => false }), tick: async () => undefined, size: () => 0, shutdown() {} },
        agents: {
          run: async () => { raw.push("run"); throw new Error("raw runner used"); },
          stop: async () => { raw.push("stop"); },
          resolveCaller: async () => undefined,
        },
        verbs: { send: async () => { raw.push("send"); }, interrupt: async () => { raw.push("interrupt"); } },
        admitted: {
          run: async (input: Parameters<SpawnRunner["run"]>[0]) => {
            gate();
            admitted.push("run");
            tab += 1;
            const ref = { workspaceId: "w1", tabId: `t${tab}` };
            input.onStarted?.({ ref, tab: { name: input.name } });
            return { ref };
          },
          send: async () => { gate(); admitted.push("send"); },
          interrupt: async () => { gate(); admitted.push("interrupt"); },
          stop: async () => { gate(); admitted.push("stop"); },
          discard: async () => { admitted.push("discard"); },
          findLaunch: async () => null,
        },
      };
      const hono = new Hono();
      mount = mountAgentOrchestration({
        app: hono, upgradeWebSocket: (() => () => new Response(null)) as never, db: fixture.db, ownerIds: [OWNER],
        getPrincipal: () => ({ userId: OWNER, source: "jwt" }), env: { MATRIX_FLAGS: "all" }, homePath: "/home/matrix",
        terminalAgents: terminalAgents as never,
      });
      const spawned = await hono.request("/api/agents/spawn", json({ name: "ux", harness: "claude", projectId: "app", clientRequestId: requestId() }));
      expect(spawned.status).toBe(200);
      const { node } = await spawned.json() as { node: { id: string } };
      const send = `/api/agents/nodes/${encodeURIComponent(node.id)}/send`;
      expect((await hono.request(send, json({ text: "status?" }))).status).toBe(200);
      expect(admitted).toEqual(["run", "send"]);

      fenced = true;
      const refused = await hono.request("/api/agents/spawn", json({ name: "ux2", harness: "claude", projectId: "app", clientRequestId: requestId() }));
      expect(refused.status).toBe(409);
      expect((await hono.request(send, json({ text: "again" }))).status).toBe(409);
      expect((await hono.request(`/api/agents/nodes/${encodeURIComponent(node.id)}/stop`, json({}))).status).toBe(409);
      expect(admitted).toEqual(["run", "send"]);
      expect(raw).toEqual([]);
    });
  });
});

describe("spawn review fixes (#4178)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let runs: Array<Parameters<SpawnRunner["run"]>[0]>;
  let discarded: Array<{ ref: TabRef; incarnation?: string }>;
  let orphans: Map<string, { ref: TabRef; incarnation?: string }>;
  let firstMessage: { sent: boolean } | "reject" | undefined;
  let duringRun: (() => Promise<void>) | null;
  let holdRun: Promise<void> | null;
  let clock: number;
  let sendFailure: Error | null;

  const incarnation = (n: number) => `ti_${String(n).padStart(32, "0")}`;
  const runner: SpawnRunner = {
    async run(input) {
      runs.push(input);
      if (holdRun) await holdRun;
      const n = runs.length;
      const ref = { workspaceId: "w1", tabId: `t${n}` };
      await duringRun?.();
      input.onStarted?.({ ref, tab: { incarnation: incarnation(n), name: input.name } });
      if (firstMessage === "reject") throw new Error("delivery crashed");
      return { ref, ...(firstMessage ? { firstMessage } : {}) };
    },
    async discard(ref, tabIncarnation) { discarded.push({ ref, ...(tabIncarnation ? { incarnation: tabIncarnation } : {}) }); },
    async findLaunch(clientRequestId) { return orphans.get(clientRequestId) ?? null; },
  };
  const start = async () => createAgentOrchestrationServices({
    db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false, now: () => new Date(clock),
    sendText: async () => { if (sendFailure) throw sendFailure; }, terminate: async () => undefined,
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  beforeEach(async () => {
    runs = [];
    discarded = [];
    orphans = new Map();
    firstMessage = undefined;
    duringRun = null;
    holdRun = null;
    sendFailure = null;
    clock = Date.parse("2026-12-08T05:00:00Z");
    fixture = await createAgentsTestDb();
    services = await start();
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  function app(options: { terminalToken?: boolean } = {}) {
    const hono = new Hono();
    if (options.terminalToken) hono.use("*", async (c, next) => { markVerifiedRuntimeBearer(c); await next(); });
    const context = createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: options.terminalToken ? "configured-owner" as never : "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === CALLER.paneId ? { workspaceId: "w0", tabId: "parent" } : undefined),
    });
    hono.route("/api/agents", createAgentsSpawnRoutes(context));
    hono.route("/api/agents", createAgentsNodeRoutes(context));
    return hono;
  }
  const loopback = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };

  // Greptile routes/spawn.ts:34: a pane that leaves `caller` out became a root "user" spawn
  // and could name any parent, escaping its own tree and the depth limit.
  it("a terminal-token request must say which pane it is: no caller is 403 and starts nothing", async () => {
    const hono = app({ terminalToken: true });
    const root = await services.spawn.spawn(OWNER, spawnInput(), { kind: "user" });
    expect((await hono.request("/api/agents/spawn", json({ name: "escape", harness: "claude", clientRequestId: requestId() }), loopback)).status).toBe(403);
    expect((await hono.request("/api/agents/spawn", json({ name: "escape", harness: "claude", parentNodeId: root.node.id, clientRequestId: requestId() }), loopback)).status).toBe(403);
    expect(runs).toHaveLength(1);
    // Nor can it type into a node or write notes as "you".
    expect((await hono.request(`/api/agents/nodes/${encodeURIComponent(root.node.id)}/send`, json({ text: "hi" }), loopback)).status).toBe(403);
    expect((await hono.request(`/api/agents/nodes/${encodeURIComponent(root.node.id)}/notes`, json({ text: "hi" }), loopback)).status).toBe(403);
    const own = await hono.request("/api/agents/spawn", json({ name: "child", harness: "claude", caller: CALLER, clientRequestId: requestId() }), loopback);
    expect(own.status).toBe(200);
    expect((await own.json() as { node: { depth: number; createdBy: string } }).node).toMatchObject({ depth: 1, createdBy: "agent" });
  });

  // Codex P1-3: the selected space is checked before a terminal starts.
  it("a space that does not exist is refused before any terminal starts, and the request id stays usable", async () => {
    const clientRequestId = requestId();
    await expect(services.spawn.spawn(OWNER, spawnInput({ clientRequestId, spaceId: "00000000-0000-4000-8000-000000000001" }), { kind: "user" }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(runs).toHaveLength(0);
    expect((await services.spawn.spawn(OWNER, spawnInput({ clientRequestId }), { kind: "user" })).replayed).toBe(false);
  });

  // Greptile spawn-service.ts:175: 32 labels of 256 characters pass the schema but not the 8 KiB event.
  it("labels too large for the node event are refused before any terminal starts", async () => {
    const labels = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, "x".repeat(256)]));
    const response = await app().request("/api/agents/spawn", json({ name: "big", harness: "claude", labels, clientRequestId: requestId() }));
    expect(response.status).toBe(400);
    await expect(services.spawn.spawn(OWNER, spawnInput({ labels }), { kind: "user" })).rejects.toMatchObject({ code: "invalid_request" });
    expect(runs).toHaveLength(0);
  });

  // Codex P1-3 / Greptile spawn-service.ts:175: the node insert fails after the terminal started.
  it("ends exactly the tab it started when the node cannot be saved", async () => {
    const spaceId = "00000000-0000-4000-8000-000000000002";
    await fixture.db.insertInto("agent_spaces").values({ id: spaceId, owner_id: OWNER, name: "space", project_id: null, revision: 1, archived_at: null, created_at: new Date(clock) } as never).execute();
    // The space goes away between the check and the insert.
    duringRun = async () => { await fixture.db.deleteFrom("agent_spaces").where("id", "=", spaceId).execute(); };
    const clientRequestId = requestId();
    await expect(services.spawn.spawn(OWNER, spawnInput({ clientRequestId, spaceId }), { kind: "user" })).rejects.toBeDefined();
    expect(discarded).toEqual([{ ref: { workspaceId: "w1", tabId: "t1" }, incarnation: incarnation(1) }]);
    expect(await fixture.db.selectFrom("agent_nodes").select("id").execute()).toHaveLength(0);
    duringRun = null;
    expect((await services.spawn.spawn(OWNER, spawnInput({ clientRequestId }), { kind: "user" })).replayed).toBe(false);
    expect(discarded).toHaveLength(1);
  });

  // Greptile spawn-service.ts:159: `firstMessage: { sent: false }` resolved and was ignored.
  it.each([["the runner reports the task was not sent", { sent: false }], ["the delivery fails", "reject" as const]])("shows the failure on the node and in the inbox when %s", async (_name, outcome) => {
    firstMessage = outcome;
    const { node } = await services.spawn.spawn(OWNER, spawnInput({ task: "fix the flaky test" }), { kind: "user" });
    await settle();
    expect(await services.spawn.get(OWNER, node.id)).toMatchObject({ agentStatus: "error", statusMessage: "First task was not delivered" });
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 50 })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "failed", title: "worker", target: { kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId } });
  });

  it("a delivered task leaves the node and the inbox alone", async () => {
    firstMessage = { sent: true };
    const { node } = await services.spawn.spawn(OWNER, spawnInput({ task: "fix the flaky test" }), { kind: "user" });
    await settle();
    expect(await services.spawn.get(OWNER, node.id)).toMatchObject({ agentStatus: null, statusMessage: null });
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 50 })).items).toHaveLength(0);
  });

  // Greptile spawn-service.ts:118 / Codex P1-3: the gateway exited between the claim and the node.
  it("a claim left by an earlier gateway is recovered on retry: its terminal is ended, then one new launch", async () => {
    const clientRequestId = requestId();
    await fixture.db.insertInto("agent_spawn_requests").values({ owner_id: OWNER, client_request_id: clientRequestId, node_id: null, created_at: new Date(clock - 60_000) }).execute();
    orphans.set(clientRequestId, { ref: { workspaceId: "w1", tabId: "orphan" }, incarnation: incarnation(99) });
    const { node, replayed } = await services.spawn.spawn(OWNER, spawnInput({ clientRequestId }), { kind: "user" });
    expect(replayed).toBe(false);
    expect(discarded).toEqual([{ ref: { workspaceId: "w1", tabId: "orphan" }, incarnation: incarnation(99) }]);
    expect(runs).toHaveLength(1);
    // The launch carries the request id, so a later recovery can find its terminal.
    expect(runs[0]!.requestId).toBe(clientRequestId);
    expect(node.labels).toEqual({});
    expect((await services.spawn.spawn(OWNER, spawnInput({ clientRequestId }), { kind: "user" })).replayed).toBe(true);
  });

  it("startup reconciles claims that never got a node", async () => {
    const clientRequestId = requestId();
    await fixture.db.insertInto("agent_spawn_requests").values({ owner_id: OWNER, client_request_id: clientRequestId, node_id: null, created_at: new Date(clock - 60_000) }).execute();
    orphans.set(clientRequestId, { ref: { workspaceId: "w1", tabId: "orphan" }, incarnation: incarnation(98) });
    await services.close();
    services = await start();
    expect(discarded).toEqual([{ ref: { workspaceId: "w1", tabId: "orphan" }, incarnation: incarnation(98) }]);
    expect(await fixture.db.selectFrom("agent_spawn_requests").select("client_request_id").execute()).toHaveLength(0);
  });

  it("a duplicate while the first is still launching is a conflict and never a second launch", async () => {
    let release!: () => void;
    holdRun = new Promise<void>((resolve) => { release = resolve; });
    const clientRequestId = requestId();
    const first = services.spawn.spawn(OWNER, spawnInput({ clientRequestId }), { kind: "user" });
    await settle();
    await expect(services.spawn.spawn(OWNER, spawnInput({ clientRequestId }), { kind: "user" })).rejects.toMatchObject({ code: "conflict" });
    release();
    expect((await first).replayed).toBe(false);
    expect(runs).toHaveLength(1);
    expect(discarded).toHaveLength(0);
  });

  // Greptile routes/nodes.ts:57: a blocked child answered 503, which reads as "retry".
  it("sending to a blocked or finished child is a 409 conflict, not 503", async () => {
    const hono = app();
    const { node } = await services.spawn.spawn(OWNER, spawnInput(), { kind: "user" });
    for (const code of ["blocked", "finished"] as const) {
      sendFailure = new TerminalAgentVerbError(code);
      const response = await hono.request(`/api/agents/nodes/${encodeURIComponent(node.id)}/send`, json({ text: "status?" }));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "conflict", reason: code });
    }
  });
});

describe("sessions review fixes (#4178)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T05:00:00Z");
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `s${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async () => undefined, terminate: async () => undefined,
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });
  const spawn = async (name: string, parentNodeId?: string) =>
    (await services.spawn.spawn(OWNER, spawnInput({ name, ...(parentNodeId ? { parentNodeId } : {}) }), { kind: "user" })).node;
  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsSessionRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER], isHuman: () => true,
    })));
    return hono;
  }

  // Greptile routes/sessions.ts:54.
  it("a whitespace-only rename is 400 invalid_request, and a padded name is trimmed", async () => {
    const node = await spawn("ux");
    const path = `/api/agents/sessions/${encodeURIComponent(node.id)}/rename`;
    const blank = await app().request(path, json({ name: "   ", baseRevision: node.revision }));
    expect(blank.status).toBe(400);
    expect(await blank.json()).toEqual({ error: "invalid_request" });
    const padded = await app().request(path, json({ name: "  ux pass  ", baseRevision: node.revision }));
    expect((await padded.json() as { node: { name: string } }).node.name).toBe("ux pass");
  });

  // Greptile sessions-service.ts:102: more than a page of sessions archived at the same instant.
  it("archived paging reaches every session that shares one archive time", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 60; i += 1) ids.push((await spawn(`s${i}`)).id);
    await fixture.db.updateTable("agent_nodes").set({ state: "finished", archived_at: new Date(clock) }).where("owner_id", "=", OWNER).execute();
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const response = await app().request(`/api/agents/sessions/archived${before ? `?before=${encodeURIComponent(before)}` : ""}`);
      expect(response.status).toBe(200);
      const body = await response.json() as { nodes: Array<{ id: string }>; nextBefore: string | null };
      seen.push(...body.nodes.map((node) => node.id));
      if (!body.nextBefore) break;
      before = body.nextBefore;
    }
    expect(seen).toHaveLength(60);
    expect(new Set(seen)).toEqual(new Set(ids));
    expect((await app().request("/api/agents/sessions/archived?before=nonsense")).status).toBe(400);
  });

  // Greptile sessions-service.ts:108: notes without a space live under `root:<ancestor>`.
  it("the sweep keeps a deleted parent while a child still reads its shared notes", async () => {
    const parent = await spawn("lead");
    const child = await spawn("worker", parent.id);
    const sibling = await spawn("worker-2", parent.id);
    await services.nodes.appendNote(OWNER, child.id, "worker", "the schema lives in db.ts");
    await services.nodes.track(OWNER, { ref: { workspaceId: parent.workspaceId, tabId: parent.tabId }, state: "finished", exitCode: 0 });
    await services.sessions.remove(OWNER, parent.id);
    clock += 61_000;
    expect(await services.sessions.sweep(OWNER)).toBe(0);
    expect((await services.nodes.notes(OWNER, child.id)).notes.map((note) => note.text)).toEqual(["the schema lives in db.ts"]);
    await services.nodes.appendNote(OWNER, sibling.id, "worker-2", "seen");
    expect((await services.nodes.notes(OWNER, child.id)).notes).toHaveLength(2);
    // Once the children are gone too, the whole tree is swept.
    for (const node of [child, sibling]) {
      await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "finished", exitCode: 0 });
      await services.sessions.remove(OWNER, node.id);
    }
    clock += 61_000;
    await services.sessions.sweep(OWNER);
    await services.sessions.sweep(OWNER);
    expect(await fixture.db.selectFrom("agent_nodes").select("id").execute()).toHaveLength(0);
  });
});

// Greptile sources/terminal-status.ts:82: the blocked update read "no approval" just before the
// approval registered, then reopened the terminal item beside the approval card.
describe("terminal status source and approval registration (#4178)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    await bootstrapAgentsDatabase(fixture.db);
  });
  afterEach(async () => { await fixture.close(); });

  it("a blocked update that races an approval registration leaves one card for the tab", async () => {
    const inbox = createInboxService({ db: fixture.db });
    const serializeTab = createTabSerializer();
    // As services.ts wires it: registration queues behind the tab's terminal-status writes.
    const approvals = serializeApprovalRegistration(createApprovalsService({ db: fixture.db, inbox, computerId: "main" }), serializeTab);
    const ref = { workspaceId: "w1", tabId: "t1" };
    let send!: (frame: TerminalEventFrame) => void;
    const hub = { subscribe: (subscriber: { send: typeof send }) => { send = subscriber.send; return { touch() {}, close() {}, markSeen: () => false }; }, tick: async () => undefined, size: () => 0, shutdown() {} };
    let checked!: () => void;
    const reachedCheck = new Promise<void>((resolve) => { checked = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const source = createTerminalStatusInboxSource({
      hub: hub as never, inbox, ownerId: OWNER, computerId: "main", serializeTab,
      hasOpenApproval: async (tab) => {
        const open = await approvals.hasOpenItemForTab(OWNER, tab);
        checked();
        await gate;
        return open;
      },
    });
    source.start();
    send({ type: "event", event: { kind: "status", ref, status: "blocked", message: "wants to push" } } as never);
    await reachedCheck;
    const registering = approvals.register(OWNER, { ...ref, title: "Claude Code" }, {
      caller: CALLER, harness: "claude", requestId: "r1", sessionGeneration: "g", actionSummary: "Bash: git push", actionDigest: "a".repeat(64), holdMs: 60_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    release();
    await registering;
    await source.close();
    const open = (await inbox.list(OWNER, { filter: "all", limit: 50 })).items.filter((item) => item.state === "open");
    expect(open.map((item) => item.kind)).toEqual(["approval"]);
    approvals.close();
  });
});
