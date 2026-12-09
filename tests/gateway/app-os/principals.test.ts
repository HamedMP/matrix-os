import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueHermesIntegrationCapability } from "../../../packages/gateway/src/chat/hermes-integration-capability";
import { registerAppOs } from "../../../packages/gateway/src/server/app-os-routes";
import { createGateway, jwtHeaders, OWNER, platformHeaders, stubManagedEnv, TOKEN } from "./gateway";
import { createHome, installApp, installationOf, removeHome } from "./helpers";

let home: string;
beforeEach(async () => { home = await createHome(); await installApp(home, "term", { permissions: ["terminal.list", "terminal.control"] }); });
afterEach(async () => { vi.unstubAllEnvs(); await removeHome(home); });

type Gateway = ReturnType<typeof createGateway>;
/** The status of every route for one caller. */
async function statuses(gateway: Gateway, headers: Record<string, string>, env?: object): Promise<number[]> {
  const call = { app: "term", operation: "os.describe", input: {} };
  const responses = [
    await gateway.send("POST", "/api/app-os/call", call, headers, env),
    await gateway.send("GET", "/api/app-grants", undefined, headers, env),
    await gateway.send("GET", `/ws/app-os?app=term&installation=${await installationOf(home, "term")}`, undefined, headers, env),
    await gateway.send("POST", "/api/app-grants", { app: "term", scope: "terminal.control", installation: await installationOf(home, "term") }, headers, env),
    await gateway.send("DELETE", "/api/app-grants/term/terminal.control", undefined, headers, env),
  ];
  return responses.map((response) => response.status);
}
const all = (status: number) => [status, status, status, status, status];

describe("App OS callers on a managed computer", () => {
  beforeEach(() => stubManagedEnv());

  it("accepts the owner's platform-verified session, as Web, Electron and Native Mobile send it", async () => {
    expect(await statuses(createGateway(home, { streams: true }), platformHeaders())).toEqual(all(200));
  });

  it("accepts the owner's platform-issued JWT", async () => {
    expect(await statuses(createGateway(home, { streams: true }), await jwtHeaders())).toEqual(all(200));
  });

  it("refuses another signed-in person", async () => {
    expect(await statuses(createGateway(home, { streams: true }), platformHeaders("user_other"))).toEqual(all(403));
    expect(await statuses(createGateway(home, { streams: true }), await jwtHeaders("user_other"))).toEqual(all(403));
  });

  it("refuses the bare machine bearer, which carries no owner session", async () => {
    expect(await statuses(createGateway(home, { streams: true }), { authorization: `Bearer ${TOKEN}` })).toEqual(all(403));
  });

  it("refuses a Matrix MCP run bearer, even if its route list were widened", async () => {
    const gateway = createGateway(home, { streams: true }, { token: TOKEN, options: {
      resolveMatrixMcpRunContext: (token) => token === "mcp-run-token" ? { actorId: OWNER } as never : null,
    } });
    expect(await statuses(gateway, { authorization: "Bearer mcp-run-token" })).toEqual(all(403));
  });

  it("refuses a Hermes run bearer and the in-terminal agent token", async () => {
    const hermes = issueHermesIntegrationCapability(OWNER);
    try { expect(await statuses(createGateway(home, { streams: true }), { authorization: `Bearer ${hermes.token}`, "x-forwarded-for": "192.0.2.1" })).toEqual(all(401)); }
    finally { hermes.revoke(); }
    const gateway = createGateway(home, { streams: true }, { token: TOKEN, options: { localTerminalAgentToken: () => "local-terminal-token" } });
    const loopback = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
    expect(await statuses(gateway, { authorization: "Bearer local-terminal-token" }, loopback)).toEqual(all(401));
  });

  it("refuses a collaboration proof and a request without credentials", async () => {
    const gateway = createGateway(home, { streams: true });
    expect(await statuses(gateway, { "x-forwarded-for": "192.0.2.2", "x-matrix-collaboration-proof": "proof" })).toEqual(all(401));
  });

  it("fails closed when authentication never ran", async () => {
    const app = new Hono();
    registerAppOs(app, { homePath: home, terminalOwnerIds: [OWNER], terminal: null });
    const response = await app.request("/api/app-grants");
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});

describe("the query token of /ws/app-os", () => {
  const connect = async (gateway: Gateway, token: string) =>
    (await gateway.send("GET", `/ws/app-os?app=term&installation=${await installationOf(home, "term")}&token=${token}`, undefined, {})).status;
  const jwt = async (userId?: string) => (await jwtHeaders(userId)).authorization!.slice("Bearer ".length);

  it("accepts only the owner's session on a managed computer", async () => {
    stubManagedEnv();
    const gateway = createGateway(home, { streams: true }, { token: TOKEN, options: {
      resolveMatrixMcpRunContext: (token) => token === "mcp-run-token" ? { actorId: OWNER } as never : null,
    } });
    expect(await connect(gateway, await jwt())).toBe(200);
    expect(await connect(gateway, await jwt("user_other"))).toBe(403);
    expect(await connect(gateway, "mcp-run-token")).toBe(403);
    // The machine's own bearer carries no owner session.
    expect(await connect(gateway, TOKEN)).toBe(403);
    expect(await connect(gateway, "wrong")).toBe(401);
    // Not a socket, so no query token.
    const { status } = await gateway.send("GET", `/api/app-grants?token=${await jwt()}`, undefined, {});
    expect(status).toBe(401);
  });
});

describe("App OS callers without the Matrix platform", () => {
  const bearer = { authorization: `Bearer ${TOKEN}` };

  it("accepts the configured owner behind a self-hosted computer's own sign-in", async () => {
    stubManagedEnv({ MATRIX_SELF_HOSTED: "1" });
    expect(await statuses(createGateway(home, { streams: true }), bearer)).toEqual(all(200));
  });

  it("still refuses a delegated run on a self-hosted computer", async () => {
    stubManagedEnv({ MATRIX_SELF_HOSTED: "1" });
    const gateway = createGateway(home, { streams: true }, { token: TOKEN, options: { resolveMatrixMcpRunContext: () => ({ actorId: OWNER }) as never } });
    expect(await statuses(gateway, { authorization: "Bearer mcp-run-token" })).toEqual(all(403));
  });

  it("accepts the configured owner and the default owner on a development gateway", async () => {
    stubManagedEnv({ NODE_ENV: "development" });
    expect(await statuses(createGateway(home, { streams: true }), bearer)).toEqual(all(200));
    stubManagedEnv({
      NODE_ENV: "development", MATRIX_AUTH_TOKEN: undefined, MATRIX_USER_ID: undefined, MATRIX_CLERK_USER_ID: undefined,
      MATRIX_AUTH_ALLOW_INSECURE_DEV: "1",
    });
    const gateway = createGateway(home, { streams: true, terminalOwnerIds: ["default"] }, { token: undefined });
    expect(await statuses(gateway, {})).toEqual(all(200));
  });

  it("refuses everyone in production without a configured owner", async () => {
    stubManagedEnv({ MATRIX_USER_ID: undefined, MATRIX_CLERK_USER_ID: undefined });
    expect(await statuses(createGateway(home, { streams: true }), platformHeaders())).toEqual(all(403));
    expect(await statuses(createGateway(home, { streams: true }), bearer)).toEqual(all(401));
  });
});
