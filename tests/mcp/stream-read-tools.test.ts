import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient, type ClientTransport } from "@matrix-os/client";
import { createStreamReplayLog } from "@matrix-os/contracts/public-api";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { registerStreamSource } from "../../packages/gateway/src/public-api/streams";
import { createMatrixMcpServer } from "../../packages/sync-client/src/mcp/server";

let server: ServerType | null = null;
afterEach(async () => {
  unbindPublicApi();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
});

describe("MCP stream read tools (M2)", () => {
  it("returns events after a cursor, bounded, with the cursor to continue", async () => {
    unbindPublicApi();
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [] });
    const log = createStreamReplayLog<{ type: string; seq: number }>({ epoch: "e9" });
    registerStreamSource("terminal.events", { log: () => log as never, subscribe: () => () => undefined });
    const start = log.head();
    for (let i = 1; i <= 3; i++) log.append({ type: "missed", seq: i });
    const url: string = await new Promise((resolve) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => resolve(`http://127.0.0.1:${info.port}`)); });
    const platform: ClientTransport = { call: async (_op, input) => ({ handle: "me", runtimeSlot: (input as { computer: string }).computer, label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/me", capabilities: [] }) };
    const matrix = createMatrixClient({ platformUrl: url, auth: { kind: "session" }, platformTransport: platform,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(String(input).replace("/vm/me", ""), init)) as typeof fetch });
    const mcp = createMatrixMcpServer({ context: {} as never, registry: { client: matrix, scopes: null } });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverSide);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(clientSide);
    const tool = (await client.listTools()).tools.find((item) => item.name === "terminal_events_read");
    expect(tool?.inputSchema.properties).toHaveProperty("workspaceId");
    expect(tool?.inputSchema.properties).toHaveProperty("tabId");
    const result = await client.callTool({ name: "terminal_events_read", arguments: { after: start, limit: 2, waitSeconds: 5 } });
    const body = JSON.parse((result.content as { text: string }[])[0]!.text);
    expect(body).toMatchObject({ ok: true, events: [{ seq: 1 }, { seq: 2 }], cursor: "e9.2" });
    const stale = await client.callTool({ name: "terminal_events_read", arguments: { after: "old.3", waitSeconds: 5 } });
    expect(stale.isError).toBe(true);

    // Fault: a read larger than 256 KB fails the same way forever. It returns what fits and the cursor to go on.
    const big = log.head();
    for (let i = 0; i < 6; i++) log.append({ type: "x".repeat(60_000), seq: 10 + i });
    const first = JSON.parse(((await client.callTool({ name: "terminal_events_read", arguments: { after: big, waitSeconds: 5 } })).content as { text: string }[])[0]!.text);
    expect(first.ok).toBe(true);
    expect(first.more).toBe(true);
    expect(first.events.length).toBe(4);
    const rest = JSON.parse(((await client.callTool({ name: "terminal_events_read", arguments: { after: first.cursor, waitSeconds: 5 } })).content as { text: string }[])[0]!.text);
    expect(rest.events.map((e: { seq: number }) => e.seq)).toEqual([14, 15]);
  });
});
