import { Hono } from "hono";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { createTerminalAgentRoutes } from "../../packages/gateway/src/terminal-agent/routes.js";
import { createTerminalInputActivity } from "../../packages/gateway/src/terminal-agent/input-activity.js";
import { createTerminalAgentVerbs, TerminalAgentVerbError, type TerminalAgentVerbs } from "../../packages/gateway/src/terminal-agent/verbs.js";
import { withHerdrTerminals } from "../../packages/gateway/src/herdr/verb-runtime.js";

const workspaceId = "tws_0123456789abcdef0123456789abcdef";
const tabId = "tt_0123456789abcdef0123456789abcdef";
const base = `/api/terminal/workspaces/${workspaceId}/tabs/${tabId}`;
const localToken = "c".repeat(64);
const ownerToken = "owner-runtime-token-that-is-long";
const paneToken = `mtt_${"d".repeat(64)}`;
const paneRef = { workspaceId, tabId: `tt_${"a".repeat(32)}` };

function app(options: {
  verbs?: Partial<TerminalAgentVerbs>;
  userId?: string;
  previewOwner?: string;
  withWorkspace?: ReturnType<typeof vi.fn>;
  waiter?: { wait: ReturnType<typeof vi.fn>; shutdown: () => void };
  authenticate?: boolean;
  hasOpenApproval?: () => Promise<boolean>;
  describeAgent?: () => Promise<unknown>;
  adopted?: string[];
} = {}) {
  const verbs: TerminalAgentVerbs = {
    get: vi.fn(async () => ({ tab: { id: tabId } as never, state: "live" as const })),
    read: vi.fn(async () => ({ screen: "ok", history: "", lines: 0 })),
    send: vi.fn(async () => ({ sent: true as const, heldMs: 0 })),
    keys: vi.fn(async () => ({ pressed: 1 })),
    interrupt: vi.fn(async () => ({ pressed: "ctrl+c" as const })),
    ...options.verbs,
  };
  const withWorkspace = options.withWorkspace
    ?? vi.fn(async (_owner: string, _workspace: string, _kind: string, operation: () => Promise<unknown>) => operation());
  const hono = new Hono();
  if (options.authenticate) hono.use("*", authMiddleware(ownerToken, {
    localTerminalAgentToken: () => localToken,
    verifyTerminalTabToken: async (token) => token === paneToken ? paneRef : undefined,
  }));
  hono.route("/api/terminal", createTerminalAgentRoutes({
    verbs,
    ...(options.waiter ? { waiter: options.waiter as never } : {}),
    getPrincipal: () => ({ userId: options.userId ?? "user_owner", source: "jwt" as const }),
    ...(options.previewOwner ? { getPreviewTerminalOwner: () => options.previewOwner } : {}),
    terminalOwnerIds: ["user_owner"],
    projectAdmission: { withWorkspace, withProject: vi.fn() } as never,
    ...(options.describeAgent ? { describeAgent: options.describeAgent as never } : {}),
    hasOpenApproval: options.hasOpenApproval,
    ...(options.adopted ? { isAdoptedHerdrWorkspace: async (id: string) => options.adopted!.includes(id) } : {}),
  }));
  return { hono, verbs, withWorkspace };
}

const post = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

function typeIn(hono: Hono, path: string, body: unknown, token: string) {
  const init = post(body);
  return hono.request(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } },
    { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
}

function inputRuntime() {
  const incarnation = `ti_${"b".repeat(32)}`;
  const writeInput = vi.fn(async () => undefined);
  const runtime = {
    listWorkspaces: async () => [{ id: workspaceId, tabs: [tabId, paneRef.tabId].map((id) =>
      ({ id, workspaceId, incarnation, status: "running", accessScope: "owner" })) }],
    getSnapshot: async () => undefined,
    writeInput,
  };
  return { incarnation, runtime: runtime as never, writeInput };
}

