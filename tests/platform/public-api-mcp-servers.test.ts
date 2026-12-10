import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { clearPlatformOperationHandlers } from "../../packages/platform/src/public-api/operation-handlers.js";
import { registerMcpServerOperations, type McpBrokerServer, type RevisionedMcpDiagnostics } from "../../packages/platform/src/public-api/mcp-servers.js";
import { CustomMcpBrokerError } from "../../packages/gateway/src/integrations/custom-mcp/broker.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

let db: PlatformDB;
const server = (over: Partial<McpBrokerServer> = {}): McpBrokerServer => ({
  id: "srv_1", name: "Linear", url: "https://mcp.linear.app/sse?key=sk-live-secret", status: "ready", enabled: true,
  tools: [{ name: "a" }, { name: "b" }], ...over,
});
function app() {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: "platform-secret-123",
    clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue({ sub: "user_alice" }) }),
    env: { ...process.env, MATRIX_FLAGS: "studio_v2,studio_v2_api" },
  });
}
const call = (op: string, body: unknown = {}) => app().request(`/api/v1/${op}`, {
  method: "POST", headers: { host: "app.matrix-os.com", authorization: "Bearer clerk-session", "content-type": "application/json" },
  body: JSON.stringify(body),
});
function serve(broker: { list: () => Promise<McpBrokerServer[]>; discover: (u: string, id: string) => Promise<McpBrokerServer> }) {
  const sleeps: number[] = [];
  registerMcpServerOperations({
    resolveUserId: async (clerk) => clerk === "user_alice" ? "u-alice" : null,
    list: async (userId) => { expect(userId).toBe("u-alice"); return broker.list(); },
    discover: (userId, id) => broker.discover(userId, id),
    sleep: async (ms) => { sleeps.push(ms); },
  });
  return sleeps;
}

beforeEach(async () => { clearPlatformOperationHandlers(); db = await setupProxyRoutingTest(); });
afterEach(async () => { clearPlatformOperationHandlers(); await cleanupProxyRoutingTest(db); });

describe("mcp.servers.list / retry (A5, M6)", () => {
  // Fault: a server URL with its key, or raw upstream text, reaches a client.
  it("lists servers with the host only, and an unknown tool count as null, not 0", async () => {
    serve({ list: async () => [server(), server({ id: "srv_2", name: "Notes", status: "pending", tools: [] }), server({ id: "srv_3", status: "auth_required" })], discover: vi.fn() });
    const response = await call("mcp.servers.list");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("sk-live-secret");
    expect(JSON.parse(text).result.items).toEqual([
      { id: "srv_1", name: "Linear", host: "mcp.linear.app", status: "ready", enabled: true, toolCount: 2, reason: null },
      { id: "srv_2", name: "Notes", host: "mcp.linear.app", status: "pending", enabled: true, toolCount: null, reason: null },
      { id: "srv_3", name: "Linear", host: "mcp.linear.app", status: "auth_required", enabled: true, toolCount: 2, reason: "auth_expired" },
    ]);
  });

  it("retries an unreachable server three times with backoff, then reports it unavailable", async () => {
    // What the real client lets through the broker: a node network error with a code.
    const discover = vi.fn().mockRejectedValue(Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:443"), { code: "ECONNREFUSED" }));
    const sleeps = serve({ list: async () => [server({ status: "degraded" })], discover });
    const response = await call("mcp.servers.retry", { serverId: "srv_1" });
    const text = await response.text();
    expect(discover).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 1500]);
    expect(text).not.toContain("ECONNREFUSED");
    expect(JSON.parse(text).result).toEqual({ attempts: 3, server: expect.objectContaining({ status: "unavailable", toolCount: null, reason: "unreachable" }) });
  });

  it("keeps opted-in retry diagnostics visible on a later owner list", async () => {
    const attempts = new Map<string, RevisionedMcpDiagnostics>();
    let revision = 1;
    registerMcpServerOperations({
      resolveUserId: async () => "u-alice",
      list: async () => [server({ revision })],
      discover: async () => {
        throw Object.assign(new Error("private upstream error"), { code: "ECONNREFUSED" });
      },
      sleep: async () => undefined,
      listDiagnostics: async () => attempts,
      recordDiagnostics: async (_owner, id, diagnostics) => {
        if (diagnostics.revision === revision) attempts.set(id, diagnostics);
      },
    });
    const retry = await call("mcp.servers.retry", { serverId: "srv_1", includeDiagnostics: true });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ result: { server: { attempts: 3, lastError: "unreachable" } } });
    const list = await call("mcp.servers.list", { includeDiagnostics: true });
    const text = await list.text();
    expect(text).not.toContain("private upstream error");
    expect(JSON.parse(text)).toMatchObject({ result: { items: [{ status: "unavailable", attempts: 3, lastError: "unreachable" }] } });
    const old = await (await call("mcp.servers.list")).json() as { result: { items: unknown[] } };
    expect(old.result.items[0]).not.toHaveProperty("attempts");
    revision++;
    const edited = await (await call("mcp.servers.list", { includeDiagnostics: true })).json();
    expect(edited).toMatchObject({ result: { items: [{ status: "ready", attempts: 0, lastError: null }] } });
  });

  it("returns the discovered server when a later try succeeds", async () => {
    const discover = vi.fn().mockRejectedValueOnce(new Error("Custom MCP request timed out")).mockResolvedValue(server({ tools: [{}, {}, {}] }));
    serve({ list: async () => [server()], discover });
    const body = await (await call("mcp.servers.retry", { serverId: "srv_1" })).json() as { result: { attempts: number; server: { toolCount: number } } };
    expect(body.result).toMatchObject({ attempts: 2, server: { status: "ready", toolCount: 3 } });
  });

  it("does not retry the tool limit, and counts the attempts it made", async () => {
    const discover = vi.fn().mockRejectedValueOnce(new Error("Custom MCP server request failed")).mockRejectedValue(new CustomMcpBrokerError("upstream"));
    const sleeps = serve({ list: async () => [server()], discover });
    const body = await (await call("mcp.servers.retry", { serverId: "srv_1" })).json() as { result: { attempts: number; server: { reason: string } } };
    expect(discover).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([500]);
    expect(body.result).toMatchObject({ attempts: 2, server: { status: "unavailable", reason: "too_many_tools" } });
  });

  it("does not retry a non-transient failure, and an unknown server is not_found", async () => {
    const discover = vi.fn().mockRejectedValue(new CustomMcpBrokerError("action_required"));
    serve({ list: async () => [server({ status: "action_required" })], discover });
    const body = await (await call("mcp.servers.retry", { serverId: "srv_1" })).json() as { result: { attempts: number; server: { reason: string } } };
    expect(discover).toHaveBeenCalledTimes(1);
    expect(body.result).toMatchObject({ attempts: 1, server: { status: "unavailable", reason: "managed_elsewhere" } });
    discover.mockRejectedValue(new CustomMcpBrokerError("not_found"));
    expect((await call("mcp.servers.retry", { serverId: "nope" })).status).toBe(404);
    expect((await call("mcp.servers.retry", { serverId: "../x" })).status).toBe(400);
  });
});
