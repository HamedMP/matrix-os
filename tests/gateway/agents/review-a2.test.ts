import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES, NotificationClientFrameSchema, NotificationServerFrameSchema,
} from "@matrix-os/contracts";
import { AGENTS_STREAM_PATH, approvalLineCount, type RegisterApprovalRequest } from "@matrix-os/contracts/agents-orchestration";
import { claudePermissionOutput, describePermissionRequest, notifyPaneResolved, requestApproval } from "../../../packages/gateway/src/agents/approval-bridge.js";
import { createAgentApprovalsPort, gateAgentApprovalsPort } from "../../../packages/gateway/src/agents/approvals/push-port.js";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { registerAgentsStreamWebSocket } from "../../../packages/gateway/src/agents/routes/stream-ws.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { NotificationPresenceRegistry } from "../../../packages/gateway/src/notifications/presence-registry.js";
import { createNotificationRouter } from "../../../packages/gateway/src/notifications/router.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import {
  DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY, JWT_CLAIMS_CONTEXT_KEY, VERIFIED_RUNTIME_BEARER_CONTEXT_KEY, type RequestPrincipal,
} from "../../../packages/gateway/src/request-principal.js";
import { isHumanCaller } from "../../../packages/gateway/src/server/agents-routes.js";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { createAgentsTestDb, OWNER, withVerifiedApprovalHooks } from "./support.js";

const DIGEST = "c".repeat(64);
const SESSION = `matrix-w-${"4".repeat(32)}`;
const CALLER_A = { sessionName: SESSION, paneId: "1" };
const CALLER_B = { sessionName: SESSION, paneId: "2" };
const INCARNATION_1 = `ti_${"a".repeat(32)}`;
const INCARNATION_2 = `ti_${"b".repeat(32)}`;

function registration(overrides: Partial<RegisterApprovalRequest> = {}): RegisterApprovalRequest {
  return { caller: CALLER_A, harness: "claude", requestId: "hook-secret-1", sessionGeneration: "gen-1", actionSummary: "Bash: git push", actionDigest: DIGEST, ...overrides };
}

// Fault detected (Codex P0-1): a CLI device-flow credential, a local terminal token or a
// delegated run bearer is taken for a person and may decide an approval or a decision gate.
describe("human-only authorization (APR-6)", () => {
  function context(input: { values?: Record<string, unknown>; headers?: Record<string, string>; remoteAddress?: string }): Context {
    return {
      get: (key: string) => input.values?.[key],
      req: { header: (name: string) => input.headers?.[name.toLowerCase()] },
      env: { incoming: { socket: { remoteAddress: input.remoteAddress ?? "203.0.113.9" } } },
    } as unknown as Context;
  }
  const as = (source: RequestPrincipal["source"]) => () => ({ userId: OWNER, source });
  const production = { NODE_ENV: "production" };

  it("refuses a CLI device-flow JWT and a JWT with no recorded provenance", () => {
    const device = context({ values: { [JWT_CLAIMS_CONTEXT_KEY]: { sub: OWNER, session_provenance: "clerk-device" } } });
    expect(isHumanCaller(device, as("jwt"), production)).toBe(false);
    const legacy = context({ values: { [JWT_CLAIMS_CONTEXT_KEY]: { sub: OWNER } } });
    expect(isHumanCaller(legacy, as("jwt"), production)).toBe(false);
    // A browser label alone is not the server-issued human proof.
    const labelled = context({ values: { [JWT_CLAIMS_CONTEXT_KEY]: { sub: OWNER, session_provenance: "clerk-browser" } } });
    expect(isHumanCaller(labelled, as("jwt"), production)).toBe(false);
  });

  it("accepts a verified browser session", () => {
    const browser = context({ values: { [JWT_CLAIMS_CONTEXT_KEY]: { sub: OWNER, session_provenance: "clerk-browser", verified_human_browser: true } } });
    expect(isHumanCaller(browser, as("jwt"), production)).toBe(true);
    // The platform proxy verified a browser cookie session and forwarded the owner.
    expect(isHumanCaller(context({}), as("platform-verified"), production)).toBe(true);
  });

  it("refuses a bearer credential the platform proxied (CLI or device token), a delegated run and this machine's terminals", () => {
    const proxiedBearer = context({ headers: { "x-matrix-native-app-session": "1" } });
    expect(isHumanCaller(proxiedBearer, as("platform-verified"), production)).toBe(false);
    const delegated = context({ values: { [DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY]: true } });
    expect(isHumanCaller(delegated, as("platform-verified"), production)).toBe(false);
    const terminal = context({ values: { [VERIFIED_RUNTIME_BEARER_CONTEXT_KEY]: true }, remoteAddress: "127.0.0.1" });
    expect(isHumanCaller(terminal, as("configured-container"), production)).toBe(false);
    expect(isHumanCaller(context({}), as("configured-container"), production)).toBe(false);
    expect(isHumanCaller(context({}), as("dev-default"), production)).toBe(false);
    expect(isHumanCaller(context({}), as("dev-default"), { NODE_ENV: "development" })).toBe(true);
  });
});

