import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@matrix-os/contracts";
import { APPROVAL_HOOK_LEASE_MS } from "@matrix-os/contracts/agents-orchestration";
import { notifyPaneResolved, requestApproval } from "../../../packages/gateway/src/agents/approval-bridge.js";
import { createApprovalsService, type ApprovalsService } from "../../../packages/gateway/src/agents/approvals-service.js";
import { bootstrapAgentsDatabase, type AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService, type InboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { bindAgentNotificationGate } from "../../../packages/gateway/src/notifications/agent-source.js";
import { AttentionPushSchema, type AttentionPush } from "../../../packages/gateway/src/notifications/copy.js";
import { createNotificationRouter } from "../../../packages/gateway/src/notifications/router.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { startAgentsStudio } from "../../../packages/gateway/src/server/agents-routes.js";
import type { TerminalWaitObserver } from "../../../packages/gateway/src/terminal-agent/agents.js";
import { createTerminalAgentServices } from "../../../packages/gateway/src/terminal-agent/services.js";
import { createAgentsTestDb, OWNER } from "./support.js";

/** Codex review round 2 on the WS-4 stack (#4181): each test reproduces one finding. */

const DIGEST = "e".repeat(64);
const INCARNATION = `ti_${"1".repeat(32)}`;
const SESSION = `matrix-w-${"6".repeat(32)}`;
/** Pane 1 and pane 3 are two live tabs; pane 2 is a tab the runtime reports no incarnation for. */
const PANE_1 = { sessionName: SESSION, paneId: "1" };
const PANE_2 = { sessionName: SESSION, paneId: "2" };
const PANE_3 = { sessionName: SESSION, paneId: "3" };
const TAB_1 = { workspaceId: "w1", tabId: "t1", incarnation: INCARNATION };
const resolveCaller = async (caller: { paneId: string }) => (caller.paneId === "1" ? TAB_1
  : caller.paneId === "2" ? { workspaceId: "w1", tabId: "t2" }
  : caller.paneId === "3" ? { workspaceId: "w1", tabId: "t3", incarnation: INCARNATION } : undefined);
const registration = (requestId: string, overrides: Record<string, unknown> = {}) => ({
  caller: PANE_1, harness: "claude" as const, requestId, sessionGeneration: "sess-1", actionSummary: "Bash: git push", actionDigest: DIGEST, ...overrides,
});
const decision = (approval: { revision: number }, clientRequestId: string) => ({
  decision: "allow_once" as const, actionDigest: DIGEST, sessionGeneration: "sess-1", revision: approval.revision, clientRequestId, device: "mac",
});
const HUMAN = { kind: "human" as const, via: "studio" as const, device: "mac" };
const PAYLOAD = { session_id: "sess-1", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "git push" } };
const TOKEN = "c".repeat(64);

function approvalRoutes(services: () => AgentOrchestrationServices): Hono {
  const app = new Hono();
  app.use("*", authMiddleware("owner-runtime-token-that-is-long", { localTerminalAgentToken: () => TOKEN }));
  app.route("/api/agents", createAgentsApprovalRoutes(createAgentsRouteContext({
    enabled: true, services: async () => services(), getPrincipal: () => ({ userId: OWNER, source: "configured-container" }), ownerIds: [OWNER],
    resolveCaller, isHuman: () => false,
  })));
  return app;
}

