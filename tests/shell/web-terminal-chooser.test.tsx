// @vitest-environment jsdom
// Web's New… › New terminal opens 25.1 on the computer this document is bound to (t1jb): rows come from that
// computer's inventory, a launch opens the pane WS-1's create returned through the Agents row handoff, and Manage
// agents opens Settings › Agents & providers. Faults caught: a chooser offered with no live binding (New terminal must
// then open a plain terminal as before), a pane opened on another computer, and a failed launch with no message.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const openWebAgentRow = vi.fn();
const toastError = vi.fn();
vi.mock("@/components/agents/open-web-agent-row", () => ({ openWebAgentRow: (...args: unknown[]) => openWebAgentRow(...args) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: (...args: unknown[]) => toastError(...args) }) }));

import { ComputerBindingContext, createBindingRequest, createComputerBindingStore, type ComputerBinding } from "@matrix-os/ui/computers";
import { Menu } from "@matrix-os/ui/studio";
import { useWebTerminalChooser } from "../../shell/src/components/studio/use-web-terminal-chooser";

afterEach(() => { cleanup(); openWebAgentRow.mockReset(); toastError.mockReset(); });

const workspaceId = `tws_${"a".repeat(32)}`;
const tabId = `tt_${"b".repeat(32)}`;

function boundStore(fail = false) {
  const controller = new AbortController();
  const target = { ownerId: "owner", machineId: "machine-laptop", runtimeSlot: "owned-9a7e0001" };
  const transport = vi.fn(async (path: string) => {
    if (path === "/api/agents") return Response.json({ agents: [{ id: "claude", installState: "installed" }] });
    if (fail) return new Response("no", { status: 503 });
    if (path === "/api/terminal/workspaces/ensure") return Response.json({ workspace: { id: workspaceId } });
    return Response.json({ tab: { id: tabId } }, { status: 201 });
  });
  const binding: ComputerBinding = {
    kind: "hosted", computerId: "computer:owned-9a7e0001", generation: 1, signal: controller.signal, target,
    request: createBindingRequest({ signal: controller.signal, target, transport: transport as never }),
  };
  return createComputerBindingStore({ status: "bound", binding });
}

function Harness({ onManage }: { onManage: () => void }) {
  const chooser = useWebTerminalChooser({ onManage });
  const sections = [{ id: "start", items: [{ id: "new-terminal", label: "New terminal", onSelect: vi.fn(), ...(chooser ? { panel: chooser } : {}) }] }];
  return <Menu sections={sections} label="New" trigger={<button type="button">New…</button>} />;
}

async function pickNewTerminal() {
  fireEvent.keyDown(screen.getByRole("button", { name: "New…" }), { key: "ArrowDown" });
  await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "New terminal" })); });
}

describe("Web 25.1 chooser", () => {
  it("offers no chooser without a bound computer", () => {
    const store = createComputerBindingStore({ status: "connecting", computerId: "gw" });
    const { result } = renderHook(() => useWebTerminalChooser({ onManage: vi.fn() }), {
      wrapper: ({ children }) => <ComputerBindingContext.Provider value={store}>{children}</ComputerBindingContext.Provider>,
    });
    expect(result.current).toBeUndefined();
  });

  it("lists the bound computer's agents and opens the created pane on that computer", async () => {
    const onManage = vi.fn();
    render(<ComputerBindingContext.Provider value={boundStore()}><Harness onManage={onManage} /></ComputerBindingContext.Provider>);
    await pickNewTerminal();
    expect(screen.getByText("New terminal on")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Installed"));
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Claude/ })); });
    await waitFor(() => expect(openWebAgentRow).toHaveBeenCalledWith({ computerId: "computer:owned-9a7e0001", runtimeSlot: "owned-9a7e0001", workspaceId, tabId }, "owned-9a7e0001"));
  });

  it("says so when the launch fails, and Manage agents opens Settings", async () => {
    const onManage = vi.fn();
    render(<ComputerBindingContext.Provider value={boundStore(true)}><Harness onManage={onManage} /></ComputerBindingContext.Provider>);
    await pickNewTerminal();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Shell/ })); });
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Couldn't start that terminal."));
    expect(openWebAgentRow).not.toHaveBeenCalled();
    await waitFor(() => {
      fireEvent.keyDown(screen.getByRole("button", { name: "New…" }), { key: "ArrowDown" });
      expect(screen.getByRole("menuitem", { name: "New terminal" })).toBeInTheDocument();
    });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "New terminal" })); });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Manage agents…/ })); });
    expect(onManage).toHaveBeenCalledTimes(1);
  });
});
