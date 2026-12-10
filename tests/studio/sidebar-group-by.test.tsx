// @vitest-environment jsdom
// Sidebar slice 1b (Figma 97.2 `3608:2`): the Group by switcher under search and ONE list of zones, lens groups and
// status shelves. Faults detected: the switcher not offering the five lenses or Then by: Status, or not marking the
// current ones; the two-pane Space layout coming back; zone/group/shelf headers losing tree semantics (aria-level,
// aria-expanded); a header click opening instead of collapsing; ↗ not reaching the host (or shown with no host page);
// a roll-up count badge on group headers; Show more / Show all not wired; a terminal row no longer opening; the sidebar
// leaking into session replay.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, StudioSidebar, type SidebarChatSource, type SidebarComputerSource, type SidebarConfig, type SidebarGroupBy, type TreeComputer,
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

type Handler = ReturnType<typeof vi.fn>;
function renderSidebar(cfg: Partial<SidebarConfig> = {}, handlers: Partial<Record<"onOpen" | "onToggle" | "onSelect" | "onGroupByChange" | "onThenByChange" | "onOpenScope" | "onShowAllChats", Handler | undefined>> = {}, chats: SidebarChatSource[] = [{ id: "c1", title: "Plan launch week", status: "idle" }], collapsed: Record<string, boolean> = {}) {
  const config = { ...DEFAULT_SIDEBAR_CONFIG, ...cfg };
  const model = buildSidebarModel(config, { computers: SOURCES, chats, now: NOW }, { collapsed });
  const h = { onOpen: vi.fn(), onToggle: vi.fn(), onSelect: vi.fn(), onGroupByChange: vi.fn(), onThenByChange: vi.fn(), onOpenScope: vi.fn(), onShowAllChats: vi.fn(), ...handlers };
  render(
    <StudioSidebar computers={TREE} rows={model.rows} groupBy={config.groupBy as SidebarGroupBy} thenBy={config.thenBy} selection="all" signedIn search="" onSearch={vi.fn()} split={0.4}
      onOpen={h.onOpen} onToggle={h.onToggle} onSelect={h.onSelect} onGroupByChange={h.onGroupByChange} onThenByChange={h.onThenByChange}
      onOpenScope={h.onOpenScope} onShowAllChats={h.onShowAllChats} />,
  );
  return h;
}

/** The group header (not the terminal of the same name). */
const groupRow = (name: string) => screen.getAllByRole("treeitem", { name }).find((el) => el.hasAttribute("data-group"))!;
const itemRow = (name: string) => screen.getAllByRole("treeitem", { name }).find((el) => !el.hasAttribute("data-group"))!;

function openSwitcher(current: string) {
  const trigger = screen.getByRole("button", { name: `Group by: ${current}` });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(trigger);
  return screen.getByRole("menu");
}