async function listen(app: Hono): Promise<{ gatewayUrl: string; close(): Promise<void> }> {
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return { gatewayUrl: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("round 2: approval hooks and the pane that raised them (Codex R2 P0-2)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let home: string;
  const closers: Array<() => Promise<void>> = [];
  const post = (path: string, body: unknown) => approvalRoutes(() => services).request(path, {
    method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body),
  }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
  const stateOf = async (id: string) => (await services.approvals.get(OWNER, id)).state;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
    home = await mkdtemp(join(tmpdir(), "ws4-r2-prompts-"));
  });
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await services.close();
    await fixture.close();
    await rm(home, { recursive: true, force: true });
  });

  // Fault detected: an approval bound to the placeholder incarnation "1" belongs to whichever
  // terminal later reuses the tab id.
  it("registers only for a pane whose incarnation the runtime reports", async () => {
    expect((await post("/api/agents/approvals", registration("hook-1", { caller: PANE_2 }))).status).toBe(403);
    const registered = await post("/api/agents/approvals", registration("hook-1"));
    expect(registered.status).toBe(200);
    expect((await registered.json()).approval.nodeId).toBe(`main:w1:t1:${INCARNATION}`);
  });

  // Fault detected: any hook naming the pane and its agent session cleared every pending
  // approval of that session, not the prompt that was answered.
  it("resolves only the prompt the hook names, never the session's other approvals", async () => {
    const first = (await (await post("/api/agents/approvals", registration("hook-a"))).json()).approval;
    const second = (await (await post("/api/agents/approvals", registration("hook-b", { actionSummary: "Bash: rm -rf build" }))).json()).approval;
    // No prompt named: refused at the boundary, nothing resolved.
    expect((await post("/api/agents/approvals/pane-resolved", { caller: PANE_1, sessionGeneration: "sess-1" })).status).toBe(400);
    expect(await (await post("/api/agents/approvals/pane-resolved", { caller: PANE_1, sessionGeneration: "sess-1", requests: ["0".repeat(32)] })).json()).toEqual({ resolved: 0 });
    // The public id is not the hook's secret: it is the hash every surface already sees.
    expect(first.requestId).toBe(createHash("sha256").update("matrix-approval-request-v1\0").update("hook-a").digest("hex").slice(0, 32));
    expect(await (await post("/api/agents/approvals/pane-resolved", { caller: PANE_1, sessionGeneration: "sess-1", requests: [first.requestId] })).json()).toEqual({ resolved: 1 });
    expect([await stateOf(first.id), await stateOf(second.id)]).toEqual(["resolved_elsewhere", "pending"]);
  });

  it("a later hook of the same pane resolves the prompt its pane raised; another pane's hook has nothing to name", async () => {
    const server = await listen(approvalRoutes(() => services));
    closers.push(server.close);
    const connection = { gatewayUrl: server.gatewayUrl, token: TOKEN };
    const pending = requestApproval({ connection, caller: PANE_1, harness: "claude", payload: PAYLOAD, holdMs: 20_000, retryDelayMs: 20, homePath: home });
    let approvalId = "";
    await vi.waitFor(async () => {
      const target = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items[0]?.target;
      if (target?.kind !== "approval") throw new Error("not registered yet");
      approvalId = target.approvalId;
      // The hook notes its prompt for the pane's later hooks once the registration answered.
      expect(await readdir(join(home, "system", "agent-sessions", "approval-prompts", `${SESSION}.1`))).toHaveLength(1);
    }, { timeout: 5_000, interval: 20 });
    // Pane 3 runs the same agent session id; it raised nothing, so its hooks clear nothing.
    await notifyPaneResolved({ connection, caller: PANE_3, payload: { session_id: "sess-1" }, homePath: home });
    await notifyPaneResolved({ connection, caller: PANE_1, payload: { session_id: "another-session" }, homePath: home });
    expect(await stateOf(approvalId)).toBe("pending");
    await notifyPaneResolved({ connection, caller: PANE_1, payload: { session_id: "sess-1" }, homePath: home });
    expect(await stateOf(approvalId)).toBe("resolved_elsewhere");
    expect(await pending).toBeNull();
    // The note is spent: nothing is left on disk for this pane.
    expect(await readdir(join(home, "system", "agent-sessions", "approval-prompts"))).toEqual([]);
  }, 20_000);
});

