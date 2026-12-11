// @vitest-environment jsdom
// 25.1 on a real computer: the chooser reads the selected computer's inventory when it opens and starts terminals there
// through WS-1's bindTerminalChooser; the host only opens the returned pane. Faults caught: rows that never leave
// Checking…, a failed inventory that blocks every agent, a launch on another computer than the one the menu opened
// for, a pane opened after a failed create, and an inventory read left running after the menu closes.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { createBindingRequest, type ComputerBinding, type ComputerTransport } from "../../packages/ui/src/computers/computer-binding";
import { hostedTerminalChooserSource, SourcedTerminalChooserMenu, type TerminalChooserComputer } from "@matrix-os/ui/studio";

afterEach(cleanup);

const workspaceId = `tws_${"a".repeat(32)}`;
const tabId = `tt_${"b".repeat(32)}`;
const laptop: TerminalChooserComputer = { id: "computer:laptop", name: "QA Laptop", kind: "owned", connection: "connected" };

function hosted(agents: (path: string, init: { signal?: AbortSignal }) => Promise<Response>) {
  const controller = new AbortController();
  const target = { ownerId: "owner", machineId: "machine-laptop", runtimeSlot: "laptop" };
  const transport = vi.fn<ComputerTransport>(async (path, init) => {
    if (path === "/api/agents") return agents(path, init);
    if (path === "/api/terminal/workspaces/ensure") return Response.json({ workspace: { id: workspaceId } });
    return Response.json({ tab: { id: tabId } }, { status: 201 });
  });
  const binding: ComputerBinding = {
    kind: "hosted", computerId: "computer:laptop", generation: 1, signal: controller.signal, target,
    request: createBindingRequest({ signal: controller.signal, target, transport }),
  };
  return { binding, transport, controller };
}

async function open() {
  fireEvent.keyDown(screen.getByRole("button", { name: "New terminal here" }), { key: "ArrowDown" });
  await screen.findByText("New terminal on");
}

function mount(binding: ComputerBinding, openPane: (ref: unknown) => void, onError = vi.fn()) {
  render(<SourcedTerminalChooserMenu trigger={<button type="button">New terminal here</button>}
    source={() => hostedTerminalChooserSource(laptop, binding, openPane)} onManage={vi.fn()} onError={onError} />);
  return onError;
}

describe("hosted 25.1 chooser", () => {
  it.each([
    ["claude", "Claude"],
    ["codex", "Codex"],
    ["opencode", "OpenCode"],
    ["pi", "Pi"],
  ] as const)("launches managed %s through the selected computer binding", async (harness, name) => {
    const computer = hosted(async () => Response.json({ agents: [{ id: harness, installState: "installed" }] }));
    const openPane = vi.fn();
    mount(computer.binding, openPane);
    await open();
    const row = () => screen.getByRole("menuitem", { name: new RegExp(`^${name}`) });
    await waitFor(() => expect(row()).toHaveTextContent("Installed"));
    await act(async () => { fireEvent.click(row()); });
    await waitFor(() => expect(openPane).toHaveBeenCalledExactlyOnceWith({
      computerId: laptop.id, runtimeSlot: "laptop", workspaceId, tabId, titleHint: name,
    }));
    const creates = computer.transport.mock.calls.filter(([path]) => path.endsWith("/tabs"));
    expect(creates).toHaveLength(1);
    const [path, request] = creates[0]!;
    expect(path).toBe(`/api/terminal/workspaces/${workspaceId}/tabs`);
    expect(request.method).toBe("POST");
    expect(parseChatExpectedTargetHeader(request.headers[CHAT_EXPECTED_TARGET_HEADER])).toEqual({
      status: "present", target: computer.binding.target,
    });
    expect(JSON.parse(request.body!)).toEqual({ name, cwd: "", managedLaunch: { harness } });
  });

  it("shows the selected computer's inventory and opens the pane it created there", async () => {
    const computer = hosted(async () => Response.json({ agents: [{ id: "claude", installState: "installed" }, { id: "pi", installState: "missing" }] }));
    const openPane = vi.fn();
    mount(computer.binding, openPane);
    await open();
    expect(screen.getByText("QA Laptop")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Installed"));
    expect(screen.getByRole("menuitem", { name: /^Pi/ })).toHaveTextContent("Not installed");
    expect(screen.getByRole("menuitem", { name: /^Codex/ })).toHaveTextContent("Couldn't check");
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Claude/ })); });
    await waitFor(() => expect(openPane).toHaveBeenCalledWith({ computerId: "computer:laptop", runtimeSlot: "laptop", workspaceId, tabId, titleHint: "Claude" }));
    expect(computer.transport.mock.calls.map(([path]) => path)).toEqual(["/api/agents", "/api/terminal/workspaces/ensure", `/api/terminal/workspaces/${workspaceId}/tabs`]);
  });

  it("keeps agents startable when the inventory fails, and reports a failed create without opening anything", async () => {
    const computer = hosted(async () => new Response("no", { status: 503 }));
    computer.transport.mockImplementation(async (path: string) => path === "/api/agents" || path === "/api/terminal/workspaces/ensure"
      ? new Response("no", { status: 503 }) : Response.json({ tab: { id: tabId } }));
    const openPane = vi.fn();
    const onError = mount(computer.binding, openPane);
    await open();
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Couldn't check"));
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Shell/ })); });
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(openPane).not.toHaveBeenCalled();
  });

  it("stops reading the inventory when the menu closes", async () => {
    let seen: AbortSignal | undefined;
    const computer = hosted((_path, init) => { seen = init.signal; return new Promise<Response>(() => undefined); });
    mount(computer.binding, vi.fn());
    await open();
    await waitFor(() => expect(seen).toBeDefined());
    fireEvent.keyDown(screen.getByText("New terminal on"), { key: "Escape" });
    await waitFor(() => expect(seen!.aborted).toBe(true));
  });

  it("offers no chooser for a binding that names another computer", () => {
    const computer = hosted(async () => Response.json({ agents: [] }));
    expect(hostedTerminalChooserSource({ ...laptop, id: "computer:primary" }, computer.binding, vi.fn())).toBeNull();
  });
});
