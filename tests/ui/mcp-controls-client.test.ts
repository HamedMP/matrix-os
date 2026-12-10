import { describe, expect, it, vi } from "vitest";
import { createMcpControlsClient, McpServerConflictError, type McpControlsTransport } from "../../packages/ui/src/mcp-settings/mcp-controls-client";

// WS-2 3g.19 wire (requests/ws2-fid-settings-mcp-controls.md, merged c3b802b71d): built-ins list/set on the selected
// computer, parsed with WS-2's schemas; Turn off reads the server's revision and patches {revision, enabled:false}.
// Faults: an unparsed gateway shape reaching the UI; Turn off sending a stale or missing revision; a 409 that looks
// like a generic failure (the UI must refresh instead).
const builtin = (id: string, enabled = true) => ({ id, name: id, description: "d", enabled, toolCount: enabled ? 3 : 0, status: enabled ? "ready" : "disabled" });
const four = ["matrix-core", "matrix-agents", "matrix-browser", "matrix-memory"].map((id) => builtin(id));

function transport(overrides: Partial<McpControlsTransport> = {}): McpControlsTransport {
  return {
    get: vi.fn(async (path: string) => path.startsWith("/api/studio/mcp/builtins") ? { items: four } : { id: "pg", revision: 7, name: "postgres" }),
    put: vi.fn(async (_path: string, body: unknown) => ({ server: builtin("matrix-memory", (body as { enabled: boolean }).enabled) })),
    patch: vi.fn(async () => ({ id: "pg", revision: 8 })),
    ...overrides,
  };
}

describe("MCP controls client", () => {
  it("lists and sets built-ins through the schema-checked wire", async () => {
    const wire = transport();
    const client = createMcpControlsClient(wire);
    expect((await client.listBuiltins()).map((item) => item.id)).toEqual(["matrix-core", "matrix-agents", "matrix-browser", "matrix-memory"]);
    const saved = await client.setBuiltin("matrix-memory", false);
    expect(wire.put).toHaveBeenCalledWith("/api/studio/mcp/builtins/matrix-memory", { enabled: false });
    expect(saved).toMatchObject({ id: "matrix-memory", enabled: false, status: "disabled" });
  });

  it("rejects a malformed built-in list", async () => {
    const client = createMcpControlsClient(transport({ get: vi.fn(async () => ({ items: four.slice(0, 2) })) }));
    await expect(client.listBuiltins()).rejects.toThrow();
  });

  it("turns a connected server off at its current revision", async () => {
    const wire = transport();
    await createMcpControlsClient(wire).turnOff("pg");
    expect(wire.get).toHaveBeenCalledWith("/api/mcp-servers/pg");
    expect(wire.patch).toHaveBeenCalledWith("/api/mcp-servers/pg", { revision: 7, enabled: false });
  });

  it("refuses an unsafe server id before any request", async () => {
    const wire = transport();
    await expect(createMcpControlsClient(wire).turnOff("../x")).rejects.toThrow();
    expect(wire.get).not.toHaveBeenCalled();
  });

  it("surfaces a stale revision as a conflict", async () => {
    const wire = transport({ patch: vi.fn(async () => { throw new McpServerConflictError(); }) });
    await expect(createMcpControlsClient(wire).turnOff("pg")).rejects.toBeInstanceOf(McpServerConflictError);
  });
});