describe("round 2: a card answers only while its hook waits (Codex R2 P1-4)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let clock: number;
  let inbox: InboxService;
  let service: ApprovalsService;
  const now = () => new Date(clock);
  const hook = (requestId: string) => ({ ...TAB_1, requestId });
  const register = (requestId: string, target: ApprovalsService = service) => target.register(OWNER, { ...TAB_1, title: "Claude Code" }, registration(requestId, { holdMs: 120_000 }));
  async function elapseLeaseTime(approvalId: string, ms: number) {
    clock += ms;
    await fixture.db.updateTable("agent_approvals")
      .set({ hook_lease_until: sql<Date>`hook_lease_until - (${ms} * interval '1 millisecond')` })
      .where("id", "=", approvalId).execute();
  }

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    await bootstrapAgentsDatabase(fixture.db);
    clock = Date.now();
    inbox = createInboxService({ db: fixture.db, now });
    service = createApprovalsService({ db: fixture.db, inbox, computerId: "main", now });
  });
  afterEach(async () => {
    service.close();
    await fixture.close();
  });

  // Fault detected: the hook gave up (lost reply, killed, unreachable) and the pane prompts,
  // while the card keeps accepting a decision nobody will apply until the two-minute hold ends.
  it("refuses a decision once the hook's lease lapsed and says to answer in the pane", async () => {
    const approval = await register("lease-1");
    await elapseLeaseTime(approval.id, APPROVAL_HOOK_LEASE_MS + 1_000);
    const refused = await service.decide(OWNER, approval.id, decision(approval, "late-1"), HUMAN).then(() => null, (error: unknown) => error);
    expect(refused).toMatchObject({ code: "stale_approval", detail: { approval: { state: "expired", decision: null } } });
    expect((await service.get(OWNER, approval.id)).state).toBe("expired");
    expect((await inbox.list(OWNER, { filter: "all", limit: 10 })).items).toMatchObject([{ title: "Answer in the pane" }]);
  });

  it("keeps the card answerable while the hook polls, and a retried registration renews it", async () => {
    const approval = await register("lease-2");
    clock += APPROVAL_HOOK_LEASE_MS - 5_000;
    expect(await service.await(OWNER, approval.id, hook("lease-2"), 0)).toMatchObject({ state: "pending" });
    clock += APPROVAL_HOOK_LEASE_MS - 5_000;
    // The reply to the first registration was lost: the same request id again is the same card, alive.
    expect((await register("lease-2")).id).toBe(approval.id);
    clock += APPROVAL_HOOK_LEASE_MS - 5_000;
    expect((await service.decide(OWNER, approval.id, decision(approval, "in-time-1"), HUMAN)).approval.state).toBe("decided");
  });

  it("stops answering a few seconds after the hook hangs up mid-poll", async () => {
    const approval = await register("lease-3");
    const hungUp = new AbortController();
    const poll = service.await(OWNER, approval.id, hook("lease-3"), 30_000, hungUp.signal);
    await vi.waitFor(() => expect(service.stats().heldAwaits).toBe(1));
    hungUp.abort();
    expect(await poll).toMatchObject({ state: "pending" });
    await elapseLeaseTime(approval.id, 6_000);
    await expect(service.decide(OWNER, approval.id, decision(approval, "late-3"), HUMAN)).rejects.toMatchObject({ code: "stale_approval" });
  });

  it("rejects an overlapping poll and lets the retry renew the lease after the original disconnects", async () => {
    const approval = await register("overlapping-polls");
    const old = new AbortController();
    const replacement = new AbortController();
    const first = service.await(OWNER, approval.id, hook("overlapping-polls"), 30_000, old.signal);
    let second: typeof first | undefined;
    try {
      await vi.waitFor(() => expect(service.stats().waiterEntries).toBe(1));
      await expect(service.await(OWNER, approval.id, hook("overlapping-polls"), 0)).rejects.toMatchObject({ code: "rate_limited" });
      expect(service.stats().heldAwaits).toBe(1);
      old.abort();
      await first;
      second = service.await(OWNER, approval.id, hook("overlapping-polls"), 30_000, replacement.signal);
      await vi.waitFor(() => expect(service.stats().waiterEntries).toBe(1));
      clock += 6_000;
      await expect(service.decide(OWNER, approval.id, decision(approval, "replacement-answer"), HUMAN))
        .resolves.toMatchObject({ approval: { state: "decided" } });
      await expect(second).resolves.toMatchObject({ state: "decided" });
    } finally {
      old.abort();
      replacement.abort();
      await Promise.allSettled(second ? [first, second] : [first]);
    }
  });

  it("the sweep turns a card whose hook is gone into 'Answer in the pane' without waiting for the hold", async () => {
    const approval = await register("lease-4");
    expect(await service.sweep(OWNER)).toBe(0);
    clock += APPROVAL_HOOK_LEASE_MS + 1_000;
    expect(await service.sweep(OWNER)).toBe(1);
    expect((await service.get(OWNER, approval.id)).state).toBe("expired");
    // The hook, had it only been slow, is told to let the pane prompt.
    expect(await service.await(OWNER, approval.id, hook("lease-4"), 0)).toMatchObject({ state: "expired", holdExpired: true });
  });

  /** Runs `between` right after the first `executeTakeFirst` of the armed kind returns: what that read saw is then stale. */
  function staleAfter(kind: "selectFrom" | "updateTable", between: () => Promise<unknown>): Kysely<AgentsDatabase> {
    let armed = true;
    const wrap = <T extends object>(builder: T): T => new Proxy(builder, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const result = (value as (...inner: unknown[]) => unknown).apply(target, args);
          if (property === "executeTakeFirst") return (result as Promise<unknown>).then(async (row) => { await between(); return row; });
          return typeof result === "object" && result !== null && !(result instanceof Promise) ? wrap(result) : result;
        };
      },
    });
    return new Proxy(fixture.db, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const result = (value as (...inner: unknown[]) => unknown).apply(target, args);
          if (property !== kind || !armed) return result;
          armed = false;
          return wrap(result as object);
        };
      },
    });
  }

  // Fault detected: a decision that commits between the poll's read and its waiter woke nobody,
  // so the hook learned of it only when the poll timed out.
  it.each(["selectFrom", "updateTable"] as const)("hands over a decision that landed while the poll was being set up (after its %s)", async (kind) => {
    const approval = await register(`race-${kind}`);
    const racing = createApprovalsService({
      db: staleAfter(kind, () => service.decide(OWNER, approval.id, decision(approval, `race-${kind}`), HUMAN)), inbox, computerId: "main", now,
    });
    try {
      const started = Date.now();
      const answer = await racing.await(OWNER, approval.id, hook(`race-${kind}`), 5_000);
      expect(answer).toMatchObject({ state: "decided", decision: "allow_once" });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(racing.stats()).toEqual({ heldAwaits: 0, waiterEntries: 0 });
    } finally {
      racing.close();
    }
  }, 15_000);
});

