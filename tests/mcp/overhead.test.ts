import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createMatrixClient, type ClientTransport } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { createMatrixMcpServer } from "../../packages/sync-client/src/mcp/server";

/**
 * Spec 2773 A5: what `matrix mcp` adds to a call (schema checks, the SDK,
 * the MCP framing) stays under 50 ms at p95. The gateway runs in-process with
 * an instant terminal service, so the time measured is the pipeline alone.
 */
describe("matrix mcp overhead", () => {
  it("adds at most 50 ms at p95 to a tool call", async () => {
    unbindPublicApi();
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: { listWorkspaces: async () => [] } as never, terminalOwnerIds: ["default"] });
    const platform: ClientTransport = { call: async () => ({ handle: "me", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/me", capabilities: [] }) };
    const matrix = createMatrixClient({ platformUrl: "https://app.example", auth: { kind: "session" }, platformTransport: platform,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(new URL(String(input)).pathname.replace(/^\/vm\/me/, ""), init)) as typeof fetch });
    const server = createMatrixMcpServer({ context: {} as never, registry: { client: matrix, scopes: null } });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "overhead", version: "1.0.0" });
    await client.connect(clientSide);
    for (let i = 0; i < 20; i++) await client.callTool({ name: "terminal_tabs_list", arguments: {} });
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      const start = performance.now();
      const result = await client.callTool({ name: "terminal_tabs_list", arguments: {} });
      times.push(performance.now() - start);
      if (result.isError) throw new Error(JSON.stringify(result.content));
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThanOrEqual(50);
    unbindPublicApi();
  });
});