describe("Group by switcher", () => {
  it("offers Space, Project, Computer, Status and Folder with the current one checked, and reports a change", () => {
    const h = renderSidebar();
    const menu = openSwitcher("Space");
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Space", "Project", "Computer", "Status", "Folder"]);
    expect(items.every((item) => !item.hasAttribute("aria-label"))).toBe(true);
    expect(within(menu).getByRole("menuitemradio", { name: "Space" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Status" }));
    expect(h.onGroupByChange).toHaveBeenCalledWith("status");
  });

  it("'Then by: Status' is a checkbox item that toggles thenBy, disabled in the Status lens", () => {
    const h = renderSidebar();
    const box = within(openSwitcher("Space")).getByRole("menuitemcheckbox", { name: "Then by: Status" });
    expect(box).toHaveAttribute("aria-checked", "true");
    fireEvent.click(box);
    expect(h.onThenByChange).toHaveBeenCalledWith("none");
    cleanup();
    renderSidebar({ groupBy: "status" });
    expect(within(openSwitcher("Status")).getByRole("menuitemcheckbox", { name: "Then by: Status" })).toHaveAttribute("aria-disabled", "true");
  });
});

describe("one list: zones, groups and shelves", () => {
  it("there is no Spaces pane: one tree holds every lens group, each terminal once", () => {
    renderSidebar();
    expect(screen.queryByRole("tree", { name: "Spaces" })).toBeNull();
    const tree = screen.getByRole("tree", { name: "Sessions" });
    expect(within(tree).getAllByRole("treeitem", { name: "factory" })).toHaveLength(2);
    expect(groupRow("factory")).toBeInTheDocument();
    expect(within(tree).getByRole("treeitem", { name: "deploy" })).toBeInTheDocument();
    expect(within(tree).getAllByRole("treeitem", { name: /^vercel-deploy/ })).toHaveLength(1);
  });

  it("zone, group and shelf headers are tree items with aria-level and aria-expanded; group headers carry no count", () => {
    renderSidebar({}, {}, undefined, {});
    const zone = screen.getByRole("treeitem", { name: "Live" });
    expect(zone).toHaveAttribute("aria-level", "1");
    expect(zone).toHaveAttribute("aria-expanded", "true");
    const group = groupRow("factory");
    expect(group).toHaveAttribute("aria-level", "1");
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(group.querySelector(".st-group-count")).toBeNull();
    const shelf = within(screen.getByRole("tree")).getAllByRole("treeitem", { name: "Running, 1" })[0]!;
    expect(shelf).toHaveAttribute("aria-level", "2");
    expect(shelf).toHaveAttribute("aria-expanded", "true");
    expect(itemRow("factory")).toHaveAttribute("aria-level", "3");
  });

  it("header clicks collapse (zone, group, shelf); ↗ opens the scope without collapsing", () => {
    const h = renderSidebar();
    fireEvent.click(screen.getByRole("treeitem", { name: "Live" }));
    fireEvent.click(screen.getByRole("treeitem", { name: "deploy" }));
    fireEvent.click(within(screen.getByRole("tree")).getAllByRole("treeitem", { name: "Running, 1" })[0]!);
    expect(h.onToggle.mock.calls.map(([key]) => key)).toEqual(["z:live", "g:space:proj:deploy", "g:space:proj:factory|running"]);
    fireEvent.click(screen.getByRole("button", { name: "Open deploy" }));
    expect(h.onOpenScope).toHaveBeenCalledWith({ kind: "space", id: "proj:deploy" });
    expect(h.onToggle).toHaveBeenCalledTimes(3);
    expect(h.onOpen).not.toHaveBeenCalled();
  });

  it("the Computer lens header collapses on click; its ↗ opens the computer page; no ↗ without a host page", () => {
    const h = renderSidebar({ groupBy: "computer" });
    fireEvent.click(screen.getByRole("treeitem", { name: /^build-server/ }));
    expect(h.onToggle).toHaveBeenCalledWith("c:computer:build");
    fireEvent.click(screen.getByRole("button", { name: "Open build-server" }));
    expect(h.onOpenScope).toHaveBeenCalledWith({ kind: "computer", id: "computer:build" });
    cleanup();
    renderSidebar({ groupBy: "computer" }, { onOpenScope: undefined });
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
  });

  it("a pinned scope row opens its page; a terminal row opens through the host with its seam key", () => {
    const h = renderSidebar({ pins: [{ kind: "project", id: "deploy" }] });
    fireEvent.click(screen.getByRole("treeitem", { name: "deploy, project" }));
    expect(h.onOpenScope).toHaveBeenCalledWith({ kind: "project", id: "deploy" });
    fireEvent.click(itemRow("factory"));
    expect(h.onOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "session", key: "t:computer:main:tws_f:t1" }));
  });

  it("many chats: Show more toggles in place, Show all opens the scope's Chats page", () => {
    const chats = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, title: `chat ${i}`, status: "done" as const, projectId: "factory", computerId: "computer:main" }));
    const h = renderSidebar({ thenBy: "none" }, {}, chats);
    fireEvent.click(screen.getByRole("treeitem", { name: "Show more (2)" }));
    expect(h.onToggle).toHaveBeenCalledWith("more:g:space:proj:factory");
    cleanup();
    const opened = renderSidebar({ thenBy: "none" }, {}, chats, { "more:g:space:proj:factory": true });
    fireEvent.click(screen.getByRole("treeitem", { name: "8 chats · Show all" }));
    expect(opened.onShowAllChats).toHaveBeenCalledWith({ scopeKind: "space", scopeId: "proj:factory" });
  });

  // ui-review (plan read): terminal names and folders are private; the sidebar is excluded from session replay.
  it("keeps the sidebar out of session replay", () => {
    renderSidebar();
    expect(document.querySelector(".st-sidebar")).toHaveClass("ph-no-capture");
  });
});