describe("round 2: the bridge reconciles a registration whose reply was lost (Codex R2 P1-4)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let close: () => Promise<void>;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
  });
  afterEach(async () => {
    await close();
    await services.close();
    await fixture.close();
  });

  // Fault detected: the registration committed, its reply was lost, and the outage outlasted the
  // two-second retry window: the hook let the pane prompt while its card stayed answerable.
  it("keeps registering the same request id through the outage and then follows its card", async () => {
    let mode: "commit-then-drop" | "drop" | "pass" = "commit-then-drop";
    const registrations: string[] = [];
    const app = new Hono();
    app.use("/api/agents/approvals", async (c, next) => {
      if (c.req.method !== "POST" || mode === "pass") return next();
      registrations.push((await c.req.raw.clone().json() as { requestId: string }).requestId);
      if (mode === "commit-then-drop") {
        await next();
        mode = "drop";
      }
      (c.env as { incoming: IncomingMessage }).incoming.socket.destroy();
      return new Promise<Response>(() => undefined);
    });
    app.route("/", approvalRoutes(() => services));
    const server = await listen(app);
    close = server.close;
    const outageEnds = setTimeout(() => { mode = "pass"; }, 3_000);
    try {
      const pending = requestApproval({ connection: { gatewayUrl: server.gatewayUrl, token: TOKEN }, caller: PANE_1, harness: "claude", payload: PAYLOAD, holdMs: 30_000, retryDelayMs: 100 });
      let outcome: unknown = "waiting";
      pending.then((value) => { outcome = value; }, (error: unknown) => { outcome = error; });
      await vi.waitFor(() => expect(mode).toBe("pass"), { timeout: 5_000, interval: 50 });
      expect(outcome).toBe("waiting");
      const [item] = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
      if (item?.target.kind !== "approval") throw new Error("the lost registration left no card");
      const approval = await services.approvals.get(OWNER, item.target.approvalId);
      await services.approvals.decide(OWNER, approval.id, { ...decision(approval, "after-outage-1"), actionDigest: approval.actionDigest }, HUMAN);
      expect(await pending).toBe("allow_once");
      expect(new Set(registrations).size).toBe(1);
      expect(registrations.length).toBeGreaterThan(1);
      expect((await services.approvals.get(OWNER, approval.id)).state).toBe("applied");
    } finally {
      clearTimeout(outageEnds);
    }
  }, 20_000);
});