describe("terminal agent routes", () => {
  it("reads only the ended pane incarnation from the owner Inbox and returns its exit code", async () => {
    const ref = { workspaceId, tabId };
    const incarnation = `ti_${"b".repeat(32)}`;
    const getSnapshot = vi.fn(async () => ({
      terminalRef: ref, viewport: ["failed"], scrollback: ["setup", "ran"],
      updatedAt: "2026-12-10T12:00:00Z",
    }));
    const captureScreen = vi.fn();
    const runtime = {
      listWorkspaces: async () => [{ id: workspaceId, tabs: [{ id: tabId, workspaceId, incarnation, status: "exited", exitCode: 23, accessScope: "owner" }] }],
      getSnapshot, captureScreen, writeInput: vi.fn(),
    };
    const augmented = withHerdrTerminals(runtime as never, {
      workspace: async () => null, statuses: async () => [], resolve: vi.fn(),
      captureScreen: vi.fn(), writeInput: vi.fn(),
    });
    const verbs = createTerminalAgentVerbs({ runtime: augmented, inputActivity: createTerminalInputActivity() });
    const { hono } = app({ verbs });
    const response = await hono.request(`${base}/logs?incarnation=${incarnation}&lines=1`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ screen: "failed", history: "ran", lines: 1, exitCode: 23 });
    expect(getSnapshot).toHaveBeenCalledExactlyOnceWith(ref, incarnation);
    expect(captureScreen).not.toHaveBeenCalled();

    expect((await hono.request(`${base}/logs?incarnation=ti_${"c".repeat(32)}&lines=1`)).status).toBe(404);
    const preview = app({ verbs, userId: "preview", previewOwner: "user_owner" });
    expect((await preview.hono.request(`${base}/logs?incarnation=${incarnation}&lines=1`)).status).toBe(404);
    expect(getSnapshot).toHaveBeenCalledTimes(1);
  });

  it("keeps all shared-token input out of blocked panes and preserves owner input", async () => {
    const { runtime, writeInput } = inputRuntime();
    let status: "blocked" | "idle" = "blocked";
    let approval = false;
    let now = 0;
    const verbs = createTerminalAgentVerbs({
      runtime, inputActivity: createTerminalInputActivity(), agentStatus: () => status,
      now: () => now, sleep: async (ms) => { now += ms; },
    });
    const { hono } = app({ authenticate: true, verbs, hasOpenApproval: async () => approval });
    const inputs = [["keys", { keys: ["enter"] }], ["send", { text: "yes", force: true }], ["interrupt", {}]] as const;
    for (const [kind, body] of inputs) {
      expect((await typeIn(hono, `${base}/${kind}`, body, localToken)).status, kind).toBe(409);
    }
    status = "idle";
    approval = true;
    for (const [kind, body] of inputs) {
      expect((await typeIn(hono, `${base}/${kind}`, body, localToken)).status, kind).toBe(409);
    }
    expect(writeInput).not.toHaveBeenCalled();
    status = "blocked";
    for (const [kind, body] of inputs) {
      expect((await typeIn(hono, `${base}/${kind}`, body, ownerToken)).status, kind).toBe(200);
    }
    status = "idle";
    approval = false;
    expect((await typeIn(hono, `${base}/keys`, { keys: ["enter"] }, localToken)).status).toBe(200);
    expect(writeInput).toHaveBeenCalledTimes(4);
  });

  it("limits per-tab credential input to the live tab and its own children", async () => {
    const { incarnation, runtime, writeInput } = inputRuntime();
    let childIncarnation: string | undefined;
    const verbs = createTerminalAgentVerbs({ runtime, inputActivity: createTerminalInputActivity() });
    const { hono } = app({
      authenticate: true, verbs,
      describeAgent: async () => childIncarnation ? { parent: paneRef, incarnation: childIncarnation } : undefined,
    });
    const self = base.replace(tabId, paneRef.tabId);
    expect((await typeIn(hono, `${self}/keys`, { keys: ["enter"] }, paneToken)).status).toBe(200);
    expect((await typeIn(hono, `${base}/keys`, { keys: ["enter"] }, paneToken)).status).toBe(404);
    childIncarnation = `ti_${"e".repeat(32)}`;
    expect((await typeIn(hono, `${base}/keys`, { keys: ["enter"] }, paneToken)).status).toBe(404);
    childIncarnation = incarnation;
    expect((await typeIn(hono, `${base}/keys`, { keys: ["enter"] }, paneToken)).status).toBe(200);
    expect(writeInput).toHaveBeenCalledTimes(2);
  });
  // Fault detected: another user's principal can read or type into the owner's terminals.
  it("hides every verb from a principal that is not the terminal owner", async () => {
    const { hono, verbs } = app({ userId: "user_other" });
    for (const [path, init] of [
      [`${base}`, undefined],
      [`${base}/read?lines=10`, undefined],
      [`${base}/send`, post({ text: "hi" })],
      [`${base}/keys`, post({ keys: ["enter"] })],
      [`${base}/interrupt`, post({})],
    ] as const) {
      const response = await hono.request(path, init);
      expect(response.status, path).toBe(404);
    }
    expect(verbs.read).not.toHaveBeenCalled();
    expect(verbs.send).not.toHaveBeenCalled();
  });

  // Fault detected: a preview collaborator reads or types into the owner's personal Herdr shells.
  it("keeps Herdr terminals to the real owner, even for a delegated preview collaborator", async () => {
    const herdrBase = `/api/terminal/workspaces/${HERDR_TERMINAL_WORKSPACE_ID}/tabs/${tabId}`;
    const collaborator = app({ userId: "user_collaborator", previewOwner: "user_owner" });
    for (const [path, init] of [
      [`${herdrBase}`, undefined],
      [`${herdrBase}/read?lines=10`, undefined],
      [`${herdrBase}/send`, post({ text: "hi" })],
      [`${herdrBase}/keys`, post({ keys: ["enter"] })],
      [`${herdrBase}/interrupt`, post({})],
      [`${herdrBase}/wait`, post({ timeoutMs: 0 })],
    ] as const) {
      const response = await collaborator.hono.request(path, init);
      expect(response.status, path).toBe(404);
    }
    expect(collaborator.verbs.get).not.toHaveBeenCalled();
    expect(collaborator.verbs.read).not.toHaveBeenCalled();
    expect(collaborator.verbs.send).not.toHaveBeenCalled();
    expect(collaborator.verbs.keys).not.toHaveBeenCalled();
    expect(collaborator.verbs.interrupt).not.toHaveBeenCalled();
    // The same delegation still reaches the owner's Matrix tabs.
    expect((await collaborator.hono.request(`${base}/read`)).status).toBe(200);
    // And the owner still reaches Herdr terminals.
    const owner = app();
    expect((await owner.hono.request(`${herdrBase}/read`)).status).toBe(200);
  });

  it("reads with a validated line count", async () => {
    const { hono, verbs } = app();
    const response = await hono.request(`${base}/read?lines=50`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ screen: "ok", history: "", lines: 0 });
    expect(verbs.read).toHaveBeenCalledWith({ workspaceId, tabId }, { lines: 50 });
    expect((await hono.request(`${base}/read`)).status).toBe(200);
    expect(verbs.read).toHaveBeenLastCalledWith({ workspaceId, tabId }, { lines: 0 });
    for (const lines of ["-1", "10001", "abc", "1.5"]) {
      expect((await hono.request(`${base}/read?lines=${lines}`)).status, lines).toBe(400);
    }
    expect((await hono.request(`/api/terminal/workspaces/../tabs/${tabId}/read`)).status).toBe(404);
  });

  it("runs sends inside workspace admission with a strict body", async () => {
    const { hono, verbs, withWorkspace } = app();
    const response = await hono.request(`${base}/send`, post({ text: "review x.ts", force: true }));
    expect(response.status).toBe(200);
    expect(withWorkspace).toHaveBeenCalledWith("user_owner", workspaceId, "run", expect.any(Function));
    // The request's abort signal goes along, so a held send is dropped if the caller leaves.
    expect(verbs.send).toHaveBeenCalledWith({ workspaceId, tabId }, { text: "review x.ts", force: true, signal: expect.any(AbortSignal) });
    expect((await hono.request(`${base}/send`, post({ text: "x", maxHoldMs: 61_000 }))).status).toBe(400);
    expect((await hono.request(`${base}/send`, post({ text: "x", extra: 1 }))).status).toBe(400);
    expect((await hono.request(`${base}/send`, post({ text: "x".repeat(8193) }))).status).toBe(400);
    expect((await hono.request(`${base}/keys`, post({ keys: Array(65).fill("enter") }))).status).toBe(400);
  });

  it("rejects bodies above the limit before parsing them", async () => {
    const { hono, verbs } = app();
    const response = await hono.request(`${base}/send`, post({ text: "x".repeat(20_000) }));
    expect(response.status).toBe(413);
    expect(verbs.send).not.toHaveBeenCalled();
  });

  // Fault detected: clients cannot tell "the agent needs a person" from a server failure.
  it("maps typed verb errors to stable codes without internal detail", async () => {
    const cases: Array<[TerminalAgentVerbError | Error, number, string]> = [
      [new TerminalAgentVerbError("blocked"), 409, "terminal_agent_blocked"],
      [new TerminalAgentVerbError("finished"), 409, "terminal_finished"],
      [new TerminalAgentVerbError("not_found"), 404, "Terminal operation failed"],
      [new TerminalAgentVerbError("invalid_request"), 400, "Invalid request"],
      [new Error("zellij exploded at /home/matrix/secret"), 500, "Terminal operation failed"],
    ];
    for (const [error, status, message] of cases) {
      const { hono } = app({ verbs: { send: vi.fn(async () => { throw error; }) } });
      const response = await hono.request(`${base}/send`, post({ text: "hi" }));
      expect(response.status, message).toBe(status);
      const body = await response.json() as { error: string };
      expect(body.error).toBe(message);
      expect(JSON.stringify(body)).not.toContain("secret");
    }
  });

  // Fault detected: a long wait outlives its caller, or an unbounded wait ties up the gateway.
  it("waits with a bounded timeout and cancels when the caller disconnects", async () => {
    const wait = vi.fn(async (_ref: unknown, input: { signal?: AbortSignal }) => {
      expect(input.signal).toBeInstanceOf(AbortSignal);
      return { reason: "stopped", status: "done" };
    });
    const { hono } = app({ waiter: { wait, shutdown: () => undefined } });
    const response = await hono.request(`${base}/wait`, post({ timeoutMs: 30_000, output: "ready" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ reason: "stopped", status: "done" });
    expect(wait).toHaveBeenCalledWith({ workspaceId, tabId }, expect.objectContaining({ timeoutMs: 30_000, output: "ready" }));
    expect((await hono.request(`${base}/wait`, post({ timeoutMs: 600_000 }))).status).toBe(400);
    expect((await hono.request(`${base}/wait`, post({ output: "x".repeat(257) }))).status).toBe(400);
  });

  it("reports wait capacity and a missing waiter as distinct server states", async () => {
    const { TerminalWaitCapacityError } = await import("../../packages/gateway/src/terminal-agent/wait.js");
    const busy = app({ waiter: { wait: vi.fn(async () => { throw new TerminalWaitCapacityError(); }), shutdown: () => undefined } });
    expect((await busy.hono.request(`${base}/wait`, post({}))).status).toBe(429);
    const missing = app();
    expect((await missing.hono.request(`${base}/wait`, post({}))).status).toBe(503);
  });
});

describe("adopted Herdr spaces (spec 2772 herdr-import): owner-only get and read", () => {
  const path = `/api/terminal/workspaces/${workspaceId}/tabs/${tabId}`;
  it("refuses a caller admitted only through preview delegation, with or without project admission", async () => {
    const delegated = app({ userId: "user_viewer", previewOwner: "user_owner", adopted: [workspaceId] });
    expect((await delegated.hono.request(path)).status).toBe(404);
    expect((await delegated.hono.request(`${path}/read`)).status).toBe(404);
    expect(delegated.verbs.get).not.toHaveBeenCalled();
    expect(delegated.verbs.read).not.toHaveBeenCalled();
  });

  it("admits the owner itself, and leaves ordinary workspaces to preview delegation as before", async () => {
    const owner = app({ adopted: [workspaceId] });
    expect((await owner.hono.request(path)).status).toBe(200);
    const ordinary = app({ userId: "user_viewer", previewOwner: "user_owner", adopted: [] });
    expect((await ordinary.hono.request(path)).status).toBe(200);
  });
});
