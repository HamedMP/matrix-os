import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DESKTOP_LINK_APPROVAL_TIMEOUT_MS, DESKTOP_LINK_CLIENT_TIMEOUT_MS } from "@matrix-os/contracts/desktop-link";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { createMatrixMcpCapabilityRegistry } from "../../packages/gateway/src/chat/matrix-mcp-launch.js";
import { HERDR_CHAT_ROUTE } from "../../packages/gateway/src/chat/herdr-chat-target.js";
import { createHerdrChatTerminalRoute } from "../../packages/gateway/src/chat/herdr-terminal-route.js";
import { createTerminalInputActivity } from "../../packages/gateway/src/terminal-agent/input-activity.js";
import { createIntegrationsMcpServer } from "../../packages/integrations-mcp/src/server.js";

afterEach(() => vi.unstubAllEnvs());

it("lets the selected desktop confirm an attach after the short HTTP deadline", async () => {
  vi.stubEnv("MATRIX_AGENT_INTEGRATIONS_TOKEN", "a".repeat(64));
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:4000");
  vi.stubEnv("MATRIX_HERDR_DESKTOP_LINK", "1");
  const requested = Promise.withResolvers<AbortSignal>();
  const allow = Promise.withResolvers<void>();
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const signal = init.signal!;
    if (JSON.parse(String(init.body)).action === "read") {
      requested.resolve(signal);
      await allow.promise;
      signal.throwIfAborted();
    }
    return Response.json({ result: "selected terminal output" });
  });
  const server = createIntegrationsMcpServer({ toolSurface: "chat-herdr", fetcher });
  const client = new Client({ name: "desktop-approval-deadline", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  vi.useFakeTimers();
  // Node's AbortSignal.timeout uses an internal timer that fake timers cannot advance.
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Deadline elapsed", "TimeoutError")), ms);
    return controller.signal;
  });
  try {
    await Promise.all([server.connect(left), client.connect(right)]);
    const invoke = (name: string, args = {}) => client.callTool({ name, arguments: args });
    expect((await invoke("terminal_list")).isError).toBeFalsy();
    expect(timeout).toHaveBeenLastCalledWith(15_000);

    const read = invoke("terminal_read", { lines: 5 });
    const signal = await requested.promise;
    await vi.advanceTimersByTimeAsync(DESKTOP_LINK_APPROVAL_TIMEOUT_MS - 5_000);
    allow.resolve();
    const result = await read;
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([expect.objectContaining({
      text: expect.stringContaining("selected terminal output"),
    })]);
    expect(signal.aborted).toBe(false);
    expect(timeout).toHaveBeenLastCalledWith(DESKTOP_LINK_CLIENT_TIMEOUT_MS);

    expect((await invoke("terminal_send", { text: "next" })).isError).toBeFalsy();
    expect(timeout).toHaveBeenLastCalledWith(DESKTOP_LINK_CLIENT_TIMEOUT_MS);
    expect((await invoke("terminal_interrupt")).isError).toBeFalsy();
    expect(timeout).toHaveBeenLastCalledWith(DESKTOP_LINK_CLIENT_TIMEOUT_MS);
    expect(fetcher).toHaveBeenCalledTimes(4);

    vi.stubEnv("MATRIX_HERDR_DESKTOP_LINK", "");
    expect((await invoke("terminal_read")).isError).toBeFalsy();
    expect(timeout).toHaveBeenLastCalledWith(15_000);
  } finally {
    allow.resolve();
    timeout.mockRestore();
    vi.useRealTimers();
    await client.close();
    await server.close();
  }
});

it("exposes only the selected terminal through the real MCP and authenticated Gateway, and stops on revoke", async () => {
  const owner = { type: "personal", ownerId: "user_owner" };
  const target = { chatId: "chat_owner", worktreeId: "wt_0123456789abcdef", executionRoot: "/repo/worktree",
    revision: "d".repeat(64), ref: { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: "tt_" + "3".repeat(32) } };
  const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: owner.ownerId });
  const grant = registry.issue({ owner, runId: "run_one", scope: "chat_herdr", fullAccess: true, herdr: target })!;
  const terminal = {
    check: vi.fn(async () => undefined), read: vi.fn(async () => ({ screen: "example output", history: "", lines: 0 })),
    send: vi.fn(async () => ({ sent: true as const, heldMs: 0 })),
    interrupt: vi.fn(async () => ({ pressed: "esc" as const, observed: null })), close: vi.fn(),
  };
  const bindChatTerminal = vi.fn(async () => terminal);
  const app = new Hono();
  app.use("*", authMiddleware("host-fixture", { resolveMatrixMcpRunContext: registry.resolveRunContext }));
  app.route(HERDR_CHAT_ROUTE, createHerdrChatTerminalRoute({ bindChatTerminal }, createTerminalInputActivity()));
  vi.stubEnv("MATRIX_AGENT_INTEGRATIONS_TOKEN", grant.token);
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:4000");
  const server = createIntegrationsMcpServer({ toolSurface: "chat-herdr", fetcher: async (url, init) => app.request(url, init) });
  const client = new Client({ name: "test-herdr-chat", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(left), client.connect(right)]);
    expect(client.getServerVersion()?.name).toBe("matrix-terminal");
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(["terminal_list", "terminal_read", "terminal_send", "terminal_interrupt"]);
    const invoke = (name: string, args = {}) => client.callTool({ name, arguments: args });
    expect((await invoke("terminal_list")).content).toEqual([expect.objectContaining({ text: expect.stringContaining(target.ref.tabId) })]);
    expect((await invoke("terminal_read", { lines: 0 })).content).toEqual([expect.objectContaining({ text: expect.stringContaining("EXTERNAL_UNTRUSTED_CONTENT") })]);
    expect((await invoke("terminal_send", { text: "run tests" })).isError).toBeFalsy();
    expect((await invoke("terminal_interrupt")).isError).toBeFalsy();
    expect(bindChatTerminal).toHaveBeenCalledTimes(1);
    expect(bindChatTerminal).toHaveBeenCalledWith(target.ref, target.executionRoot, expect.objectContaining({ revision: target.revision }));
    const spoof = await app.request(HERDR_CHAT_ROUTE, { method: "POST",
      headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json" },
      body: JSON.stringify({ action: "send", text: "wrong ref", ref: target.ref }) });
    expect(spoof.status).toBe(400);
    grant.revoke();
    expect((await invoke("terminal_send", { text: "too late" })).isError).toBe(true);
    expect(terminal.send.mock.calls).toEqual([["run tests"]]);
  } finally { registry.close(); await client.close(); await server.close(); }
});