describe("approval review findings", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  let incarnation: string;
  let analytics: Array<[string, Record<string, unknown>]>;

  function app() {
    const hono = new Hono();
    hono.use("/api/agents/approvals/*", withVerifiedApprovalHooks);
    hono.route("/api/agents", createAgentsApprovalRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "configured-container" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === "1" ? { workspaceId: "w1", tabId: "ta", incarnation }
        : caller.paneId === "2" ? { workspaceId: "w1", tabId: "tb", incarnation: INCARNATION_1 } : undefined),
      isHuman: () => true,
    })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const awaitAs = (id: string, caller: typeof CALLER_A, requestId: string | null) => app().request(
    `/api/agents/approvals/${id}/await?sessionName=${caller.sessionName}&paneId=${caller.paneId}&timeoutMs=0${requestId === null ? "" : `&requestId=${requestId}`}`);
  const openItems = async () => (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T05:00:00Z");
    incarnation = INCARNATION_1;
    analytics = [];
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false,
      analytics: (event, properties) => { analytics.push([event, properties]); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  // Fault detected (Codex P0-2): any pane holding the shared terminal token names another
  // pane and reads, applies or clears that pane's approval.
  it("binds await, applied and pane-resolved to the hook that raised the approval and to the tab's incarnation", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration())).json();
    // The hook's request id is its capability: it never leaves the gateway.
    expect(approval.requestId).not.toBe("hook-secret-1");
    expect(JSON.stringify(await openItems())).not.toContain("hook-secret-1");
    expect(approval.nodeId).toBe(`main:w1:ta:${INCARNATION_1}`);

    expect((await awaitAs(approval.id, CALLER_A, null)).status).toBe(400);
    expect((await awaitAs(approval.id, CALLER_A, "guessed")).status).toBe(403);
    expect((await awaitAs(approval.id, CALLER_B, "hook-secret-1")).status).toBe(403);
    expect((await post(`/api/agents/approvals/${approval.id}/applied`, { caller: CALLER_A, requestId: "guessed", revision: 1 })).status).toBe(403);
    expect((await post(`/api/agents/approvals/${approval.id}/applied`, { caller: CALLER_A, revision: 1 })).status).toBe(400);
    // Another agent session in the same tab is not the pane that was asked.
    const requests = [approval.requestId];
    expect(await (await post("/api/agents/approvals/pane-resolved", { caller: CALLER_A, sessionGeneration: "another-session", requests })).json()).toEqual({ resolved: 0 });
    expect((await post("/api/agents/approvals/pane-resolved", { caller: CALLER_A, requests })).status).toBe(400);

    // The tab id was reused by a new terminal: the runtime reports another incarnation.
    incarnation = INCARNATION_2;
    expect((await awaitAs(approval.id, CALLER_A, "hook-secret-1")).status).toBe(403);
    expect(await (await post("/api/agents/approvals/pane-resolved", { caller: CALLER_A, sessionGeneration: "gen-1", requests })).json()).toEqual({ resolved: 0 });
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("pending");

    incarnation = INCARNATION_1;
    const mine = await awaitAs(approval.id, CALLER_A, "hook-secret-1");
    expect(mine.status).toBe(200);
    expect(await mine.json()).toMatchObject({ state: "pending", holdExpired: false });
    expect(await (await post("/api/agents/approvals/pane-resolved", { caller: CALLER_A, sessionGeneration: "gen-1", requests })).json()).toEqual({ resolved: 1 });
  });

  // Fault detected (Codex P1-2, Greptile 4177 approvals-service.ts:304): the "Answer in the
  // pane" item stays open after the person answered there.
  it("clears the expired 'Answer in the pane' item when the pane answers, without reopening the approval", async () => {
    const { approval } = await (await post("/api/agents/approvals", registration({ holdMs: 5_000 }))).json();
    clock += 6_000;
    expect(await (await awaitAs(approval.id, CALLER_A, "hook-secret-1")).json()).toMatchObject({ state: "expired", holdExpired: true });
    expect(await openItems()).toMatchObject([{ title: "Answer in the pane" }]);
    expect(await services.approvals.hasOpenItemForTab(OWNER, { workspaceId: "w1", tabId: "ta" })).toBe(true);

    expect(await (await post("/api/agents/approvals/pane-resolved", { caller: CALLER_A, sessionGeneration: "gen-1", requests: [approval.requestId] })).json()).toEqual({ resolved: 1 });
    expect(await openItems()).toHaveLength(0);
    expect(await services.approvals.hasOpenItemForTab(OWNER, { workspaceId: "w1", tabId: "ta" })).toBe(false);
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("expired");
  });

  // Fault detected (Greptile 4192 approvals-service.ts:159 and :344): an unanswered approval
  // counts as applied, and a hold that expires on a bridge poll is never counted.
  it("counts applied only when the decision is applied, and each expiry once whichever path expires it", async () => {
    const hook = { workspaceId: "w1", tabId: "ta", incarnation: INCARNATION_1, requestId: "hook-secret-1" };
    const first = await services.approvals.register(OWNER, { ...hook, title: "Claude Code" }, registration());
    expect(analytics).toEqual([]);
    const decided = await services.approvals.decide(OWNER, first.id, { decision: "allow_once", actionDigest: DIGEST, sessionGeneration: "gen-1", revision: 1, clientRequestId: "client-a2-1", device: "mac" }, { kind: "human", via: "studio", device: "mac" });
    expect(analytics).toEqual([]);
    await services.approvals.applied(OWNER, first.id, hook, decided.approval.revision);
    await services.approvals.applied(OWNER, first.id, hook, decided.approval.revision);
    expect(analytics).toEqual([["agents_approval_decided", { harness: "claude", outcome: "applied" }]]);

    analytics.length = 0;
    const second = await services.approvals.register(OWNER, { ...hook, requestId: "hook-secret-2", title: "Claude Code" }, registration({ requestId: "hook-secret-2", holdMs: 5_000 }));
    clock += 6_000;
    await services.approvals.await(OWNER, second.id, { ...hook, requestId: "hook-secret-2" }, 0);
    await services.approvals.sweep(OWNER);
    expect(analytics).toEqual([["agents_approval_decided", { harness: "claude", outcome: "expired" }]]);
  });

  // Fault detected (Greptile 4177 approvals-service.ts:188): a poll that timed out leaves an
  // empty waiter set behind for every approval.
  it("leaves no waiter entry behind after a poll times out", async () => {
    const hook = { workspaceId: "w1", tabId: "ta", incarnation: INCARNATION_1, requestId: "hook-secret-1" };
    const approval = await services.approvals.register(OWNER, { ...hook, title: "Claude Code" }, registration());
    // The test clock is frozen, so the hold never passes; the poll itself runs on a real 5 ms timer.
    expect(await services.approvals.await(OWNER, approval.id, hook, 5)).toMatchObject({ state: "pending" });
    expect(services.approvals.stats()).toEqual({ heldAwaits: 0, waiterEntries: 0 });
  });

  // Fault detected (Greptile 4177 approvals/push-port.ts:62): a 300-line edit reports one line,
  // so a push offers an inline answer for it.
  it("reports the real size of the action to push consumers", async () => {
    const content = Array.from({ length: 300 }, (_, index) => `line ${index}`).join("\n");
    const described = describePermissionRequest({ session_id: "gen-1", tool_name: "Write", tool_input: { file_path: "/home/matrix/app/src/big.ts", content } });
    expect(approvalLineCount(described.summary)).toBe(300);
    const approval = await services.approvals.register(OWNER, { workspaceId: "w1", tabId: "ta", title: "Claude Code" },
      registration({ actionSummary: described.summary, actionDigest: described.digest }));
    const port = createAgentApprovalsPort({ approvals: services.approvals, decisions: services.approvalDecisions, ownerId: OWNER, now: () => clock });
    expect((await port.approvalForPush!({ approvalId: approval.id }))!.diffLines).toBe(300);
    const small = await services.approvals.register(OWNER, { workspaceId: "w1", tabId: "ta", title: "Claude Code" }, registration({ requestId: "hook-secret-2" }));
    expect((await port.approvalForPush!({ approvalId: small.id }))!.diffLines).toBe(1);
  });

  // Fault detected (Codex P1-11): with the flag off, an outstanding push action still decides.
  it("refuses port calls while the gate is off", async () => {
    const approval = await services.approvals.register(OWNER, { workspaceId: "w1", tabId: "ta", title: "Claude Code" }, registration());
    let enabled = false;
    const port = gateAgentApprovalsPort(createAgentApprovalsPort({ approvals: services.approvals, decisions: services.approvalDecisions, ownerId: OWNER, now: () => clock }), async () => enabled);
    const input = { approvalId: approval.id, revision: 1, decision: "allow_once" as const, actionDigest: DIGEST, sessionGeneration: "gen-1", clientRequestId: "push-a2-1", actor: { kind: "human" as const, via: "mobile_action" as const } };
    await expect(port.decide(input)).rejects.toMatchObject({ code: "unavailable" });
    expect(await port.approvalForPush!({ approvalId: approval.id })).toBeNull();
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("pending");
    enabled = true;
    expect((await port.approvalForPush!({ approvalId: approval.id }))!.humanDecidable).toBe(true);
    expect((await port.decide(input)).replayed).toBe(false);
  });

  // Fault detected (Codex P1-11): a socket opened while the flag was on keeps receiving events.
  it("closes an open stream when the gate turns off", async () => {
    let enabled = true;
    type Events = { onOpen(event: unknown, ws: unknown): void; onMessage(event: { data: unknown }, ws: unknown): Promise<void>; onClose(): void };
    let factory!: (c: unknown) => Events;
    registerAgentsStreamWebSocket({
      app: new Hono(), gateCheckMs: 10,
      context: createAgentsRouteContext({ enabled: async () => enabled, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] }),
      upgradeWebSocket: ((create: (c: unknown) => Events) => { factory = create; return () => new Response(null); }) as never,
    });
    expect(AGENTS_STREAM_PATH).toBe("/ws/agents/stream");
    const ws = { frames: [] as Array<Record<string, unknown>>, closed: null as number | null, raw: { bufferedAmount: 0 },
      send(text: string) { this.frames.push(JSON.parse(text)); }, close(code: number) { this.closed = code; } };
    const events = factory({ req: { query: () => undefined } });
    events.onOpen({}, ws);
    await events.onMessage({ data: JSON.stringify({ type: "ping" }) }, ws);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ws.closed).toBeNull();
    enabled = false;
    await vi.waitFor(() => expect(ws.closed).toBe(1008), { timeout: 2_000 });
    expect(ws.frames.at(-1)).toEqual({ type: "error", code: "unavailable" });
    const before = ws.frames.length;
    await services.inbox.upsert(OWNER, { source: "terminal", sourceRef: "w1:late", kind: "question", title: "late", preview: "x", target: { kind: "terminal", workspaceId: "w1", tabId: "late" } });
    await services.stream.settled(OWNER);
    expect(ws.frames).toHaveLength(before);
    events.onClose();
  });
});