describe("round 2: a launch is found by its request id without any label (Codex R2 P1-3)", () => {
  const workspaceId = `tws_${"0".repeat(32)}`;
  const roots: string[] = [];
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  /** A runtime that honours the requested tab id, as the real one does (CreateTab is idempotent on it). */
  function fakeRuntime() {
    const tabs = new Map<string, { id: string; status: "running" | "exited"; incarnation: string }>();
    const requested: Array<string | undefined> = [];
    let made = 0;
    const view = (tab: { id: string; status: string; incarnation: string }) => ({
      id: tab.id, workspaceId, name: "t", cwd: "", status: tab.status, revision: 1, order: 0, accessScope: "owner", incarnation: tab.incarnation,
      createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
    });
    return {
      tabs, requested,
      runtime: {
        listWorkspaces: async () => [{
          id: workspaceId, scope: "project", projectId: "app", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
          createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z", tabs: [...tabs.values()].map(view),
        }],
        getSnapshot: async () => undefined,
        listAgentStatuses: async () => [],
        ensureWorkspace: async () => ({ id: workspaceId }),
        createTab: async (_workspace: string, input: { tabId?: string }) => {
          requested.push(input.tabId);
          made += 1;
          const id = input.tabId ?? `tt_${String(made).padStart(32, "f")}`;
          const tab = tabs.get(id) ?? { id, status: "running" as const, incarnation: `ti_${String(made).padStart(32, "0")}` };
          tabs.set(id, tab);
          return view(tab);
        },
        terminateTab: async (ref: { tabId: string }) => { tabs.get(ref.tabId)!.status = "exited"; },
      },
    };
  }
  async function terminalServices(runtime: unknown) {
    const home = await mkdtemp(join(tmpdir(), "matrix-ws4-r2-launch-"));
    roots.push(home);
    const admit = async (_owner: string, _target: string | undefined, _kind: string, operation: () => Promise<unknown>) => operation();
    const built = createTerminalAgentServices({ runtime: runtime as never, homePath: home, terminalOwnerIds: [OWNER], projectAdmission: { withWorkspace: admit, withProject: admit } as never });
    closers.push(() => built.close());
    return built;
  }
  const fullLabels = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`label${index}`, "x"]));

  // Fault detected: with every label slot used the marker was dropped, and it was written only
  // after the tab existed, so a crash in between left a running tab no retry could find.
  it("creates the tab under an id derived from the request, so a restart finds it with no label and no record", async () => {
    const { runtime, requested, tabs } = fakeRuntime();
    const first = await terminalServices(runtime);
    const { ref } = await first.admitted.run({ projectId: "app", name: "worker", cwd: "", argv: ["claude"], noParent: true, labels: fullLabels, requestId: "req-launch-0001" });
    expect(requested).toEqual([ref.tabId]);
    expect(ref.tabId).toMatch(/^tt_[0-9a-f]{32}$/);
    // A gateway that restarted before any label or record was written (a fresh home has neither).
    const restarted = await terminalServices(runtime);
    expect(await restarted.admitted.findLaunch("req-launch-0001")).toEqual({ ref, incarnation: tabs.get(ref.tabId)!.incarnation });
    expect(await restarted.admitted.findLaunch("req-launch-0002")).toBeNull();
  });

  it("launches again under a fresh id after the earlier tab was ended, and finds only the live one", async () => {
    const { runtime, tabs } = fakeRuntime();
    const built = await terminalServices(runtime);
    const input = { projectId: "app", name: "worker", cwd: "", argv: ["claude"], noParent: true, requestId: "req-launch-0003" };
    const first = await built.admitted.run(input);
    const found = await built.admitted.findLaunch("req-launch-0003");
    await built.admitted.discard(found!.ref, found!.incarnation);
    expect(await built.admitted.findLaunch("req-launch-0003")).toBeNull();
    const second = await built.admitted.run(input);
    expect(second.ref.tabId).not.toBe(first.ref.tabId);
    expect(tabs.get(second.ref.tabId)!.status).toBe("running");
    expect((await built.admitted.findLaunch("req-launch-0003"))!.ref).toEqual(second.ref);
  });
});

