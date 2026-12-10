// @vitest-environment jsdom
// Electron's 25.1 chooser on This computer: rows from the login-shell check (local-terminal:agents, aa54a2d465) and
// launches through local-terminal:create with the chosen agent. Faults caught: an agent launch that opens a plain
// shell, a failed check that blocks every agent, and a Matrix-only agent (Hermes) offered on This computer.
import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const openTab = vi.fn();
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@desktop/renderer/src/stores/tabs", () => ({ useTabs: { getState: () => ({ openTab, openTabInBackground: openTab }) } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
const openNewStudioTerminal = vi.fn();
vi.mock("@desktop/renderer/src/features/studio/studio-actions", () => ({ openNewStudioTerminal: (...args: unknown[]) => openNewStudioTerminal(...args) }));

import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ComputerBindingContext, createComputerBindingStore } from "@matrix-os/ui/computers";
import { Menu } from "@matrix-os/ui/studio";
import { localTerminalChooserSource, useDesktopTerminalChooser } from "@desktop/renderer/src/features/studio/desktop-terminal-chooser";
import { openLocalTerminalTab } from "@desktop/renderer/src/features/terminal/open-single-terminal-tab";

afterEach(() => { cleanup(); invoke.mockReset(); openTab.mockReset(); openNewStudioTerminal.mockReset(); });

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
  it("asks local-terminal:create for that agent and names the tab after it", async () => {
    invoke.mockResolvedValue({ status: "ready", id: "lt_1" });
    await expect(openLocalTerminalTab(undefined, { agent: "opencode" })).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30, agent: "opencode" });
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "terminal", title: "OpenCode" }));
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
