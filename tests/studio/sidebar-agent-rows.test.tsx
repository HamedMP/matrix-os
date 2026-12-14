// @vitest-environment jsdom
// Sidebar option A, slice 2 rows (Figma 95.1 `3566:282258`, 95.14 `3592:731`).
// Outcome: agent, subagent, split and pane rows read as Figma does, keep the tree's keyboard and open behaviour, and show
// the live process (agent logo, or >_ with the program in grey).
// Faults detected: the chevron opening the terminal instead of folding; an agent row not selected while its terminal is
// open; tree lines missing; a discovered Herdr row opening a terminal; the pane's agent link or the process text missing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, SidebarTree, buildSidebarModel, type SidebarComputerSource, type SidebarAgentSource } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(cleanup);

const inc = (n: number) => `ti_${String(n).padStart(32, "0")}`;
const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "factory", name: "matrix-os" }],
  terminals: [
    { id: "w:t1", title: "factory", status: "working", meta: "6m", projectId: "factory", incarnation: inc(1), agent: "claude" },
    { id: "w:t2", title: "reviewer", status: "working", projectId: "factory", incarnation: inc(2), agent: "codex" },
    { id: "w:t3", title: "gateway", status: "idle", projectId: "factory", incarnation: inc(3), process: "zsh" },
    { id: "w:t4", title: "bun dev", status: "working", projectId: "factory", incarnation: inc(4), process: "bun" },
  ],
  splits: [{ id: "s", originTerminalId: "w:t3", panes: [{ paneId: "p1", terminalId: "w:t3" }, { paneId: "p2", terminalId: "w:t4" }] }],
  herdr: { adoptedLoaded: false, sessions: [{ session: "default", terminals: [] }] },
};
const agent = (nodeId: string, terminalId: string, n: number, extra: Partial<SidebarAgentSource> = {}): SidebarAgentSource => ({
  computerId: "computer:main", runtimeSlot: "primary", nodeId, title: nodeId, status: "working", terminalId, incarnation: inc(n), harness: "claude", live: true, ...extra,
});
const AGENTS = [
  agent("factory", "w:t1", 1),
  agent("reviewer", "w:t2", 2, { parentNodeId: "factory", harness: "codex" }),
  agent("dev", "w:t4", 4),
  agent("ghost", "w:none", 9, { parentNodeId: "factory" }),
  agent("noref", "", 10, { parentNodeId: "factory", terminalId: null }),
];
// Slice 1b: these check row visuals at a fixed depth, so Then by: Status (shelves) is off.
const rows = (collapsed: Record<string, boolean> = {}) => buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space", thenBy: "none" }, { computers: [MAIN], agents: AGENTS, now: Date.now() }, { collapsed }).rows;
const row = (name: RegExp) => screen.getByRole("treeitem", { name });

describe("slice 2 rows", () => {
  it("an agent row: chevron, agent mark, name · project, meta; subagent and split rows in Figma's words", () => {
    render(<SidebarTree rows={rows()} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    const factory = row(/^factory, · matrix-os, 6m$/);
    expect(factory).toHaveAttribute("aria-expanded", "true");
    expect(factory).toHaveAttribute("aria-level", "2");
    expect(factory.querySelector(".st-row-chevron")).not.toBeNull();
    expect(within(factory).getByRole("img", { name: "Claude Code" })).toBeVisible();
    const reviewer = row(/^reviewer, subagent$/);
    expect(reviewer).toHaveTextContent("reviewer subagent");
    expect(reviewer).toHaveAttribute("aria-level", "3");
    expect(within(reviewer).getByRole("img", { name: "Codex" })).toBeVisible();
    expect(row(/^gateway, · 2 panes$/)).toHaveAttribute("data-variant", "split");
  });

  it("panes: square icon, the program in grey, a link mark for a pane that is an agent's terminal, and tree lines", () => {
    render(<SidebarTree rows={rows()} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    const shell = row(/^gateway, zsh$/);
    expect(shell).toHaveAttribute("data-variant", "pane");
    expect(shell).toHaveTextContent("gateway zsh");
    expect(shell.querySelectorAll(".st-tree-line")).toHaveLength(1);
    const dev = row(/^bun dev, bun, linked to dev$/);
    expect(dev.querySelector(".st-row-link")).not.toBeNull();
    // A subagent's guide keeps its parent's level.
    expect(row(/^reviewer, subagent$/).querySelectorAll(".st-tree-line")).toHaveLength(1);
  });

  // WS-4: an agent whose terminal is not listed (a partial list) opens by its terminal ref; only one with no ref is inert.
  it("the chevron folds an agent; the row opens its terminal, listed or not; an agent with no terminal ref opens nothing", () => {
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    render(<SidebarTree rows={rows()} onOpen={onOpen} onToggle={onToggle} initialHeight={900} />);
    const factory = row(/^factory, · matrix-os/);
    fireEvent.click(factory.querySelector(".st-row-chevron")!);
    expect(onToggle).toHaveBeenCalledWith("a:computer:main:factory");
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(factory);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: "a:computer:main:factory", session: expect.objectContaining({ id: "w:t1" }) }));
    onOpen.mockClear();
    fireEvent.click(row(/^ghost, subagent/));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: "a:computer:main:ghost", session: expect.objectContaining({ id: "w:none" }) }));
    onOpen.mockClear();
    fireEvent.click(row(/^noref, subagent/));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("collapsed agents hide their children; the open terminal's key selects its agent row", () => {
    render(<SidebarTree rows={rows({ "a:computer:main:factory": true })} selectedKey="t:computer:main:w:t1" onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    const factory = row(/^factory, · matrix-os/);
    expect(factory).toHaveAttribute("aria-expanded", "false");
    expect(factory).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("treeitem", { name: /^reviewer/ })).toBeNull();
  });

  it("a discovered Herdr terminal is read-only: no open, no rename", () => {
    const herdr: SidebarComputerSource = { ...MAIN, splits: [], terminals: [], herdr: { adoptedLoaded: true, sessions: [{ session: "default", terminals: [
      { address: "t1", title: "api", spaceId: "s1", spaceName: "matrix-os", tabId: null, tabName: null, adopted: false, process: "bun" },
    ] }] } };
    const model = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space" }, { computers: [herdr], now: Date.now() });
    const onOpen = vi.fn();
    const onRename = vi.fn();
    render(<SidebarTree rows={model.rows} onOpen={onOpen} onToggle={vi.fn()} onRenameSession={onRename} initialHeight={900} />);
    const api = row(/^api, bun$/);
    fireEvent.click(api);
    fireEvent.doubleClick(api);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(api).not.toHaveAttribute("title");
  });
});
