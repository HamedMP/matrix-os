// @vitest-environment jsdom
// D63: Electron's Agents inbox binds every authorized inventory row to its own slot client
// (`matrixClientFor(api.forRuntime(slot))`) and WS-2's row-bound socket, not only the selected computer.
// Owner sign-out drops the rows and aborts their lifetime.
import { describe, expect, it, vi } from "vitest";

const rows = [
  { handle: "owner", runtimeSlot: "primary", label: "Main computer", gatewayPath: "/vm/owner" },
  { handle: "owner", runtimeSlot: "build-server", label: "Build server", gatewayPath: "/vm/owner?runtime=build-server" },
];
const slotApis = new Map<string, object>();
const api = { forRuntime: vi.fn((slot: string) => { const scoped = { slot }; slotApis.set(slot, scoped); return scoped; }) };
const socketSignals: AbortSignal[] = [];
const sdkFor = vi.fn((target: object) => ({ target, computers: { list: async () => ({ items: rows, nextCursor: null }) } }));
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({
  matrixClientFor: sdkFor,
  desktopAgentsSocketFor: vi.fn((_host: string, row: { runtimeSlot: string }, signal: AbortSignal) => { socketSignals.push(signal); return async () => `wss://matrix.test/${row.runtimeSlot}`; }),
}));
const created: Array<{ slot: unknown }> = [];
vi.mock("@matrix-os/ui/agents", async (original) => ({
  ...(await original<typeof import("@matrix-os/ui/agents")>()),
  createAgentsClient: vi.fn((_transport: unknown, slot: unknown) => { created.push({ slot }); return { slot }; }),
}));

const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
useConnection.setState({ status: "signed-in", userId: "owner", platformHost: "https://matrix.test", runtimeSlot: "primary", authGeneration: 1, api: api as never });
const { desktopAgentsInbox } = await import("../../desktop/src/renderer/src/features/agents/shared");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("desktop Agents inventory binding", () => {
  it("binds one slot client and socket per inventory row, then drops them on sign-out", async () => {
    const reset = vi.spyOn(desktopAgentsInbox, "reset");
    useConnection.setState({ authGeneration: 2 });
    await flush();
    const computers = reset.mock.calls.at(-1)![0]();
    expect(computers.map((computer) => [computer.computerId, computer.name])).toEqual([["primary", "Main computer"], ["build-server", "Build server"]]);
    expect(api.forRuntime).toHaveBeenCalledWith("build-server");
    expect(sdkFor).toHaveBeenCalledWith(slotApis.get("build-server"));
    expect((computers[1]!.client as unknown as { slot: { target: object } }).slot.target).toBe(slotApis.get("build-server"));
    const lifetime = socketSignals.at(-1)!;
    expect(lifetime.aborted).toBe(false);

    useConnection.setState({ status: "signed-out", userId: null, api: null });
    expect(lifetime.aborted).toBe(true);
    expect(reset.mock.calls.at(-1)![0]().map((computer) => computer.computerId)).toEqual(["primary"]);
  });
});
