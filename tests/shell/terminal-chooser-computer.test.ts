import { describe, expect, it, vi } from "vitest";
import { createBindingRequest, type ComputerBinding } from "../../packages/ui/src/computers/computer-binding";
import { bindTerminalChooser } from "../../packages/ui/src/terminal/agent-launch";

const workspaceId = `tws_${"a".repeat(32)}`;
const tabId = `tt_${"b".repeat(32)}`;

function computer(runtimeSlot: string) {
  const controller = new AbortController();
  const target = { ownerId: "owner", machineId: `machine-${runtimeSlot}`, runtimeSlot };
  const transport = vi.fn(async (path: string) => {
    if (path === "/api/agents") return Response.json({ agents: [{ id: "claude", installState: "installed" }] });
    if (path === "/api/terminal/workspaces/ensure") return Response.json({ workspace: { id: workspaceId } });
    return Response.json({ tab: { id: tabId } }, { status: 201 });
  });
  const binding: ComputerBinding = {
    kind: "hosted", computerId: `computer:${runtimeSlot}`, generation: 1, signal: controller.signal, target,
    request: createBindingRequest({ signal: controller.signal, target, transport }),
  };
  return { binding, transport, controller };
}

describe("Studio terminal chooser computer", () => {
  it("uses the chosen computer for inventory, ensure and a managed launch, including the returned pane's computer", async () => {
    const main = computer("primary");
    const laptop = computer("laptop");
    expect(bindTerminalChooser(laptop.binding.computerId, main.binding)).toBeNull();
    const chooser = bindTerminalChooser(laptop.binding.computerId, laptop.binding)!;
    await expect(chooser.inventory()).resolves.toEqual([{ id: "claude", installState: "installed" }]);
    await expect(chooser.create("claude")).resolves.toEqual({ computerId: laptop.binding.computerId, runtimeSlot: "laptop", workspaceId, tabId });
    expect(main.transport).not.toHaveBeenCalled();
    expect(laptop.transport.mock.calls.map(([path]) => path)).toEqual([
      "/api/agents", "/api/terminal/workspaces/ensure", `/api/terminal/workspaces/${workspaceId}/tabs`,
    ]);
    expect(laptop.transport).toHaveBeenLastCalledWith(`/api/terminal/workspaces/${workspaceId}/tabs`, expect.objectContaining({
      method: "POST", body: JSON.stringify({ name: "Claude", cwd: "", managedLaunch: { harness: "claude" } }),
    }));
    laptop.controller.abort();
  });

  it("never creates on another computer when selection changes during ensure", async () => {
    const laptop = computer("laptop");
    laptop.transport.mockImplementationOnce(async () => {
      laptop.controller.abort();
      return Response.json({ workspace: { id: workspaceId } });
    });
    const chooser = bindTerminalChooser(laptop.binding.computerId, laptop.binding)!;
    await expect(chooser.create("shell")).rejects.toMatchObject({ name: "AbortError" });
    expect(laptop.transport).toHaveBeenCalledTimes(1);
  });

  it("creates a shell without a startup command and withholds a stale attachment handoff", async () => {
    const laptop = computer("laptop");
    const viewer = new AbortController();
    laptop.transport.mockImplementationOnce(async () => Response.json({ workspace: { id: workspaceId } }));
    laptop.transport.mockImplementationOnce(async () => {
      viewer.abort();
      return Response.json({ tab: { id: tabId } }, { status: 201 });
    });
    const chooser = bindTerminalChooser(laptop.binding.computerId, laptop.binding)!;
    await expect(chooser.create("shell", viewer.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(laptop.transport).toHaveBeenLastCalledWith(`/api/terminal/workspaces/${workspaceId}/tabs`, expect.objectContaining({
      method: "POST", body: JSON.stringify({ name: "Terminal", cwd: "" }),
    }));
    laptop.controller.abort();
  });
});
