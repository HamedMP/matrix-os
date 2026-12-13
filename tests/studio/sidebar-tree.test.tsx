// @vitest-environment jsdom
// Outcome: a 10,000-session sidebar stays fast and fully keyboard-operable.
// Faults detected: rendering every row (no virtualization), arrow keys not moving focus, ← not
// collapsing/going to the parent, Enter not opening, the cap message missing at 10,001 rows.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, SidebarTree, StudioSidebar, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(cleanup);

const computer = (n: number): TreeComputer => ({
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "p", name: "matrix-os", meta: "main", sessions: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `session ${i}`, kind: "terminal" as const, status: "idle" as const })) }],
});

describe("StudioSidebar Projects entry", () => {
  it.each([
    { inventory: "with computers", computers: [computer(0)] },
    { inventory: "before computers arrive", computers: [] },
  ])("exposes exactly one Open folder action $inventory when the host can open it", ({ computers }) => {
    const onAddProject = vi.fn();
    const props = { computers, rows: [], selection: "all", onSelect: vi.fn(), signedIn: true,
      search: "", onSearch: vi.fn(), split: 0.35, onOpen: vi.fn(), onToggle: vi.fn() };
    const view = render(<StudioSidebar {...props} />);
    expect(screen.queryByRole("region", { name: "Projects", exact: true })).not.toBeInTheDocument();

    view.rerender(<StudioSidebar {...props} onAddProject={onAddProject} />);
    const projects = within(screen.getByRole("region", { name: "Projects", exact: true }));
    expect(projects.getByRole("heading", { name: "Projects", exact: true, level: 2 })).toBeVisible();
    const open = projects.getByRole("button", { name: "Open folder…", exact: true });
    expect(open).toBeEnabled();
    fireEvent.click(open);
    expect(onAddProject).toHaveBeenCalledExactlyOnceWith();
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("keeps the same focused Open folder button when the first computer arrives", () => {
    const onAddProject = vi.fn();
    const props = { rows: [], selection: "all", onSelect: vi.fn(), signedIn: true,
      search: "", onSearch: vi.fn(), split: 0.35, onOpen: vi.fn(), onToggle: vi.fn(), onAddProject };
    const view = render(<StudioSidebar {...props} computers={[]} />);
    const open = screen.getByRole("button", { name: "Open folder…", exact: true });
    open.focus();
    expect(open).toHaveFocus();

    view.rerender(<StudioSidebar {...props} computers={[computer(0)]} />);
    expect(screen.getByRole("listbox", { name: "Computers" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Open folder…", exact: true })).toBe(open);
    expect(open).toHaveFocus();
    fireEvent.click(open);
    expect(onAddProject).toHaveBeenCalledExactlyOnceWith();
  });
});

describe("SidebarTree", () => {
  it("renders at most 60 rows for 10,000 sessions", () => {
    const rows = buildSessionTree({ computers: [computer(10_000)], selection: "all" });
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    expect(screen.getAllByRole("treeitem").length).toBeLessThanOrEqual(60);
    expect(screen.getAllByRole("treeitem").length).toBeGreaterThan(10);
  });

  it("shows the cap message past 10,000 rows", () => {
    const rows = buildSessionTree({ computers: [computer(10_001)], selection: "all" });
    const { container } = render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} />);
    const list = container.querySelector(".st-vlist") as HTMLDivElement;
    Object.defineProperty(list, "scrollTop", { value: rows.length * 28, configurable: true });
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
    expect(document.activeElement).toHaveTextContent("host-one");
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
