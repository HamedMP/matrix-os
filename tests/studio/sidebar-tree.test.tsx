// @vitest-environment jsdom
// Outcome: a 10,000-session sidebar stays fast and fully keyboard-operable.
// Faults detected: rendering every row (no virtualization), arrow keys not moving focus, ← not
// collapsing/going to the parent, Enter not opening, the cap message missing at 10,001 rows.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, SidebarTree, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(cleanup);

const computer = (n: number): TreeComputer => ({
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "p", name: "matrix-os", meta: "main", sessions: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `session ${i}`, kind: "terminal" as const, status: "idle" as const })) }],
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
});