describe("round 2: rollback stops WS-4's background work (Codex R2 P1-10)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  beforeEach(async () => { fixture = await createAgentsTestDb(); });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fixture.close();
  });

  // Fault detected: with the flag turned off, real `wait-children` calls kept writing wait-graph
  // edges through the services that were already running.
  it("the terminal wait observer registers nothing once the gate is off", async () => {
    const gate = { on: true };
    let observer: TerminalWaitObserver | null = null;
    const app = new Hono();
    const handle = await startAgentsStudio({
      app, upgradeWebSocket: (() => () => new Response(null)) as never, kysely: fixture.db, ownerIds: [OWNER],
      requirePrincipal: () => ({ userId: OWNER, source: "jwt" }), homePath: "", env: {},
      terminalAgents: {
        events: undefined, verbs: {}, status: { get: async () => undefined }, setOrchestration: () => undefined,
        agents: { observeWaits: (next: TerminalWaitObserver) => { observer = next; return () => { observer = null; }; }, resolveCallerTab: async () => undefined },
      },
      ports: {
        get: (port: { id: string }) => (port.id === "public-api.featureGate" ? { isEnabled: async () => gate.on } : null),
        provide: () => undefined, clear: () => undefined,
      },
    } as never);
    try {
      expect((await app.request("/api/agents/inbox/counts")).status).toBe(200);
      const edges = async () => (await app.request("/api/agents/wait-graph")).json() as Promise<{ edges: unknown[] }>;
      const parent = { workspaceId: "w1", tabId: "lead" };
      const children = [{ workspaceId: "w1", tabId: "helper" }];
      const release = await observer!(parent, children);
      expect((await edges()).edges).toHaveLength(1);
      await release();
      // Rollback. Background paths may reuse the gate's last answer for a few seconds, no longer.
      gate.on = false;
      const later = Date.now() + 6_000;
      vi.spyOn(Date, "now").mockImplementation(() => later);
      const afterRollback = await observer!(parent, children);
      gate.on = true;
      vi.spyOn(Date, "now").mockImplementation(() => later + 6_000);
      expect((await edges()).edges).toHaveLength(0);
      await afterRollback();
    } finally {
      await handle.close?.();
    }
  });

  // Fault detected: approvals, decisions and stalls already in the inbox kept entering the
  // notification ledger and going out as pushes after the flag was turned off.
  it("the notification router enqueues and pushes no agent item while the gate is off or unbound", async () => {
    const services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
    const db = fixture.db as unknown as Kysely<NotificationDatabase>;
    await bootstrapNotificationDatabase(db);
    const sent: AttentionPush[] = [];
    const router = createNotificationRouter({
      db, ownerId: OWNER,
      preferences: async () => ({ ...DEFAULT_NOTIFICATION_PREFERENCES, phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: "always" } }),
      transport: { send: async (push: AttentionPush) => { sent.push(AttentionPushSchema.parse(push)); } },
    });
    const ledger = async () => (await db.selectFrom("notification_events").select("id").where("source", "=", "agents" as never).execute()).length;
    try {
      await services.approvals.register(OWNER, { ...TAB_1, title: "Claude Code" }, registration(`push-${randomUUID()}`));
      // Nothing bound the WS-4 gate (it never started here): fail closed.
      await router.tick();
      const gate = { on: false };
      const unbind = bindAgentNotificationGate(async () => gate.on);
      await router.tick();
      expect([sent.length, await ledger()]).toEqual([0, 0]);
      gate.on = true;
      await router.tick();
      await router.tick();
      expect([sent.length, await ledger()]).toEqual([1, 1]);
      unbind();
    } finally {
      await router.close();
      await services.close();
    }
  });
});
