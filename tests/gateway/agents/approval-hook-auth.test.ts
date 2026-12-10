import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { JWT_CLAIMS_CONTEXT_KEY, setPlatformVerifiedPrincipal, type PrincipalSource } from "../../../packages/gateway/src/request-principal.js";
import { OWNER } from "./support.js";

const ROOT = "/api/agents/approvals";
const ID = "00000000-0000-4000-8000-000000000abc";
const CALLER = { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" };
const TAB = { workspaceId: "w1", tabId: "t1", incarnation: `ti_${"1".repeat(32)}` };
const REQUEST = { caller: CALLER, harness: "claude", requestId: "hook-request", sessionGeneration: "gen",
  actionSummary: "Bash: git status", actionDigest: "a".repeat(64) };
const LOCAL = "c".repeat(64);
const PANE = `mtt_${"d".repeat(64)}`;
const RUNTIME = "owner-runtime-token-that-is-long";
const operations = [
  [ROOT, REQUEST],
  [`${ROOT}/${ID}/await?${new URLSearchParams({ ...CALLER, requestId: REQUEST.requestId, timeoutMs: "0" })}`, undefined],
  [`${ROOT}/${ID}/applied`, { caller: CALLER, requestId: REQUEST.requestId, revision: 2 }],
  [`${ROOT}/pane-resolved`, { caller: CALLER, sessionGeneration: "gen", requests: ["1".repeat(32)] }],
] as const;

function app(source: PrincipalSource, claims?: Record<string, unknown>) {
  const approvals = {
    register: vi.fn(async () => ({})), await: vi.fn(async () => ({})),
    applied: vi.fn(async () => ({})), paneResolved: vi.fn(async () => 1),
  };
  const hono = new Hono();
  if (source === "configured-container") {
    hono.use("*", authMiddleware(RUNTIME, {
      localTerminalAgentToken: () => LOCAL,
      verifyTerminalTabToken: async (token) => token === PANE ? TAB : undefined,
    }));
  } else {
    // At the middleware boundary, the owner identity is already verified.
    hono.use("*", async (c, next) => {
      if (claims) c.set(JWT_CLAIMS_CONTEXT_KEY, claims);
      if (source === "platform-verified") setPlatformVerifiedPrincipal(c, OWNER);
      await next();
    });
  }
  hono.route("/api/agents", createAgentsApprovalRoutes(createAgentsRouteContext({
    enabled: true, services: async () => ({ ownerId: OWNER, approvals }) as never,
    getPrincipal: () => ({ userId: OWNER, source }), ownerIds: [OWNER],
    resolveCaller: async ({ paneId }) => paneId === "1" ? TAB : { ...TAB, tabId: "t2" },
  })));
  return { hono, approvals };
}

function request(hono: Hono, path: string, body: unknown, token?: string, peer = "127.0.0.1") {
  return hono.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { incoming: { socket: { remoteAddress: peer } } });
}

it.each([
  ["browser JWT", "jwt", { sub: OWNER, session_provenance: "clerk-browser", verified_human_browser: true }],
  ["platform-verified", "platform-verified", undefined],
  ["device-flow JWT", "jwt", { sub: OWNER, session_provenance: "clerk-device", client: "matrixos-cli" }],
] as const)("refuses %s on every approval hook lifecycle route", async (_label, source, claims) => {
  const { hono, approvals } = app(source, claims);
  const results = await Promise.all(operations.map(async ([path, body]) => (await request(hono, path, body)).status));
  expect(results).toEqual([403, 403, 403, 403]);
  for (const method of Object.values(approvals)) expect(method).not.toHaveBeenCalled();
});

it("accepts local hooks and binds a pane credential to its own hook lifecycle", async () => {
  const { hono } = app("configured-container");
  for (const [path, body] of operations) {
    expect((await request(hono, path, body, LOCAL)).status, path).toBe(200);
    expect((await request(hono, path, body, PANE)).status, path).toBe(200);
    expect((await request(hono, path, body, LOCAL, "203.0.113.9")).status, path).toBe(401);
    expect((await request(hono, path, body, RUNTIME)).status, path).toBe(403);
  }
  expect((await request(hono, ROOT, { ...REQUEST, caller: { ...CALLER, paneId: "2" } }, PANE)).status).toBe(403);
});
