// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { builtinSurfaceFor } from "../../shell/src/components/desktop/ws9-builtins.js";
import { useCommandStore } from "../../shell/src/stores/commands.js";

const { openWindow } = vi.hoisted(() => ({ openWindow: vi.fn() }));
vi.mock("@/hooks/useWindowManager", () => ({ useWindowManager: { getState: () => ({ openWindow }) } }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "/test-gateway" }));
vi.mock("@/lib/matrix-client", () => ({ getShellMatrixClient: () => ({
  flags: { get: () => true, subscribe: () => () => undefined, loaded: true },
}) }));
vi.mock("@matrix-os/ui/rabbits", async (original) => ({
  ...await original<typeof import("@matrix-os/ui/rabbits")>(),
  createRabbitsClient: () => ({ list: async () => ({ rabbits: [] }) }),
}));
vi.mock("../../shell/src/components/rabbits/RabbitsTab", () => ({ ShellRabbitsTab: () => null }));

describe("Rabbits Web command palette", () => {
  it("opens a canonical Hatch window alongside the existing gallery", async () => {
    await import("../../shell/src/components/rabbits/rabbits-builtin.js");
    await vi.waitFor(() => expect(useCommandStore.getState().commands.has("action:new-rabbit")).toBe(true));
    const commands = useCommandStore.getState().commands;
    commands.get("action:open-rabbits")!.execute();
    commands.get("action:new-rabbit")!.execute();

    expect(openWindow.mock.calls).toEqual([
      ["Rabbits", "__rabbits__", 0],
      ["New rabbit", "__rabbit-hatch__", 0],
    ]);
    expect(builtinSurfaceFor("__rabbit-hatch__")).toBeTruthy();
    expect(builtinSurfaceFor("__rabbits__:hatch")).toBeTruthy();
  });
});
