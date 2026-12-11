// @vitest-environment jsdom
// Electron's 25.1 chooser on This computer: rows from the login-shell check (local-terminal:agents, aa54a2d465) and
// launches through local-terminal:create with the chosen agent. Faults caught: an agent launch that opens a plain
// shell, a failed check that blocks every agent, and a Matrix-only agent (Hermes) offered on This computer.
import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const openTab = vi.fn();
const openTabInBackground = vi.fn();
const requestTerminalSession = vi.fn();
const activateSurface = vi.fn();
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@desktop/renderer/src/stores/tabs", () => ({ useTabs: { getState: () => ({ openTab, openTabInBackground, requestTerminalSession }) } }));
vi.mock("@desktop/renderer/src/stores/desktop-surfaces", () => ({ useDesktopSurfaces: { getState: () => ({ activateSurface }) } }));
vi.mock("@desktop/renderer/src/stores/connection", () => ({ useConnection: { getState: () => ({
  status: "signed-in", userId: "user_owner", runtimeSlot: "primary",
}) } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
const openNewStudioTerminal = vi.fn();
vi.mock("@desktop/renderer/src/features/studio/studio-actions", () => ({ openNewStudioTerminal: (...args: unknown[]) => openNewStudioTerminal(...args) }));

import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ComputerBindingContext, createComputerBindingStore } from "@matrix-os/ui/computers";
import { Menu, SourcedTerminalChooserMenu } from "@matrix-os/ui/studio";
import { localTerminalChooserSource, useDesktopRowTerminalChooser, useDesktopTerminalChooser } from "@desktop/renderer/src/features/studio/desktop-terminal-chooser";
import { openLocalTerminalTab } from "@desktop/renderer/src/features/terminal/open-single-terminal-tab";
import { toast } from "sonner";

afterEach(() => {
  cleanup();
  invoke.mockReset();
  openTab.mockReset();
  openTabInBackground.mockReset();
  openNewStudioTerminal.mockReset();
  vi.mocked(toast.error).mockClear();
});

const thisComputer = { id: "local", name: "This computer", kind: "local" as const, connection: "connected" as const };

describe("Electron This computer chooser source", () => {
  it("offers the shell-startable agents with what the login shell finds", async () => {
    const source = localTerminalChooserSource(thisComputer, {
      agents: async () => ({ status: "ready", agents: { claude: true, codex: false, opencode: true, pi: false } }),
      open: vi.fn(),
    });
    expect(source.offered).toEqual(["claude", "codex", "opencode", "pi"]);
    await expect(source.inventory(new AbortController().signal)).resolves.toEqual({ claude: "installed", codex: "missing", opencode: "installed", pi: "missing" });
  });

  it("leaves every agent unknown (startable) when the check can't run", async () => {
    const source = localTerminalChooserSource(thisComputer, { agents: async () => ({ status: "unavailable" }), open: vi.fn() });
    await expect(source.inventory(new AbortController().signal)).resolves.toEqual({});
  });

  it("starts the chosen agent, or a plain shell, through the local create", async () => {
    const open = vi.fn(async () => true);
    const source = localTerminalChooserSource(thisComputer, { agents: vi.fn(), open });
    await source.create("pi");
    await source.create("shell");
    expect(open.mock.calls).toEqual([[undefined, { agent: "pi" }], [undefined, {}]]);
  });
});

describe("openLocalTerminalTab with an agent", () => {
  it.each([
    ["claude", "Claude"],
    ["codex", "Codex"],
    ["opencode", "OpenCode"],
    ["pi", "Pi"],
  ] as const)("asks local-terminal:create for %s and activates the returned terminal", async (agent, title) => {
    invoke.mockResolvedValue({ status: "ready", id: "lt_1" });
    await expect(openLocalTerminalTab(undefined, { agent })).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("local-terminal:create", { cols: 100, rows: 30, agent });
    expect(openTab).toHaveBeenCalledExactlyOnceWith({ kind: "terminal", title, sessionName: "local:lt_1" });
  });

  it("retries the chosen agent in the background if the user moved on", async () => {
    invoke.mockResolvedValueOnce({ status: "unavailable" }).mockResolvedValueOnce({ status: "ready", id: "lt_retry" });
    const background = vi.fn(() => true);
    await expect(openLocalTerminalTab(undefined, { agent: "opencode", background })).resolves.toBe(false);
    expect(openTab).not.toHaveBeenCalled();
    expect(openTabInBackground).not.toHaveBeenCalled();
    const action = vi.mocked(toast.error).mock.lastCall?.[1]?.action;
    if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing retry action");
    await act(async () => { action.onClick(new MouseEvent("click")); });
    const expected = ["local-terminal:create", { cols: 100, rows: 30, agent: "opencode" }];
    expect(invoke.mock.calls).toEqual([expected, expected]);
    expect(openTab).not.toHaveBeenCalled();
    expect(openTabInBackground).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "OpenCode" }));
  });
});