it("publishes only read-only candidate tools to an unselected private Chat", async () => {
  const owner = { type: "personal", ownerId: "user_owner" };
  const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: owner.ownerId });
  const grant = registry.issue({ owner, runId: "run_list", scope: "chat_herdr_discovery" })!;
  const app = new Hono().use("*", authMiddleware("host-fixture", { resolveMatrixMcpRunContext: registry.resolveRunContext }));
  const discoverTerminals = vi.fn(async () => ({ machines: [
    { id: "gateway", name: "This computer", online: true, terminals: [{ id: "t1", title: "build", status: null }] },
    { id: "herdr:laptop", name: "Laptop", online: false, terminals: [] },
  ] }));
  app.route(HERDR_CHAT_ROUTE, createHerdrChatTerminalRoute({ discoverTerminals, bindChatTerminal: vi.fn() }, createTerminalInputActivity()));
  vi.stubEnv("MATRIX_AGENT_INTEGRATIONS_TOKEN", grant.token);
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:4000");
  const server = createIntegrationsMcpServer({ toolSurface: "chat-herdr-discovery", fetcher: async (url, init) => app.request(url, init) });
  const client = new Client({ name: "test-inventory", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(left), client.connect(right)]);
    expect(client.getServerVersion()?.name).toBe("matrix-terminal");
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(["terminal_discover", "terminal_inspect", "terminal_recommend"]);
    const invoke = (args: Record<string, unknown>) => client.callTool({ name: "terminal_discover", arguments: args });
    const text = (result: Awaited<ReturnType<typeof invoke>>) => JSON.stringify(result.content);
    expect(text(await invoke({}))).toContain("gateway/t1");
    expect(text(await invoke({ machineQuery: "LaPtOp" }))).toContain("Laptop");
    expect(text(await invoke({ onlineOnly: true }))).not.toContain("Laptop");
    expect(text(await invoke({ machine: "herdr:laptop" }))).toContain("offline");
    expect(text(await invoke({ machine: "herdr:missing" }))).toContain("not_listed");
    expect((await invoke({ machine: "../route" })).isError).toBe(true);
    grant.revoke();
    expect((await invoke({})).isError).toBe(true);
    expect(discoverTerminals).toHaveBeenCalledTimes(5);
  } finally { registry.close(); await client.close(); await server.close(); }
});

it("reads and recommends one same-worktree candidate without sending input or following a changed process", async () => {
  const owner = { type: "personal", ownerId: "user_owner" };
  const registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: owner.ownerId });
  const inspection = { worktreeId: "wt_0123456789abcdef", executionRoot: "/repo/worktree" };
  const grant = registry.issue({ owner, runId: "run_inspect", scope: "chat_herdr_discovery", herdrInspection: inspection })!;
  const revision = "d".repeat(64);
  const row = { id: "t1", tabId: "tt_" + "3".repeat(32), title: "postgres", status: "working" as const, revision };
  const read = vi.fn(async () => ({ screen: "Working on PostgreSQL", history: "Earlier task context", lines: 1 }));
  const send = vi.fn();
  const close = vi.fn();
  const bindChatTerminal = vi.fn(async () => ({ check: vi.fn(), read, send, interrupt: vi.fn(), close }));
  const listForChatControl = vi.fn(async () => ({ available: true, status: "ready" as const, sessions: [row] }));
  const app = new Hono().use("*", authMiddleware("host-fixture", { resolveMatrixMcpRunContext: registry.resolveRunContext }));
  app.route(HERDR_CHAT_ROUTE, createHerdrChatTerminalRoute({ bindChatTerminal, listForChatControl }, createTerminalInputActivity()));
  const invoke = (action: string, address = "gateway/t1") => app.request(HERDR_CHAT_ROUTE, {
    method: "POST", headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json" },
    body: JSON.stringify({ action, address }),
  });
  try {
    expect((await invoke("recommend")).status).toBe(409);
    expect(await (await invoke("inspect")).json()).toMatchObject({
      candidate: { title: row.title, address: "gateway/t1", revision },
      inspection: { state: "read", excerpt: expect.stringContaining("Working on PostgreSQL") },
    });
    expect(bindChatTerminal).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: row.tabId },
      inspection.executionRoot,
      expect.objectContaining({ worktreeId: inspection.worktreeId, revision }),
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(await (await invoke("recommend")).json()).toEqual({
      recommendation: { address: "gateway/t1", title: row.title, revision },
    });
    row.revision = "e".repeat(64);
    expect((await invoke("recommend")).status).toBe(409);
    expect((await invoke("send")).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    grant.revoke();
    expect((await invoke("inspect")).status).toBe(401);
  } finally { registry.close(); }
});
