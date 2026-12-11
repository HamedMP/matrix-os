// @vitest-environment jsdom
// Figma 25.1 Terminal + menu (3127:74396), reached through L7.1 New… › New terminal (t1jb ruling): "New terminal on
// [computer]", Shell, each agent Installed / Not installed, a missing installable agent's Install, Manage agents….
// Faults caught: a launch that lands on a computer selected after the menu opened; a missing agent offered as
// startable; a failed check that blocks every agent; New terminal skipping the chooser or opening it elsewhere.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TabBar, TerminalAgentChooser, TerminalAgentChooserMenu, terminalChooserAgents, useNewMenuSections,
  type TabView, type TerminalChooserAgent, type TerminalChooserComputer,
} from "@matrix-os/ui/studio";

afterEach(cleanup);

const main: TerminalChooserComputer = { id: "computer:primary", name: "Main computer", kind: "matrix", connection: "connected" };
const laptop: TerminalChooserComputer = { id: "computer:owned-9a7e0001", name: "QA Laptop", kind: "owned", connection: "connected" };
const agents: TerminalChooserAgent[] = [
  { id: "claude", label: "Claude", state: "installed" },
  { id: "codex", label: "Codex", state: "installed" },
  { id: "pi", label: "Pi", state: "missing" },
  { id: "antigravity", label: "Antigravity", state: "missing", installable: true, installNote: "official installer, about 40 s" },
];

function handlers() {
  return { onShell: vi.fn(), onStart: vi.fn(), onInstall: vi.fn(), onManage: vi.fn() };
}

async function openChooser(props: Partial<React.ComponentProps<typeof TerminalAgentChooserMenu>> = {}) {
  const h = handlers();
  const view = render(<TerminalAgentChooserMenu trigger={<button type="button">New terminal here</button>} computer={main} agents={agents} {...h} {...props} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "New terminal here" }), { key: "ArrowDown" });
  await screen.findByText("New terminal on");
  return { ...h, rerender: view.rerender, handlers: h };
}

describe("Terminal agent chooser (25.1)", () => {
  it("names the computer and lists Shell, the agents with their install state, and Manage agents…", async () => {
    await openChooser({ shellShortcut: "Mod+T" });
    expect(screen.getByText("Main computer")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Shell/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Installed");
    expect(screen.getByRole("menuitem", { name: /^Pi/ })).toHaveTextContent("Not installed");
    expect(screen.getByRole("menuitem", { name: /Antigravity/ })).toHaveTextContent("Not installed · official installer, about 40 s");
    expect(screen.getByRole("menuitem", { name: /^Manage agents…/ })).toHaveTextContent("Settings › Agents & providers");
  });

  it("shows the pinned Herdr marks for available agents and the plain shell", async () => {
    await openChooser({ agents: [...agents, { id: "opencode", label: "OpenCode", state: "installed" }] });
    const marks = [[/^Shell/, "shell"], [/^Claude/, "claude"], [/^Codex/, "codex"], [/^OpenCode/, "opencode"], [/^Pi/, "pi"], [/Antigravity/, "antigravity"]] as const;
    for (const [name, mark] of marks) {
      expect(screen.getByRole("menuitem", { name }).querySelector(`[data-herdr-agent="${mark}"]`)).not.toBeNull();
    }
  });

  it("starts, installs and manages on the computer it opened for; a missing agent with no installer can't start", async () => {
    const h = await openChooser();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Claude/ })); });
    expect(h.onStart).toHaveBeenCalledWith("computer:primary", "claude");
    await openChooserAgain();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Install Antigravity" })); });
    expect(h.onInstall).toHaveBeenCalledWith("computer:primary", "antigravity");
    await openChooserAgain();
    expect(screen.getByRole("menuitem", { name: /^Pi/ })).toHaveAttribute("aria-disabled", "true");
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Shell/ })); });
    expect(h.onShell).toHaveBeenCalledWith("computer:primary");
    await openChooserAgain();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Manage agents…/ })); });
    expect(h.onManage).toHaveBeenCalledTimes(1);
  });

  it("stays bound to the computer it opened for when the selection changes while open", async () => {
    const h = await openChooser();
    h.rerender(<TerminalAgentChooserMenu trigger={<button type="button">New terminal here</button>} computer={laptop} agents={agents} {...h.handlers} />);
    expect(screen.getByText("Main computer")).toBeInTheDocument();
    // The facts now describe another computer: this opening shows them as being checked, not as Main's.
    expect(screen.getByRole("menuitem", { name: /^Claude/ })).toHaveTextContent("Checking…");
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Claude/ })); });
    expect(h.onStart).toHaveBeenCalledWith("computer:primary", "claude");
  });

  // t22n nit: an offline computer can't start a terminal, so its rows say so instead of failing after the click.
  it("disables Shell and the agents on an offline computer, keeping Manage agents", async () => {
    const h = await openChooser({ computer: { ...main, connection: "offline" } });
    expect(screen.getByText("Reconnect to start a terminal")).toBeInTheDocument();
    for (const name of [/^Shell/, /^Claude/, /Antigravity/]) expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Manage agents…/ })); });
    expect(h.onManage).toHaveBeenCalledTimes(1);
  });

  it("keeps agents startable while checking or when the check failed", async () => {
    const h = await openChooser({ agents: [{ id: "codex", label: "Codex", state: "checking" }, { id: "opencode", label: "OpenCode", state: "unknown" }] });
    expect(screen.getByRole("menuitem", { name: /^Codex/ })).toHaveTextContent("Checking…");
    expect(screen.getByRole("menuitem", { name: /^OpenCode/ })).toHaveTextContent("Couldn't check");
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^OpenCode/ })); });
    expect(h.onStart).toHaveBeenCalledWith("computer:primary", "opencode");
  });
});