// t1jb: New… › New terminal never skips the chooser silently while the Matrix computer's binding is still connecting
// or unreachable; it says so and Shell opens the plain Studio terminal.
describe("Electron chooser while the Matrix computer's binding is pending", () => {
  function Harness() {
    const chooser = useDesktopTerminalChooser({ target: { kind: "matrix" }, computerId: "computer:primary", onManage: vi.fn(), shellShortcut: "Mod+T" });
    const sections = [{ id: "start", items: [{ id: "new-terminal", label: "New terminal", onSelect: vi.fn(), ...(chooser ? { panel: chooser } : {}) }] }];
    return <Menu sections={sections} label="New" trigger={<button type="button">New…</button>} />;
  }

  it("opens the chooser with a note, and Shell opens the plain Studio terminal", async () => {
    const store = createComputerBindingStore({ status: "connecting", computerId: "computer:primary" });
    render(<ComputerBindingContext.Provider value={store}><Harness /></ComputerBindingContext.Provider>);
    fireEvent.keyDown(screen.getByRole("button", { name: "New…" }), { key: "ArrowDown" });
    await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "New terminal" })); });
    expect(screen.getByText(/Connecting to this computer/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Shell/ })); });
    expect(openNewStudioTerminal).toHaveBeenCalledTimes(1);
  });
});

describe.each(["tab bar", "computer row"] as const)("hosted chooser from the %s", (source) => {
  function Harness() {
    const computerId = "computer:primary";
    const tabBar = useDesktopTerminalChooser({ target: { kind: "matrix" }, computerId, onManage: vi.fn() });
    const row = useDesktopRowTerminalChooser({ onManage: vi.fn() })(computerId);
    const trigger = <button type="button">New…</button>;
    if (source === "computer row" && row) return <SourcedTerminalChooserMenu trigger={trigger} {...row} />;
    return <Menu sections={[{ id: "start", items: [{
      id: "new-terminal", label: "New terminal", onSelect: vi.fn(), panel: tabBar,
    }] }]} label="New" trigger={trigger} />;
  }

  it.each(["Shell", "Claude"])("opens a %s in one Studio pane with its title", async (label) => {
    const workspaceId = `tws_${"1".repeat(32)}`;
    const tabId = `tt_${"2".repeat(32)}`;
    const request = vi.fn(async (path: string) => {
      if (path === "/api/agents") return Response.json({ agents: [{ id: "claude", installState: "installed" }] });
      if (path === "/api/terminal/workspaces/ensure") return Response.json({ workspace: { id: workspaceId } });
      if (path === `/api/terminal/workspaces/${workspaceId}/tabs`) return Response.json({ tab: { id: tabId } }, { status: 201 });
      throw new Error("Unplanned terminal request");
    });
    const store = createComputerBindingStore({ status: "bound", binding: {
      computerId: "computer:primary", kind: "hosted", generation: 1, signal: new AbortController().signal,
      target: { ownerId: "user_owner", runtimeSlot: "primary", machineId: "machine" },
      request,
    } });
    render(<ComputerBindingContext.Provider value={store}><Harness /></ComputerBindingContext.Provider>);
    fireEvent.keyDown(screen.getByRole("button", { name: "New…" }), { key: "ArrowDown" });
    if (source === "tab bar") fireEvent.click(await screen.findByRole("menuitem", { name: "New terminal" }));
    await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(`^${label}`) })); });
    expect(request.mock.calls.filter(([path]) => path.endsWith("/tabs"))).toHaveLength(1);
    expect(openTab).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: "terminal", sessionName: `${workspaceId}:${tabId}`, title: label === "Shell" ? "Terminal" : label,
    }));
  });
});
