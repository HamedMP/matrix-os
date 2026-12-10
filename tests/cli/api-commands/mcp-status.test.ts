import { afterEach, describe, expect, it, vi } from "vitest";

const client = {
  mcp: { servers: {
    list: vi.fn(async () => ({ items: [
      { id: "srv_1", name: "Linear", host: "mcp.linear.app", status: "ready", enabled: true, toolCount: 4, reason: null },
      { id: "srv_2", name: "Notes", host: null, status: "unavailable", enabled: true, toolCount: null, reason: "unreachable" },
    ] })),
    retry: vi.fn(async () => ({ attempts: 2, server: { id: "srv_2", name: "Notes", host: null, status: "ready", enabled: true, toolCount: 3, reason: null } })),
  } },
};
vi.mock(import("../../../packages/sync-client/src/cli/api-client.js"), async (importOriginal) => ({
  ...await importOriginal(), cliApiClient: async () => client, cliApiConnection: async () => ({ client, scopes: () => null }),
}));
const { mcpCommand } = await import("../../../packages/sync-client/src/cli/commands/mcp.js");
const sub = mcpCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>;
afterEach(() => vi.restoreAllMocks());

describe("matrix mcp status / retry", () => {
  // Fault: an unreachable server reads as "0 tools".
  it("lists servers with tool counts, and a failed one by its status and reason", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await sub.status!.run({ args: { json: false } });
    const text = log.mock.calls.flat().join("\n");
    expect(text).toContain("4 tools");
    expect(text).toMatch(/srv_2.*unavailable \(unreachable\)/);
    expect(text).not.toContain("0 tools");
  });

  it("retries a server and reports the attempts", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await sub.retry!.run({ args: { json: false, server: "srv_2" } });
    expect(client.mcp.servers.retry).toHaveBeenCalledWith({ serverId: "srv_2" });
    expect(log.mock.calls.flat().join("\n")).toContain("Notes: connected, 3 tools after 2 tries");
  });
});
