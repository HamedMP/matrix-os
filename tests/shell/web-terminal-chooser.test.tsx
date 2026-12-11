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

import { ComputerBindingContext, createBindingRequest, createComputerBindingStore, type ComputerBinding, type ComputerTransport } from "@matrix-os/ui/computers";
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

function Harness({ onManage, onPlainShell = vi.fn() }: { onManage: () => void; onPlainShell?: () => void }) {
  const chooser = useWebTerminalChooser({ onManage, onPlainShell });
  const sections = [{ id: "start", items: [{ id: "new-terminal", label: "New terminal", onSelect: vi.fn(), ...(chooser ? { panel: chooser } : {}) }] }];
  return <Menu sections={sections} label="New" trigger={<button type="button">New…</button>} />;
}

async function pickNewTerminal() {
  fireEvent.keyDown(screen.getByRole("button", { name: "New…" }), { key: "ArrowDown" });
  await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "New terminal" })); });
}

describe("Web 25.1 chooser", () => {
  // t1jb: a binding still connecting (or unreachable) must not silently skip the chooser; signed out keeps the plain path.
  it("opens a plain terminal only when signed out", () => {
    const store = createComputerBindingStore({ status: "unbound", computerId: "gw", reason: "signed_out" });
    const { result } = renderHook(() => useWebTerminalChooser({ onManage: vi.fn(), onPlainShell: vi.fn() }), {
      wrapper: ({ children }) => <ComputerBindingContext.Provider value={store}>{children}</ComputerBindingContext.Provider>,
    });
    expect(result.current).toBeUndefined();
  });

  it("while connecting, opens the chooser with a note and a working Shell, then fills in the agents once bound", async () => {
    const store = createComputerBindingStore({ status: "connecting", computerId: "gw" });
    const onPlainShell = vi.fn();
    render(<ComputerBindingContext.Provider value={store}><Harness onManage={vi.fn()} onPlainShell={onPlainShell} /></ComputerBindingContext.Provider>);
    await pickNewTerminal();
    expect(screen.getByText("New terminal on")).toBeInTheDocument();
    expect(screen.getByText(/Connecting to this computer/)).toBeInTheDocument();
    expect(document.querySelector(".st-terminal-chooser-head .st-machine-chip")).toHaveAttribute("data-state", "reconnecting");
    expect(screen.queryByRole("menuitem", { name: /^Claude/ })).toBeNull();
    const bound = boundStore();
    await act(async () => { store.set(bound.current()); });
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Installed"));
  });

  it("says when the computer can't be reached, and Shell still opens a terminal", async () => {
    const store = createComputerBindingStore({ status: "unbound", computerId: "gw", reason: "offline" });
    const onPlainShell = vi.fn();
    render(<ComputerBindingContext.Provider value={store}><Harness onManage={vi.fn()} onPlainShell={onPlainShell} /></ComputerBindingContext.Provider>);
    await pickNewTerminal();
    expect(screen.getByText(/Couldn't reach this computer/)).toBeInTheDocument();
    // t22n: the chip shows the real state (no green dot over "Couldn't reach"), and only one note.
    expect(document.querySelector(".st-terminal-chooser-head .st-machine-chip")).toHaveAttribute("data-state", "offline");
    expect(screen.queryByText("Reconnect to start a terminal")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Shell/ })); });
    expect(onPlainShell).toHaveBeenCalledTimes(1);
  });

  it("lists the bound computer's agents and opens the created pane on that computer", async () => {
    const onManage = vi.fn();
    render(<ComputerBindingContext.Provider value={boundStore()}><Harness onManage={onManage} /></ComputerBindingContext.Provider>);
    await pickNewTerminal();
    expect(screen.getByText("New terminal on")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Installed"));
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Claude/ })); });
    await waitFor(() => expect(openWebAgentRow).toHaveBeenCalledWith({ computerId: "computer:owned-9a7e0001", runtimeSlot: "owned-9a7e0001", workspaceId, tabId, titleHint: "Claude" }, "owned-9a7e0001"));
  });

  it("discards a late inventory from the old binding and opens only the second computer's shell", async () => {
    const firstLifetime = new AbortController();
    const firstTarget = { ownerId: "owner", machineId: "machine-main", runtimeSlot: "primary" as const };
    let reply: ((response: Response) => void) | undefined;
    const firstTransport = vi.fn<ComputerTransport>(() => new Promise<Response>((resolve) => { reply = resolve; }));
    const first: ComputerBinding = {
      kind: "hosted", computerId: "computer:primary", generation: 1, signal: firstLifetime.signal, target: firstTarget,
      request: createBindingRequest({ signal: firstLifetime.signal, target: firstTarget, transport: firstTransport }),
    };
    const store = createComputerBindingStore({ status: "bound", binding: first });
    const secondLifetime = new AbortController();
    const secondTarget = { ownerId: "owner", machineId: "machine-laptop", runtimeSlot: "owned-9a7e0001" as const };
    const secondTransport = vi.fn<ComputerTransport>(async (path) => {
      if (path === "/api/agents") return Response.json({ agents: [{ id: "claude", installState: "missing" }] });
      if (path === "/api/terminal/workspaces/ensure") return Response.json({ workspace: { id: workspaceId } });
      return Response.json({ tab: { id: tabId } }, { status: 201 });
    });
    const second: ComputerBinding = {
      kind: "hosted", computerId: "computer:owned-9a7e0001", generation: 2, signal: secondLifetime.signal, target: secondTarget,
      request: createBindingRequest({ signal: secondLifetime.signal, target: secondTarget, transport: secondTransport }),
    };
    render(<ComputerBindingContext.Provider value={store}><Harness onManage={vi.fn()} /></ComputerBindingContext.Provider>);
    await pickNewTerminal();
    await waitFor(() => expect(firstTransport).toHaveBeenCalledOnce());
    fireEvent.keyDown(screen.getByText("New terminal on"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("New terminal on")).toBeNull());
    act(() => { firstLifetime.abort(); store.set({ status: "bound", binding: second }); });
    await pickNewTerminal();
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Not installed"));
    await act(async () => { reply?.(Response.json({ agents: [{ id: "claude", installState: "installed" }] })); });
    expect(firstTransport.mock.calls[0]?.[1].signal.aborted).toBe(true);
    expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Not installed");
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Shell/ })); });
    await waitFor(() => expect(openWebAgentRow).toHaveBeenCalledWith({ computerId: second.computerId, runtimeSlot: secondTarget.runtimeSlot, workspaceId, tabId }, secondTarget.runtimeSlot));
    expect(firstTransport.mock.calls.map(([path]) => path)).toEqual(["/api/agents"]);
    expect(secondTransport.mock.calls.map(([path]) => path)).toEqual(["/api/agents", "/api/terminal/workspaces/ensure", `/api/terminal/workspaces/${workspaceId}/tabs`]);
    secondLifetime.abort();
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
