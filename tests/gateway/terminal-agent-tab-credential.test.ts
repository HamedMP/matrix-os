import { createHmac } from "node:crypto";
import type { TerminalTab } from "@matrix-os/contracts";
import { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { hasVerifiedRuntimeBearer, isInteractiveOwnerPrincipal, requireRequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createTerminalWorkspaceRoutes } from "../../packages/gateway/src/shell/workspace-routes.js";
import { TERMINAL_TAB_TOKEN_ROUTES } from "../../packages/gateway/src/terminal-agent/local-token.js";
import {
  createTerminalTabCredentials,
  getVerifiedAgentTerminal,
  type TerminalCredentialLifetime,
  type TerminalTabCredentials,
} from "../../packages/gateway/src/terminal-agent/tab-credential.js";
import { CredentialedTerminalRuntimeClient } from "../../packages/gateway/src/terminal-agent/credentialed-runtime.js";

const WS = `tws_${"1".repeat(32)}`;
const OTHER_WS = `tws_${"2".repeat(32)}`;
const TAB = `tt_${"a".repeat(32)}`;
const OTHER_TAB = `tt_${"b".repeat(32)}`;
const REF = { workspaceId: WS, tabId: TAB };
const FORGED = { workspaceId: OTHER_WS, tabId: OTHER_TAB };
const SHARED_TOKEN = "c".repeat(64);
const AUTH_TOKEN = "owner-runtime-token-that-is-long";
const SPAWN = "/api/terminal/spawn";

function tab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: TAB, workspaceId: WS, incarnation: `ti_${"a".repeat(32)}`,
    name: "Terminal", cwd: "", status: "running", accessScope: "owner", revision: 1, order: 0,
    createdAt: "2026-08-11T12:00:00.000Z", updatedAt: "2026-08-11T12:00:00.000Z",
    ...overrides,
  };
}

function observed(signal: AbortSignal, isCurrent = async () => true): TerminalCredentialLifetime {
  return { signal, isCurrent };
}

function gateway(credentials: TerminalTabCredentials, authToken: string | null = AUTH_TOKEN) {
  vi.stubEnv("MATRIX_USER_ID", "user_owner");
  vi.stubEnv("MATRIX_AUTH_TOKEN", authToken ?? "");
  const app = new Hono();
  app.use("*", authMiddleware(authToken ?? undefined, {
    localTerminalAgentToken: () => SHARED_TOKEN,
    verifyTerminalTabToken: credentials.verify,
  }));
  app.all("*", (c) => {
    const principal = requireRequestPrincipal(c);
    return c.json({
      ref: getVerifiedAgentTerminal(c) ?? null,
      principal,
      ownerSession: isInteractiveOwnerPrincipal(c, principal),
      bearer: hasVerifiedRuntimeBearer(c),
    });
  });
  return (token: string | null, input: { method?: string; path?: string; peer?: string; headers?: Record<string, string>; body?: string } = {}) => (
    app.request(input.path ?? SPAWN, {
      method: input.method ?? "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...input.headers },
      body: input.body,
    }, { incoming: { socket: { remoteAddress: input.peer ?? "127.0.0.1" } } })
  );
}

async function launch(credentials: TerminalTabCredentials, launched = tab()) {
  const lifetime = new AbortController();
  let token = "";
  await credentials.launch(async ({ env }) => {
    token = env.MATRIX_TERMINAL_TOKEN;
    return { tab: launched, lifetime: observed(lifetime.signal) };
  });
  return { token, end: () => lifetime.abort() };
}

