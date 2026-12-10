// @vitest-environment jsdom
// Sidebar option A, slice 1 (Figma 95.1 `3566:282258`, 95.1b `3566:282657`): the Group by switcher under search,
// the Spaces pane and the rows it renders. Faults detected: the switcher not offering the four groupings or not
// marking the current one, a computer header click filtering (selecting) instead of collapsing, a space click not
// reaching the host, and a terminal row in the scoped list no longer opening.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applySidebarConfigPatch, buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, StudioSidebar, type SidebarComputerSource, type SidebarGroupBy, type TreeComputer,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const SOURCES: SidebarComputerSource[] = [
  {
    id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
    projects: [{ id: "factory", name: "factory", repo: "matrix-os" }, { id: "matrix-os", name: "matrix-os" }],
    terminals: [
      { id: "tws_f:t1", title: "factory", status: "working", projectId: "factory" },
      { id: "tws_m:t1", title: "matrix-os", status: "idle", projectId: "matrix-os" },
    ],
  },
  {
    id: "computer:build", label: "build-server", kind: "owned", connection: "connected",
    projects: [{ id: "deploy", name: "deploy", repo: "matrix-os-site" }],
    terminals: [{ id: "tws_d:t1", title: "vercel-deploy", status: "working", projectId: "deploy" }],
  },
];
const TREE: TreeComputer[] = SOURCES.map(({ id, label, kind, connection }) => ({ id, label, kind, connection, projects: [] }));

function renderSidebar(groupBy: SidebarGroupBy, handlers: Partial<Record<"onOpen" | "onToggle" | "onSelect" | "onSelectSpace" | "onGroupByChange", ReturnType<typeof vi.fn>>> = {}) {
  const model = buildSidebarModel(applySidebarConfigPatch(DEFAULT_SIDEBAR_CONFIG, { groupBy }), { computers: SOURCES, chats: [{ id: "c1", title: "Plan launch week", status: "idle" }], now: NOW });
  const h = { onOpen: vi.fn(), onToggle: vi.fn(), onSelect: vi.fn(), onSelectSpace: vi.fn(), onGroupByChange: vi.fn(), ...handlers };
  render(
    <StudioSidebar computers={TREE} rows={model.rows} spaceRows={model.spaces} groupBy={groupBy} selection="all" signedIn search="" onSearch={vi.fn()} split={0.4}
      onOpen={h.onOpen} onToggle={h.onToggle} onSelect={h.onSelect} onSelectSpace={h.onSelectSpace} onGroupByChange={h.onGroupByChange} />,
  );
  return h;
}

function openSwitcher(current: string) {
  const trigger = screen.getByRole("button", { name: `Group by: ${current}` });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(trigger);
  return screen.getByRole("menu");
}

describe("Group by switcher", () => {
  it("offers Space, Computer, Project and Folder with the current one checked, and reports a change", () => {
    const h = renderSidebar("space");
    const menu = openSwitcher("Space");
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Space", "Computer", "Project", "Folder"]);
    // ui-review nit: the shared Menu radio group names each item by its text (no duplicate aria-label).
    expect(items.every((item) => !item.hasAttribute("aria-label"))).toBe(true);
    expect(within(menu).getByRole("menuitemradio", { name: "Space" })).toHaveAttribute("aria-checked", "true");
    expect(within(menu).getByRole("menuitemradio", { name: "Folder" })).toHaveAttribute("aria-checked", "false");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Project" }));
    expect(h.onGroupByChange).toHaveBeenCalledWith("project");
  });

  it("Space shows the Spaces pane and the selected space's list; other groupings show one list", () => {
    renderSidebar("space");
    expect(screen.getByRole("tree", { name: "Spaces" })).toBeInTheDocument();
    expect(screen.getByText("In factory")).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /^factory$/ })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /Plan launch week/ })).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: /vercel-deploy/ })).toBeNull();
    cleanup();
    renderSidebar("project");
    expect(screen.queryByRole("tree", { name: "Spaces" })).toBeNull();
    expect(screen.getByRole("treeitem", { name: /^deploy/ })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /vercel-deploy/ })).toBeInTheDocument();
  });
});

describe("Spaces pane rows", () => {
  it("a computer header click collapses it and never selects (filters) the computer", () => {
    const h = renderSidebar("space");
    fireEvent.click(within(screen.getByRole("tree", { name: "Spaces" })).getByRole("treeitem", { name: /^Main computer/ }));
    expect(h.onToggle).toHaveBeenCalledWith("c:computer:main");
    expect(h.onSelect).not.toHaveBeenCalled();
    expect(h.onOpen).not.toHaveBeenCalled();
  });

  it("the Computer grouping's computer header collapses too", () => {
    const h = renderSidebar("computer");
    fireEvent.click(screen.getByRole("treeitem", { name: /^build-server/ }));
    expect(h.onToggle).toHaveBeenCalledWith("c:computer:build");
    expect(h.onOpen).not.toHaveBeenCalled();
  });

  it("a space click selects it on its computer; the selected space is marked", () => {
    const h = renderSidebar("space");
    const spaces = screen.getByRole("tree", { name: "Spaces" });
    expect(within(spaces).getByRole("treeitem", { name: /^factory/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(spaces).getByRole("treeitem", { name: /^deploy/ }));
    expect(h.onSelectSpace).toHaveBeenCalledWith("sp:computer:build:proj:deploy", "computer:build");
    expect(h.onSelect).toHaveBeenCalledWith("computer:build");
  });

  it("a terminal in the scoped list opens through the host with its seam key", () => {
    const h = renderSidebar("space");
    fireEvent.click(screen.getByRole("treeitem", { name: /^factory$/ }));
    expect(h.onOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "session", key: "t:computer:main:tws_f:t1" }));
  });

  // ui-review (plan read): terminal names and folders are private; the sidebar is excluded from session replay.
  it("keeps the sidebar out of session replay", () => {
    renderSidebar("space");
    expect(document.querySelector(".st-sidebar")).toHaveClass("ph-no-capture");
  });
});
