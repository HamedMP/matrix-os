import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, expect, it, vi } from "vitest";
import { mcpCommand } from "../../packages/sync-client/src/cli/commands/mcp.js";
import { cliApiConnection } from "../../packages/sync-client/src/cli/api-client.js";

vi.mock(import("../../packages/sync-client/src/cli/api-client.js"), async (importOriginal) => ({
  ...await importOriginal(), cliApiConnection: vi.fn(),
}));
const serve = (mcpCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).serve!;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

it("exits before connecting stdio when the scoped token exchange fails", async () => {
  vi.stubEnv("MATRIX_TOKEN", "test-token");
  vi.mocked(cliApiConnection).mockRejectedValue(new Error("private exchange detail"));
  const connect = vi.spyOn(McpServer.prototype, "connect").mockResolvedValue();
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await serve.run({ args: { profile: "owner-profile" } });
  expect(process.exitCode).toBe(1);
  expect(connect).not.toHaveBeenCalled();
  expect(stderr).toHaveBeenCalledExactlyOnceWith("Matrix MCP token authentication failed.");
});