// Fault detected (Greptile 4177 approval-bridge.ts:124): "Approve for this chat" saves an
// allow rule into user or project settings, or switches the permission mode.
describe("claude permission output", () => {
  it("keeps 'Approve for this chat' inside the session", () => {
    const payload = { permission_suggestions: [
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "userSettings" },
      { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "projectSettings" },
      { type: "setMode", mode: "bypassPermissions", destination: "session" },
      { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "deny", destination: "session" },
      "addRules", null,
    ] };
    const decision = JSON.parse(claudePermissionOutput("allow_session", payload)).hookSpecificOutput.decision;
    expect(decision).toEqual({ behavior: "allow", updatedPermissions: [
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "session" },
      { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" },
    ] });
    expect(JSON.parse(claudePermissionOutput("allow_once", payload)).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
  });
});

// Fault detected (Codex P1-1): a gateway restart during the hold fails one poll, the hook
// exits to the pane prompt and the card stays approvable with nobody listening.
describe("approval bridge across a gateway restart", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let close: () => Promise<void>;
  let gatewayUrl: string;
  let token: string;
  let failures: { register: number; await: number; applied: number };
  let registerBodies: Array<{ requestId: string }>;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
    token = "a".repeat(64);
    failures = { register: 0, await: 0, applied: 0 };
    registerBodies = [];
    const app = new Hono();
    app.use("*", authMiddleware("owner-runtime-token-that-is-long", { localTerminalAgentToken: () => token }));
    app.use("*", async (c, next) => {
      const path = new URL(c.req.url).pathname;
      const kind = path === "/api/agents/approvals" ? "register" : path.endsWith("/await") ? "await" : path.endsWith("/applied") ? "applied" : null;
      if (kind === "register") registerBodies.push(await c.req.raw.clone().json() as { requestId: string });
      if (kind && failures[kind] > 0) {
        failures[kind] -= 1;
        // The restarted gateway wrote a fresh local token.
        if (kind === "await") token = "b".repeat(64);
        return c.json({ error: "unavailable" }, 503);
      }
      return next();
    });
    app.route("/api/agents", createAgentsApprovalRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "configured-container" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === CALLER_A.paneId ? { workspaceId: "w1", tabId: "t1", incarnation: INCARNATION_1 } : undefined),
      isHuman: () => false,
    })));
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    gatewayUrl = `http://127.0.0.1:${address.port}`;
    close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  });
  afterEach(async () => {
    await close();
    await services.close();
    await fixture.close();
  });

  const payload = { session_id: "sess-a2", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "git push origin main" } };
  async function pendingApproval() {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const target = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items[0]?.target;
      if (target?.kind === "approval") return services.approvals.get(OWNER, target.approvalId);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("approval never registered");
  }

  it("keeps waiting through failed polls with a refreshed token, and applies the answer once", async () => {
    failures = { register: 0, await: 2, applied: 1 };
    const pending = requestApproval({ connection: async () => ({ gatewayUrl, token }), caller: CALLER_A, harness: "claude", payload, holdMs: 20_000, retryDelayMs: 20 });
    const approval = await pendingApproval();
    await services.approvals.decide(OWNER, approval.id, {
      decision: "allow_once", actionDigest: approval.actionDigest, sessionGeneration: approval.sessionGeneration,
      revision: approval.revision, clientRequestId: "bridge-a2-1", device: "iphone",
    }, { kind: "human", via: "mobile_action", device: "iphone" });
    expect(await pending).toBe("allow_once");
    expect(failures).toEqual({ register: 0, await: 0, applied: 0 });
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("applied");
  }, 20_000);

  it("retries a registration that hit the restart with the same request identity", async () => {
    // The first attempt reaches the gateway while its token is being replaced.
    const stale = "9".repeat(64);
    let reads = 0;
    const pending = requestApproval({
      connection: async () => ({ gatewayUrl, token: (reads += 1) === 1 ? stale : token }),
      caller: CALLER_A, harness: "claude", payload, holdMs: 5_000, retryDelayMs: 20,
    });
    const approval = await pendingApproval();
    await services.approvals.decide(OWNER, approval.id, {
      decision: "deny", actionDigest: approval.actionDigest, sessionGeneration: approval.sessionGeneration,
      revision: approval.revision, clientRequestId: "bridge-a2-2", device: "mac",
    }, { kind: "human", via: "studio", device: "mac" });
    expect(await pending).toBe("deny");
    expect(reads).toBeGreaterThan(1);
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);
    expect(new Set(registerBodies.map((body) => body.requestId)).size).toBe(1);
  }, 20_000);

  it("falls back to the pane at once when the gateway says agents are off", async () => {
    failures = { register: 5, await: 0, applied: 0 };
    const started = Date.now();
    await expect(requestApproval({ connection: async () => ({ gatewayUrl, token }), caller: CALLER_A, harness: "claude", payload, holdMs: 20_000, retryDelayMs: 20 }))
      .rejects.toThrow("gateway 503");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(failures.register).toBe(4);
  });

  it("tells the gateway which session's pane moved on", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "ws4-a2-prompts-"));
    try {
      const pending = requestApproval({ connection: async () => ({ gatewayUrl, token }), caller: CALLER_A, harness: "claude", payload, holdMs: 20_000, retryDelayMs: 20, homePath });
      const approval = await pendingApproval();
      // The hook notes its prompt once the registration answered; the pane's later hooks read that note.
      await vi.waitFor(async () => expect(await readdir(join(homePath, "system", "agent-sessions", "approval-prompts"))).toHaveLength(1), { timeout: 5_000, interval: 20 });
      await notifyPaneResolved({ connection: { gatewayUrl, token }, caller: CALLER_A, payload: { session_id: "some-other-session" }, homePath });
      expect((await services.approvals.get(OWNER, approval.id)).state).toBe("pending");
      await notifyPaneResolved({ connection: { gatewayUrl, token }, caller: CALLER_A, payload: { session_id: "sess-a2" }, homePath });
      expect(await pending).toBeNull();
      expect((await services.approvals.get(OWNER, approval.id)).state).toBe("resolved_elsewhere");
    } finally {
      await rm(homePath, { recursive: true, force: true });
    }
  }, 20_000);
});

