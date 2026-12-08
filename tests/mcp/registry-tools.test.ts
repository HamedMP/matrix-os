import { Hono } from "hono";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient, type ClientTransport } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { LEGACY_TOOL_NAMES, createMatrixMcpServer } from "../../packages/sync-client/src/mcp/server";
import { registryTools } from "../../packages/sync-client/src/mcp/tools-from-registry";

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

function matrixClient() {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, version: "4.2.0",
    terminal: { listWorkspaces: async () => [{ id: WS, scope: "main", status: "running", tabs: [{ id: TAB, name: "zsh", status: "running" }] }] } as never,
    terminalOwnerIds: ["default"] });
  const platform: ClientTransport = { call: async (_op, input) => ({ handle: "me", runtimeSlot: (input as { computer: string }).computer, label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/me", capabilities: [] }) };
  return createMatrixClient({ platformUrl: "https://app.example", auth: { kind: "session" }, platformTransport: platform,
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(new URL(String(input)).pathname.replace(/^\/vm\/me/, ""), init)) as typeof fetch });
}

async function connect(scopes: readonly string[] | null) {
  const server = createMatrixMcpServer({ context: {} as never, registry: { client: matrixClient(), scopes } });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  return client;
}

afterEach(() => { unbindPublicApi(); });

describe("matrix mcp registry tools", () => {
  it("names tools from the bindings and keeps the legacy names for the hand-written tools", () => {
    const names = registryTools({ scopes: null }).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["system_describe", "terminal_tabs_list", "computers_list", "views_list", "themes_list"]));
    expect(registryTools({ scopes: null, reserved: new Set(["views_list"]) }).map((tool) => tool.name)).not.toContain("views_list");
    expect(LEGACY_TOOL_NAMES).toHaveLength(25);
    for (const name of names) expect(LEGACY_TOOL_NAMES as readonly string[]).not.toContain(name);
  });

  // Fault: a scoped token's agent sees (and tries) tools it can never use, or an approve tool exists at all.
  it("lists only the tools a token's scopes cover, and never an approve tool", () => {
    const names = registryTools({ scopes: ["system.read"] }).map((tool) => tool.name);
    expect(names).toContain("system_describe");
    expect(names).not.toContain("terminal_tabs_list");
    expect(registryTools({ scopes: null }).some((tool) => tool.name.includes("approve"))).toBe(false);
  });

  it("calls an operation on a computer through the SDK, end to end over MCP", async () => {
    const client = await connect(["system.read", "terminal.list"]);
    const listed = (await client.listTools()).tools.map((tool) => tool.name);
    expect(listed).toEqual(registryTools({ scopes: ["system.read", "terminal.list"] }).map((tool) => tool.name));
    const tool = (await client.listTools()).tools.find((t) => t.name === "terminal_tabs_list")!;
    expect(tool.title).toBe("matrix · terminal.tabs.list");
    const result = await client.callTool({ name: "terminal_tabs_list", arguments: { computer: "primary" } });
    const body = JSON.parse((result.content as { text: string }[])[0]!.text);
    expect(body).toMatchObject({ ok: true, computer: "primary", result: { workspaces: [{ tabs: [{ ref: { workspaceId: WS, tabId: TAB } }] }] } });
    const describe = JSON.parse(((await client.callTool({ name: "system_describe", arguments: {} })).content as { text: string }[])[0]!.text);
    expect(describe.result.version).toBe("4.2.0");
  });

  it("keeps all legacy tools when an owner session starts MCP", async () => {
    const client = await connect(null);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining([...LEGACY_TOOL_NAMES, "system_describe"]));
    await client.close();
  });

  it("refuses bad input with a fixed message", async () => {
    const client = await connect(null);
    const result = await client.callTool({ name: "terminal_tabs_list", arguments: { computer: "Not A Slot!" } });
    expect(result.isError).toBe(true);
  });
});
