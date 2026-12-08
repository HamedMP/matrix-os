import { describe, expect, it, vi } from "vitest";
import { McpServerSummarySchema, type McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { registerApiStudioCommands, type ApiCommandHost, type StudioCommandSpec } from "../../packages/ui/src/studio-commands";

const server = (over: Partial<McpServerSummary>) => McpServerSummarySchema.parse({ id: "s1", name: "Linear", host: null, status: "ready", enabled: true, toolCount: 3, reason: null, ...over });
function setup(over: Partial<ApiCommandHost> = {}) {
  const commands = new Map<string, StudioCommandSpec>();
  const host: ApiCommandHost = {
    openSettings: vi.fn(), openViewPicker: vi.fn(), launchView: vi.fn(), viewList: () => null, notify: vi.fn(),
    listMcpServers: vi.fn().mockResolvedValue({ items: [] }), retryMcpServer: vi.fn(), ...over,
  };
  registerApiStudioCommands((command) => { expect(commands.has(command.id)).toBe(false); commands.set(command.id, command); }, host);
  return { commands, host };
}

describe("WS-2 ⌘K commands (spec 2773 keyboard-first)", () => {
  it("registers the eight spec commands behind studio_v2_api", () => {
    const { commands } = setup();
    expect([...commands.values()].map((c) => c.title)).toEqual(expect.arrayContaining([
      "Switch view…", "Switch to Studio", "Install view from Git URL…", "Apply theme…", "New access token…", "Revoke token…",
      "Open external agent activity", "Retry MCP server",
    ]));
    expect([...commands.values()].every((c) => c.flag === "studio_v2_api")).toBe(true);
  });

  it("opens the right Settings sections and the picker", async () => {
    const { commands, host } = setup();
    await commands.get("ws2.tokens.new")!.run();
    await commands.get("ws2.themes.apply")!.run();
    await commands.get("ws2.views.switch")!.run();
    expect(host.openSettings).toHaveBeenNthCalledWith(1, "connect-agent");
    expect(host.openSettings).toHaveBeenNthCalledWith(2, "appearance");
    expect(host.openViewPicker).toHaveBeenCalled();
  });

  // Fault: ⌘K opens a view the owner disabled.
  it("launches through resolveLaunchView", async () => {
    const { commands, host } = setup({
      viewList: () => ({ items: [{ id: "desktop", title: "Desktop", description: "d", icon: "app", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", enabled: false, isDefault: false, permissions: [], state: "disabled", skin: false }], excluded: [] }),
    });
    await commands.get("ws2.views.open.desktop")!.run();
    expect(host.launchView).toHaveBeenCalledWith("studio");
    expect(host.notify).toHaveBeenCalled();
  });

  it("retries only failed, retryable servers and reports the outcome", async () => {
    const retryMcpServer = vi.fn().mockResolvedValue({ server: server({}) });
    const { commands, host } = setup({
      listMcpServers: vi.fn().mockResolvedValue({ items: [server({}), server({ id: "s2", status: "unavailable", toolCount: null, reason: "unreachable" }), server({ id: "s3", status: "auth_required", reason: "auth_expired" })] }),
      retryMcpServer,
    });
    await commands.get("ws2.mcp.retry")!.run();
    expect(retryMcpServer).toHaveBeenCalledTimes(1);
    expect(retryMcpServer).toHaveBeenCalledWith("s2");
    expect(host.notify).toHaveBeenCalledWith("Reconnected 1 MCP server.");
  });
});