// Codex P1-14: agent items never go out as a generic computer banner. The banner frame's
// view is strict (chat or thread targets), so a released client would reject an agent item;
// Web and Electron show these from /ws/agents/stream instead. This pins what stays true
// meanwhile: no frame a client cannot parse, and the phone push still goes out.
describe("agent items and computer banners", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let router: ReturnType<typeof createNotificationRouter>;
  let presence: NotificationPresenceRegistry;
  const clock = Date.parse("2026-12-08T06:00:00Z");

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false });
    await bootstrapNotificationDatabase(fixture.db as unknown as Kysely<NotificationDatabase>);
    presence = new NotificationPresenceRegistry(OWNER, () => clock, vi.fn());
  });
  afterEach(async () => {
    await router.close();
    presence.close();
    await services.close();
    await fixture.close();
  });

  it("sends an unfocused desktop no frame it cannot parse and still pushes to the phone", async () => {
    const send = vi.fn(async () => undefined);
    router = createNotificationRouter({
      db: fixture.db as unknown as Kysely<NotificationDatabase>, ownerId: OWNER, now: () => clock, presence, agentsEnabled: async () => true,
      preferences: async () => ({ ...DEFAULT_NOTIFICATION_PREFERENCES, phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: "always" } }),
      transport: { send },
    });
    const frames: string[] = [];
    const connection = presence.accept({ send(text) { frames.push(NotificationServerFrameSchema.parse(JSON.parse(text)).type); }, close() {} })!;
    const hello = NotificationClientFrameSchema.parse({ type: "hello", surface: "electron", permission: "granted", appVersion: "1", deviceId: "notification_desktop_a2" });
    if (hello.type !== "hello") throw new Error("unexpected frame");
    presence.beginHello(connection, hello.deviceId);
    presence.activate(connection, { deviceId: hello.deviceId, surface: hello.surface, permission: hello.permission, enabled: true, label: "Desktop", appVersion: hello.appVersion, lastSeenAt: new Date(clock).toISOString() });
    presence.receive(connection, NotificationClientFrameSchema.parse({ type: "presence", attended: true, idleMs: 2000, visible: false, focused: false, viewingChatId: null, runActiveInView: false }));

    await services.approvals.register(OWNER, { workspaceId: "w1", tabId: "t1", title: "Claude Code" }, registration());
    await router.tick();
    await router.tick();
    expect(frames).not.toContain("show");
    expect(send).toHaveBeenCalledOnce();
  });
});
