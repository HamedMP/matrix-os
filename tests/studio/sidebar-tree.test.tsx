// @vitest-environment jsdom
// Outcome: a 10,000-session sidebar stays fast and fully keyboard-operable.
// Faults detected: rendering every row (no virtualization), arrow keys not moving focus, ← not
// collapsing/going to the parent, Enter not opening, the cap message missing at 10,001 rows.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, SIDEBAR_ROW_HEIGHT, SidebarTree, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(cleanup);

const computer = (n: number): TreeComputer => ({
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "p", name: "matrix-os", meta: "main", sessions: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `session ${i}`, kind: "terminal" as const, status: "idle" as const })) }],
});

describe("SidebarTree", () => {
  it("keeps ordinary activation separate from explicit open in a tab", () => {
    const liveRows = buildSessionTree({ computers: [computer(2)], selection: "all" });
    const rows = liveRows.map((row) => row.type === "session" && row.session.id === "s1" ? { ...row, inert: true } : row);
    const onOpen = vi.fn();
    const openInTab = vi.fn();
    render(<SidebarTree rows={rows} onOpen={onOpen} onOpenTerminalInTab={openInTab} onToggle={vi.fn()} />);
    const row = screen.getByRole("treeitem", { name: "session 0" });
    const target = rows.find((item) => item.type === "session" && item.session.id === "s0");
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(target);
    fireEvent.click(row, { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Open session 0 in a tab" }));
    fireEvent.keyDown(row, { key: "Enter", ctrlKey: true });
    expect(openInTab.mock.calls).toEqual([[target], [target], [target]]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const inert = screen.getByRole("treeitem", { name: "session 1" });
    fireEvent.click(inert, { metaKey: true });
    expect(screen.queryByRole("button", { name: "Open session 1 in a tab" })).toBeNull();
    expect(openInTab).toHaveBeenCalledTimes(3);
  });

  it("renders at most 60 rows for 10,000 sessions", () => {
    const rows = buildSessionTree({ computers: [computer(10_000)], selection: "all" });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    expect(screen.getAllByRole("treeitem").length).toBeLessThanOrEqual(60);
    expect(screen.getAllByRole("treeitem").length).toBeGreaterThan(10);
  });

  // Copy audit row 8 (visual-copy-studio-shell.md): the unscoped Terminals group showed a letter "t" tile.
  it("the loose Terminals group leads with the terminal glyph, projects keep their letter", () => {
    const rows = buildSessionTree({ computers: [{ ...computer(1), projects: [
      { id: "p", name: "matrix-os", sessions: [] },
      { id: "__loose__", name: "Terminals", loose: true, sessions: [] },
    ] }], selection: "all" });
    const { container } = render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    const tiles = [...container.querySelectorAll(".st-row-tile")];
    expect(tiles.map((tile) => tile.textContent)).toEqual(["m", ""]);
    expect(tiles[1]!.querySelector("svg")).not.toBeNull();
  });

  it("shows the cap message past 10,000 rows", () => {
    const rows = buildSessionTree({ computers: [computer(10_001)], selection: "all" });
    const { container } = render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    const list = container.querySelector(".st-vlist") as HTMLDivElement;
    Object.defineProperty(list, "scrollTop", { value: rows.length * SIDEBAR_ROW_HEIGHT, configurable: true });
    fireEvent.scroll(list);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 10,000 · refine search");
  });

  it("moves with ↑↓, opens with Enter, collapses with ← and goes to the parent", () => {
    const rows = buildSessionTree({ computers: [computer(3)], selection: "all" });
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    render(<SidebarTree rows={rows} onOpen={onOpen} onToggle={onToggle} />);
    const tree = screen.getByRole("tree");
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(document.activeElement).toHaveAccessibleName("session 0");
    fireEvent.keyDown(tree, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "session", key: "s:computer:main:s0" }));
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(document.activeElement).toHaveAccessibleName("matrix-os, main");
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(onToggle).toHaveBeenCalledWith("p:computer:main:p");
  });

  it("only the focused row is in the tab order (roving tabindex)", () => {
    const rows = buildSessionTree({ computers: [computer(3)], selection: "all" });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} />);
    const tabbable = screen.getAllByRole("treeitem").filter((el) => el.getAttribute("tabindex") === "0");
    expect(tabbable).toHaveLength(1);
  });
});