async function openChooserAgain() {
  await waitFor(() => expect(screen.queryByText("New terminal on")).not.toBeInTheDocument());
  await waitFor(() => {
    fireEvent.keyDown(screen.getByRole("button", { name: "New terminal here" }), { key: "ArrowDown" });
    expect(screen.getByText("New terminal on")).toBeInTheDocument();
  });
}

describe("New… › New terminal opens the chooser in place (t1jb)", () => {
  const tabs: TabView[] = [{ id: "a", title: "Terminal", kind: "terminal", computer: { name: "Main computer", kind: "matrix", connection: "connected" } }];

  it("swaps the New… menu for the chooser at the same +, and reopens as the New… menu", async () => {
    const h = handlers();
    const newTerminal = vi.fn();
    const { result } = renderHook(() => useNewMenuSections({
      isFlagOn: () => false,
      newChat: { run: vi.fn() },
      newTerminal: { run: newTerminal, chooser: () => <TerminalAgentChooser computer={main} agents={agents} {...h} /> },
    }));
    render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} newMenu={result.current} />);
    const plus = screen.getByRole("button", { name: "New…" });
    fireEvent.keyDown(plus, { key: "ArrowDown" });
    await act(async () => { fireEvent.click(await screen.findByRole("menuitem", { name: "New terminal" })); });
    expect(newTerminal).not.toHaveBeenCalled();
    expect(screen.getByText("New terminal on")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "New chat" })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Codex/ })); });
    expect(h.onStart).toHaveBeenCalledWith("computer:primary", "codex");
    expect(screen.queryByText("New terminal on")).not.toBeInTheDocument();

    // Reopening right after a close can land while the menu is still leaving; retry the key until it opens.
    await waitFor(() => {
      fireEvent.keyDown(plus, { key: "ArrowDown" });
      expect(screen.getByRole("menuitem", { name: "New chat" })).toBeInTheDocument();
    });
    expect(screen.queryByText("New terminal on")).not.toBeInTheDocument();
  });
});

// Hosts turn a computer's catalog and inventory into rows the same way (WS-1: omitted agents are unknown; WS-4: a row
// only for an agent the catalog offers, so Antigravity appears only once its launcher and installer are carried).
describe("terminalChooserAgents", () => {
  it("orders the offered agents as Figma, checks while the inventory is pending, and treats omitted ones as unknown", () => {
    expect(terminalChooserAgents({ offered: ["pi", "claude", "hermes", "codex", "opencode"], states: null }).map((a) => [a.label, a.state])).toEqual([
      ["Claude", "checking"], ["Codex", "checking"], ["OpenCode", "checking"], ["Pi", "checking"], ["Hermes", "checking"],
    ]);
    expect(terminalChooserAgents({ offered: ["claude", "codex", "pi"], states: { claude: "installed", pi: "missing" } }).map((a) => a.state))
      .toEqual(["installed", "unknown", "missing"]);
  });

  it("offers Install only for agents with an installer, and no Antigravity row unless the catalog has it", () => {
    const rows = terminalChooserAgents({ offered: ["claude", "antigravity"], states: { claude: "missing", antigravity: "missing" }, installers: { antigravity: "official installer, about 40 s" } });
    expect(rows).toEqual([
      { id: "claude", label: "Claude", state: "missing" },
      { id: "antigravity", label: "Antigravity", state: "missing", installable: true, installNote: "official installer, about 40 s" },
    ]);
    expect(terminalChooserAgents({ offered: ["claude", "codex"], states: {} }).some((a) => a.id === "antigravity")).toBe(false);
  });
});