let now = Date.now();
beforeEach(() => {
  // The real auth limiter is module-wide. Let attempts from the preceding test expire.
  now += 10 * 60_000;
  vi.spyOn(Date, "now").mockReturnValue(now);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("terminal-bound gateway credentials", () => {
  it("binds a distinct 256-bit bearer to each tab and gives it the shared token's non-owner principal", async () => {
    const credentials = createTerminalTabCredentials();
    const [first, second] = await Promise.all([launch(credentials), launch(credentials, tab({ id: OTHER_TAB, workspaceId: OTHER_WS }))]);
    expect(first.token).toMatch(/^mtt_[a-f0-9]{64}$/);
    expect(second.token).not.toBe(first.token);
    const call = gateway(credentials);
    const expected = { ownerSession: false, principal: { source: "configured-container", userId: "user_owner" }, bearer: true };
    for (const verb of ["spawn", "wait", "send"]) {
      const path = `/api/terminal/${verb}`;
      const firstCall = await call(first.token, { path });
      expect(firstCall.status).toBe(200);
      expect(await firstCall.json()).toEqual({ ...expected, ref: REF });
      expect(await (await call(second.token, { path })).json()).toEqual({ ...expected, ref: FORGED });
      expect(await (await call(SHARED_TOKEN, { path })).json()).toEqual({ ...expected, ref: null });
    }
  });

  // D30: owner sessions are unchanged. They carry no verified agent terminal, so WS-1's routes keep
  // treating them as the owner in person, with a terminal credential in the registry or not.
  it("leaves owner sessions unchanged: no verified agent terminal for a platform-verified owner or the owner bearer", async () => {
    const credentials = createTerminalTabCredentials();
    await launch(credentials);
    const call = gateway(credentials);
    const proof = createHmac("sha256", AUTH_TOKEN).update("user_owner").digest("hex");
    const owner = await call(AUTH_TOKEN, { headers: { "x-platform-user-id": "user_owner", "x-platform-verified": proof } });
    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({ ref: null, ownerSession: true });
    const bearer = await call(AUTH_TOKEN);
    expect(bearer.status).toBe(200);
    expect(await bearer.json()).toMatchObject({ ref: null });
  });

  it("ignores forged identity in headers, query and body, including with the shared bearer", async () => {
    const credentials = createTerminalTabCredentials();
    const { token } = await launch(credentials);
    const call = gateway(credentials);
    const input = {
      path: `${SPAWN}?workspaceId=${OTHER_WS}&tabId=${OTHER_TAB}`,
      headers: { "content-type": "application/json", "x-terminal-ref": JSON.stringify(FORGED) },
      body: JSON.stringify({ parent: FORGED, terminalRef: FORGED }),
    };
    expect(await (await call(token, input)).json()).toMatchObject({ ref: REF });
    expect(await (await call(SHARED_TOKEN, input)).json()).toMatchObject({ ref: null });
    expect((await call(null, { ...input, path: `${input.path}&token=${token}` })).status).toBe(401);
  });

  it("rejects off-machine, forwarded and platform-asserted callers", async () => {
    const credentials = createTerminalTabCredentials();
    const { token } = await launch(credentials);
    const call = gateway(credentials);
    expect((await call(token, { peer: "10.0.0.5" })).status).toBe(401);
    for (const name of ["x-real-ip", "x-forwarded-for", "forwarded", "cf-connecting-ip", "x-platform-user-id", "x-platform-verified"]) {
      expect((await call(token, { headers: { [name]: "127.0.0.1" } })).status, name).toBe(401);
    }
    expect((await call(token, { peer: "::1" })).status).toBe(200);
  });

  it("pins the frozen allowlist including regex flags and rejects routes outside it", async () => {
    const credentials = createTerminalTabCredentials();
    const { token } = await launch(credentials);
    const call = gateway(credentials);
    expect(TERMINAL_TAB_TOKEN_ROUTES).toEqual([
      { methods: ["POST"], path: /^\/api\/terminal\/(?:spawn|wait|send)$/ },
      { methods: ["POST"], path: /^\/api\/terminal\/workspaces\/[A-Za-z0-9_]{1,64}\/tabs\/[A-Za-z0-9_]{1,64}\/(?:send|keys|interrupt)$/ },
      { methods: ["POST"], path: /^\/api\/agents\/approvals(?:\/pane-resolved)?$/ },
      { methods: ["GET"], path: /^\/api\/agents\/approvals\/[0-9a-f-]{36}\/await$/ },
      { methods: ["POST"], path: /^\/api\/agents\/approvals\/[0-9a-f-]{36}\/applied$/ },
    ]);
    expect(Object.isFrozen(TERMINAL_TAB_TOKEN_ROUTES)).toBe(true);
    for (const route of TERMINAL_TAB_TOKEN_ROUTES) {
      expect(route.path.flags).toBe("");
      expect(Object.isFrozen(route.methods)).toBe(true);
      expect(Object.isFrozen(route)).toBe(true);
    }
    for (const path of ["/health", "/api/files/list", "/api/terminal/agents/run", "/api/terminal/%73pawn", "/api/terminal/spawn/", "/api/terminal/SPAWN"]) {
      expect((await call(token, { path })).status, path).toBe(401);
    }
    expect((await call(token, { method: "GET" })).status).toBe(401);
    expect((await call(SHARED_TOKEN, { method: "GET", path: "/api/terminal/templates" })).status).toBe(200);
  });

  it("rejects the terminal credential with insecure development auth enabled", async () => {
    const credentials = createTerminalTabCredentials();
    const { token } = await launch(credentials);
    vi.stubEnv("MATRIX_AUTH_ALLOW_INSECURE_DEV", "1");
    expect((await gateway(credentials, null)(token)).status).toBe(401);
  });

  it("revokes on exit and never accepts the old bearer for a replacement tab", async () => {
    const credentials = createTerminalTabCredentials();
    const first = await launch(credentials);
    const call = gateway(credentials);
    expect((await call(first.token)).status).toBe(200);
    first.end();
    expect((await call(first.token)).status).toBe(401);
    const replacement = await launch(credentials, tab({ incarnation: `ti_${"b".repeat(32)}` }));
    expect((await call(first.token)).status).toBe(401);
    expect((await call(replacement.token)).status).toBe(200);
  });

  it("fails closed if the exact launch is no longer live before the exit notification arrives", async () => {
    const credentials = createTerminalTabCredentials();
    const lifetime = new AbortController();
    const isCurrent = vi.fn(async () => true);
    let token = "";
    await credentials.launch(async ({ env }) => {
      token = env.MATRIX_TERMINAL_TOKEN;
      return { tab: tab(), lifetime: observed(lifetime.signal, isCurrent) };
    });
    const call = gateway(credentials);
    expect((await call(token)).status).toBe(200);
    isCurrent.mockResolvedValue(false);
    expect((await call(token)).status).toBe(401);
    isCurrent.mockResolvedValue(true); // A later probe can never revive the credential.
    expect((await call(token)).status).toBe(401);
  });

  it("revokes on gateway termination without revoking a different incarnation", async () => {
    const credentials = createTerminalTabCredentials();
    const terminate = vi.spyOn(TerminalRuntimeSocketClient.prototype, "terminateTab").mockResolvedValue();
    const lifetime = new AbortController();
    let token = "";
    const runtime = new CredentialedTerminalRuntimeClient({
      socketPath: "/unused", credentials,
      createTabWithEnvironment: async (_workspaceId, _input, env) => {
        token = env.MATRIX_TERMINAL_TOKEN;
        return { tab: tab(), lifetime: observed(lifetime.signal) };
      },
    });
    try {
      await runtime.createTab(WS, { name: "Terminal", cwd: "" });
      const call = gateway(credentials);
      expect((await call(token)).status).toBe(200);
      await runtime.terminateTab(REF, `ti_${"b".repeat(32)}`);
      expect((await call(token)).status).toBe(200);
      await runtime.terminateTab(REF, tab().incarnation);
      expect(terminate).toHaveBeenLastCalledWith(REF, tab().incarnation);
      expect((await call(token)).status).toBe(401);
    } finally { credentials.close(); }
  });

  it("sends ordinary create requests without credentials when the runtime lacks private delivery", async () => {
    const credentials = createTerminalTabCredentials();
    const original = vi.spyOn(TerminalRuntimeSocketClient.prototype, "createTab").mockResolvedValue(tab());
    const runtime = new CredentialedTerminalRuntimeClient({ socketPath: "/unused", credentials });
    const input = { name: "Owner shell", cwd: "", command: ["sh"] };
    await expect(runtime.createTab(WS, input)).resolves.toEqual(tab());
    expect(original).toHaveBeenCalledWith(WS, input);
  });

  it("uses the same credential delivery for an owner-opened UI tab without returning the token", async () => {
    const credentials = createTerminalTabCredentials();
    const launched = tab();
    const lifetime = new AbortController();
    let token = "";
    const runtime = new CredentialedTerminalRuntimeClient({
      socketPath: "/unused", credentials,
      createTabWithEnvironment: async (_workspaceId, _input, env) => {
        token = env.MATRIX_TERMINAL_TOKEN;
        return { tab: launched, lifetime: observed(lifetime.signal) };
      },
    });
    vi.spyOn(runtime, "listWorkspaces").mockResolvedValue([{
      id: WS, scope: "main", canonicalSize: { cols: 120, rows: 36 },
      status: "running", revision: 1, createdAt: launched.createdAt, updatedAt: launched.updatedAt, tabs: [],
    }]);
    const routes = createTerminalWorkspaceRoutes({
      runtime,
      homePath: "/unused",
      getPrincipal: () => ({ source: "jwt", userId: "user_owner" }),
      terminalOwnerIds: ["user_owner"],
    });
    const response = await routes.request(`/workspaces/${WS}/tabs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tabId: TAB, name: launched.name, cwd: launched.cwd }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ tab: launched });
    expect(await (await gateway(credentials)(token)).json()).toMatchObject({ ref: REF });
    credentials.close();
  });

  it("evicts the oldest entry at capacity and clears all entries on shutdown", async () => {
    const credentials = createTerminalTabCredentials({ capacity: 2 });
    const first = await launch(credentials);
    const second = await launch(credentials, tab({ id: OTHER_TAB }));
    const third = await launch(credentials, tab({ workspaceId: OTHER_WS }));
    const call = gateway(credentials);
    expect((await call(first.token)).status).toBe(401);
    expect((await call(second.token)).status).toBe(200);
    expect((await call(third.token)).status).toBe(200);
    credentials.close();
    expect((await call(second.token)).status).toBe(401);
    expect((await call(third.token)).status).toBe(401);
  });

  it("does not register an already-ended launch or one that completes after shutdown", async () => {
    const credentials = createTerminalTabCredentials();
    const call = gateway(credentials);
    let exited = "";
    await credentials.launch(async ({ env }) => {
      exited = env.MATRIX_TERMINAL_TOKEN;
      return { tab: tab(), lifetime: observed(AbortSignal.abort()) };
    });
    expect((await call(exited)).status).toBe(401);

    let inFlight = "";
    const completion = Promise.withResolvers<{ tab: TerminalTab; lifetime: TerminalCredentialLifetime }>();
    const pending = credentials.launch(({ env }) => {
      inFlight = env.MATRIX_TERMINAL_TOKEN;
      return completion.promise;
    });
    credentials.close();
    completion.resolve({ tab: tab(), lifetime: observed(new AbortController().signal) });
    await pending;
    expect((await call(inFlight)).status).toBe(401);
  });
});