describe("keyboard review fixes", () => {
  it("never focuses a heading: with only chats, the first chat is in the tab order and ↓/End skip headings", () => {
    const rows = buildSessionTree({ computers: [], selection: "all", chats: [{ id: "c1", title: "Plan my week", status: "idle" }, { id: "c2", title: "Research", status: "idle" }] });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} />);
    const tabbable = screen.getAllByRole("treeitem").filter((el) => el.getAttribute("tabindex") === "0");
    expect(tabbable.map((el) => el.textContent)).toEqual([expect.stringContaining("Plan my week")]);
    fireEvent.keyDown(screen.getByRole("tree"), { key: "End" });
    expect(document.activeElement).toHaveAccessibleName("Research");
    fireEvent.keyDown(screen.getByRole("tree"), { key: "Home" });
    expect(document.activeElement).toHaveAccessibleName("Plan my week");
  });

  it("arrow keys move between computers in the top pane", async () => {
    const { StudioSidebar, FIXTURE_COMPUTERS } = await import("@matrix-os/ui/studio");
    const onSelect = vi.fn();
    render(<StudioSidebar computers={FIXTURE_COMPUTERS.slice(0, 3)} rows={[]} selection="all" onSelect={onSelect} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} />);
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Computers" }), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledWith("computer:main");
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Computers" }), { key: "End" });
    expect(onSelect).toHaveBeenLastCalledWith("ssh:build-server");
  });

  // Integration lead P2 (Figma 3b.13): the lower header's "+" truncated "All computers · grouped by computer";
  // "+" lives on each computer row (and Add a computer in the Computers header).
  it("the lower header has only Filter; each computer row offers New, falling back to the sidebar's New", async () => {
    const { StudioSidebar, FIXTURE_COMPUTERS } = await import("@matrix-os/ui/studio");
    const onNew = vi.fn();
    const computers = FIXTURE_COMPUTERS.slice(0, 2);
    const rows = buildSessionTree({ computers, selection: "all" });
    render(<StudioSidebar computers={computers} rows={rows} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} onNew={onNew} />);
    expect(screen.queryByRole("button", { name: "New…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `New in ${computers[0]!.label}` }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  // Integration row 16 (Figma 3b.2): the Computers header lacked its filter action, and the existing Filter
  // button did nothing. Both filter the sidebar through its search field.
  it("both section headers offer Filter, and Filter focuses the sidebar search", async () => {
    const { StudioSidebar, FIXTURE_COMPUTERS } = await import("@matrix-os/ui/studio");
    render(<StudioSidebar computers={FIXTURE_COMPUTERS.slice(0, 3)} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} onAddComputer={vi.fn()} />);
    const filters = screen.getAllByRole("button", { name: /^Filter/ });
    expect(filters).toHaveLength(2);
    for (const filter of filters) {
      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.click(filter);
      expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search" }));
    }
  });

  // Fault: ids differing only in punctuation shared a DOM id, so focus (and Enter) went to the wrong computer.
  it("computers whose ids differ only in punctuation get distinct DOM ids, and focus follows the selection", async () => {
    const { StudioSidebar, FIXTURE_COMPUTERS } = await import("@matrix-os/ui/studio");
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
    const base = FIXTURE_COMPUTERS[2]!;
    const computers = [{ ...base, id: "ssh:host.one", label: "host.one" }, { ...base, id: "ssh:host-one", label: "host-one" }];
    render(<StudioSidebar computers={computers} rows={[]} selection="ssh:host.one" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} />);
    const options = screen.getAllByRole("option");
    expect(new Set(options.map((o) => o.id)).size).toBe(options.length);
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Computers" }), { key: "End" });
    // The last computer (ssh:host-one) takes focus. Its label is the store's display name (Hamed 16:2x: a generic
    // hostname shows a theme word), so the test follows the option, not its text.
    expect(document.activeElement).toBe(screen.getAllByRole("option").at(-1));
    vi.unstubAllGlobals();
  });

  // Fault: after scrolling the focused row out of the window every row had tabIndex -1, so Tab skipped the tree.
  it("the tree stays a Tab stop when the focused row scrolls out and unmounts", () => {
    const chats = Array.from({ length: 400 }, (_, i) => ({ id: `c${i}`, title: `Chat ${i}`, status: "idle" as const }));
    const rows = buildSessionTree({ computers: [], selection: "all", chats });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} />);
    const tree = screen.getByRole("tree");
    expect(tree).toHaveAttribute("tabindex", "-1");
    fireEvent.scroll(tree, { target: { scrollTop: 5000 } });
    expect(screen.queryAllByRole("treeitem").some((el) => el.getAttribute("tabindex") === "0")).toBe(false);
    expect(tree).toHaveAttribute("tabindex", "0");
  });
});
