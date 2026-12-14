// @vitest-environment jsdom
// Sidebar slice 1b (Figma 97.2 `3608:2`): the Group by switcher under search and ONE list of zones, lens groups and
// status shelves; slice 3 (97.2 `3617:2`) made the switcher a segmented radiogroup plus a filter menu. Faults detected:
// the lens switch losing radio semantics or arrow keys, the filter menu not offering the lenses or Then by (or Then by
// staying on in the Status lens); the two-pane Space layout coming back; zone/group headers losing tree semantics (aria-level,
// aria-expanded); a header click opening instead of collapsing; ↗ not reaching the host (or shown with no host page);
// a roll-up count badge on group headers; Show more / Show all not wired; a terminal row no longer opening; the sidebar
// leaking into session replay.
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, GroupBySwitcher, StudioSidebar, type SidebarChatSource, type SidebarComputerSource, type SidebarConfig, type SidebarGroupBy, type TreeComputer,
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
  const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space" as const, thenBy: "status" as const, ...cfg };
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
const itemRow = (name: string) => screen.getByRole("treeitem", { name });

/** Slice 3 (Figma 97.2): the square filter button at the lens switch's right opens the Group by / Then by menu. */
function openOptions() {
  const trigger = screen.getByRole("button", { name: "Group by and Then by" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(trigger);
  return screen.getByRole("menu");
}

// Slice 3 replaced the "Group by Space ▾" dropdown with a segmented lens switch plus a filter menu (Figma 97.2
// `3617:2`), so these tests now drive the radiogroup and the filter button instead of the old trigger.
describe("the default workspace sidebar", () => {
  it("keeps compact Space rows and all four visible lenses in the default view", () => {
    const config = DEFAULT_SIDEBAR_CONFIG;
    const computer = SOURCES[0];
    const terminals = computer.terminals.map((terminal) => ({ ...terminal, cwd: `projects/${terminal.title}` }));
    const rows = buildSidebarModel(config, { computers: [{ ...computer, terminals }], now: NOW }).rows;
    const onGroupByChange = vi.fn();
    const { container } = render(<StudioSidebar computers={TREE.slice(0, 1)} rows={rows} groupBy={config.groupBy} thenBy={config.thenBy}
      selection="all" signedIn search="" onSearch={vi.fn()} split={0.4} onOpen={vi.fn()} onToggle={vi.fn()}
      onSelect={vi.fn()} onGroupByChange={onGroupByChange} />);
    expect(config).toMatchObject({ groupBy: "workspace", thenBy: "none" });
    expect(container.querySelector('[data-sidebar-density="compact"]')).not.toBeNull();
    expect(container.querySelector('[data-shelf-header]')).toBeNull();
    const working = screen.getByRole("treeitem", { name: "factory, Working" });
    expect(working.querySelector('[data-herdr-agent="shell"]')).not.toBeNull();
    expect(working.querySelector('.st-row-status [data-status="working"] .lucide-loader-circle')).not.toBeNull();
    const idle = screen.getByRole("treeitem", { name: "matrix-os, Idle" });
    expect(idle.querySelector('.st-row-status [data-status="idle"] .st-status-dot')).not.toBeNull();
    const lenses = screen.getByRole("radiogroup", { name: "Group by" });
    expect(within(lenses).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Space", "Project", "Computer", "Status"]);
    expect(within(lenses).getByRole("radio", { name: "Space" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(lenses).getByRole("radio", { name: "Computer" }));
    expect(onGroupByChange).toHaveBeenLastCalledWith("computer");
  });
});

describe("lens switch", () => {
  // Hamed 14:4x: projects are folders, so Folder leaves the switcher (the config keeps it as Project's alias).
  it("is a radiogroup with the current lens checked; a click chooses", () => {
    const h = renderSidebar();
    const lenses = screen.getByRole("radiogroup", { name: "Group by" });
    const radios = within(lenses).getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual(["Space", "Project", "Computer", "Status"]);
    expect(within(lenses).getByRole("radio", { name: "Space" })).toHaveAttribute("aria-checked", "true");
    expect(radios.filter((radio) => radio.getAttribute("aria-checked") === "true")).toHaveLength(1);
    // Roving tabindex: only the checked lens is in the tab order.
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1, -1, -1]);
    fireEvent.click(within(lenses).getByRole("radio", { name: "Status" }));
    expect(h.onGroupByChange).toHaveBeenCalledWith("status");
  });

  it("arrow keys move to and choose the next or previous lens, wrapping; Home and End jump", () => {
    const h = renderSidebar({ groupBy: "computer" });
    const computer = screen.getByRole("radio", { name: "Computer" });
    fireEvent.keyDown(computer, { key: "ArrowRight" });
    expect(h.onGroupByChange).toHaveBeenLastCalledWith("status");
    expect(screen.getByRole("radio", { name: "Status" })).toHaveFocus();
    fireEvent.keyDown(computer, { key: "ArrowLeft" });
    expect(h.onGroupByChange).toHaveBeenLastCalledWith("project");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Computer" }), { key: "Home" });
    expect(h.onGroupByChange).toHaveBeenLastCalledWith("workspace");
    cleanup();
    const wrap = renderSidebar({ groupBy: "status" });
    fireEvent.keyDown(screen.getByRole("radio", { name: "Status" }), { key: "ArrowRight" });
    expect(wrap.onGroupByChange).toHaveBeenLastCalledWith("workspace");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Status" }), { key: "ArrowDown" });
    expect(wrap.onGroupByChange).toHaveBeenLastCalledWith("workspace");
  });

  it.each(["Home", "ArrowRight", "click"])("keeps Space visible when selected by %s", (gesture) => {
    function ControlledLenses() {
      const [lens, setLens] = useState<SidebarGroupBy>(gesture === "ArrowRight" ? "status" : "computer");
      return <GroupBySwitcher value={lens} onChange={setLens} />;
    }
    render(<ControlledLenses />);
    const space = screen.getByRole("radio", { name: "Space" });
    const selected = screen.getByRole("radio", { name: gesture === "ArrowRight" ? "Status" : "Computer" });
    selected.focus();
    if (gesture === "click") fireEvent.click(space);
    else fireEvent.keyDown(selected, { key: gesture });
    expect(screen.getByRole("radio", { name: "Space" })).toBe(space);
    expect(space).toHaveAttribute("aria-checked", "true");
    if (gesture !== "click") expect(space).toHaveFocus();
    fireEvent.click(screen.getByRole("radio", { name: "Computer" }));
    expect(screen.getByRole("radio", { name: "Computer" })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps Spaces and projects when Home targets the already selected Space radio", () => {
    function ControlledLenses() {
      const [lens, setLens] = useState<SidebarGroupBy>("workspace");
      return <GroupBySwitcher value={lens} onChange={setLens} />;
    }
    render(<ControlledLenses />);
    const layout = within(openOptions()).getByRole("group", { name: "Layout" });
    fireEvent.click(within(layout).getByRole("menuitemradio", { name: "Spaces and projects" }));
    const space = screen.getByRole("radio", { name: "Space", checked: true });
    space.focus();
    fireEvent.keyDown(space, { key: "Home" });
    expect(space).toHaveFocus();
    expect(within(openOptions()).getByRole("menuitemradio", { name: "Spaces and projects" })).toBeChecked();
  });

  it("keeps the signed-out computer selector and SSH action above the restricted grouping controls", () => {
    const onAddComputer = vi.fn();
    const onSelect = vi.fn();
    const onGroupByChange = vi.fn();
    const props = {
      computers: TREE, rows: [], groupBy: "computer", groupByOptions: ["computer", "status"], selection: TREE[1]!.id,
      search: "", onSearch: vi.fn(), split: 0.4, onOpen: vi.fn(), onToggle: vi.fn(), onSelect, onAddComputer, onGroupByChange,
    } as const;
    const { rerender } = render(<StudioSidebar {...props} signedIn={false} />);
    const computers = screen.getByRole("listbox", { name: "Computers" });
    expect(within(computers).getByRole("option", { name: /build-server/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(computers).getByRole("option", { name: /Main computer/ }));
    expect(onSelect).toHaveBeenCalledWith(TREE[0]!.id);
    fireEvent.click(screen.getByRole("button", { name: "Add a computer" }));
    expect(onAddComputer).toHaveBeenCalledOnce();

    const lenses = screen.getByRole("radiogroup", { name: "Group by" });
    expect(within(lenses).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Computer", "Status"]);
    fireEvent.keyDown(within(lenses).getByRole("radio", { name: "Computer" }), { key: "ArrowLeft" });
    expect(onGroupByChange).toHaveBeenLastCalledWith("status");
    expect(within(lenses).getByRole("radio", { name: "Status" })).toHaveFocus();
    expect(within(openOptions()).queryByRole("group", { name: "Group by" })).toBeNull();

    rerender(<StudioSidebar {...props} signedIn />);
    expect(screen.queryByRole("listbox", { name: "Computers" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a computer" })).toBeNull();
  });

  it("nests a typed native child and reopens its full SSH address while keeping the parent mark and plain-shell fallback", () => {
    const machines: SidebarComputerSource[] = [
      { id: "local", label: "This computer", kind: "local", connection: "connected", projects: [], terminals: [
        { id: "t2", title: "Local shell", status: "idle" },
      ] },
      { id: "ssh:vps", label: "vps", kind: "ssh", connection: "connected", projects: [], terminals: [
        { id: "vps/t4", title: "Child shell", status: "idle", process: "zsh", parentTerminalId: "vps/t2" },
        { id: "vps/t2", title: "Review change", status: "working", agent: "codex" },
        { id: "vps/t5", title: "Unmatched shell", status: "idle", parentTerminalId: "t2" },
        { id: "vps/t6", title: "Cycle A", status: "idle", parentTerminalId: "vps/t7" },
        { id: "vps/t7", title: "Cycle B", status: "idle", parentTerminalId: "vps/t6" },
      ] },
    ];
    const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "computer", thenBy: "none" } as const;
    const { rows } = buildSidebarModel(config, { computers: machines, now: NOW });
    const onOpen = vi.fn();
    render(<StudioSidebar computers={machines.map((machine) => ({ ...machine, projects: [] }))} rows={rows}
      groupBy="computer" selection="ssh:vps" selectedKey="t:ssh:vps:vps/t4" signedIn={false} search="" onSearch={vi.fn()} split={0.4}
      onOpen={onOpen} onSelect={vi.fn()} onToggle={vi.fn()} />);
    const parent = screen.getByRole("treeitem", { name: /^Review change/ });
    expect(parent).toHaveAttribute("aria-expanded", "true");
    expect(within(parent).getByRole("img", { name: "Codex" })).toBeInTheDocument();
    expect(parent.querySelector('.st-row-status [data-status="working"]')).not.toBeNull();
    const child = screen.getByRole("treeitem", { name: /Child shell, zsh/ });
    expect(Number(child.getAttribute("aria-level"))).toBe(Number(parent.getAttribute("aria-level")) + 1);
    expect(child).toHaveAttribute("aria-selected", "true");
    for (const name of ["Unmatched shell", "Cycle A", "Cycle B"]) {
      const plain = screen.getByRole("treeitem", { name: `${name}, Idle` });
      expect(plain).toHaveAttribute("aria-level", parent.getAttribute("aria-level"));
      expect(plain).not.toHaveAttribute("aria-expanded");
      expect(within(plain).queryByRole("img")).toBeNull();
    }
    fireEvent.click(child);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ computerId: "ssh:vps", session: expect.objectContaining({ id: "vps/t4" }) }));
  });

  it("a persisted `folder` lens reads as Project, checked, without crashing", () => {
    renderSidebar({ groupBy: "folder" });
    expect(screen.getByRole("radio", { name: "Project" })).toHaveAttribute("aria-checked", "true");
    expect(within(openOptions()).queryByRole("menuitemradio", { name: "Project" })).toBeNull();
  });

  it("the filter menu contains extra grouping options without repeating lenses", () => {
    const h = renderSidebar();
    const menu = openOptions();
    expect(within(menu).queryByRole("group", { name: "Group by" })).toBeNull();
    expect(within(menu).getByRole("group", { name: "Then by" })).toBeInTheDocument();
    const layout = within(menu).getByRole("group", { name: "Layout" });
    expect(within(layout).getByRole("menuitemradio", { name: "Spaces and projects" })).toBeChecked();
    fireEvent.click(within(layout).getByRole("menuitemradio", { name: "Terminal workspaces" }));
    expect(h.onGroupByChange).toHaveBeenCalledWith("workspace");
  });

  it("Then by offers Folder and Nothing, using Nothing for the retired status subheaders", () => {
    const h = renderSidebar();
    const thenBy = within(openOptions()).getByRole("group", { name: "Then by" });
    const items = within(thenBy).getAllByRole("menuitemradio");
    expect(items.map((item) => item.querySelector(".st-menu-item-label")?.textContent)).toEqual(["Folder", "Nothing"]);
    expect(within(thenBy).getByRole("menuitemradio", { name: "Nothing" })).toBeChecked();
    fireEvent.click(within(thenBy).getByRole("menuitemradio", { name: "Folder" }));
    expect(h.onThenByChange).toHaveBeenCalledWith("folder");
    cleanup();
    renderSidebar({ groupBy: "status" });
    const off = within(openOptions()).getByRole("group", { name: "Then by" });
    for (const item of within(off).getAllByRole("menuitemradio")) expect(item).toHaveAttribute("aria-disabled", "true");
  });
});

describe("one list: zones, groups and shelves", () => {
  it("there is no Spaces pane: one tree holds every lens group, each terminal once", () => {
    renderSidebar();
    expect(screen.queryByRole("tree", { name: "Spaces" })).toBeNull();
    const tree = screen.getByRole("tree", { name: "Sessions" });
    expect(within(tree).getAllByRole("treeitem", { name: /^factory(?:,|$)/ })).toHaveLength(2);
    expect(groupRow("factory")).toBeInTheDocument();
    expect(within(tree).getByRole("treeitem", { name: "deploy" })).toBeInTheDocument();
    expect(within(tree).getAllByRole("treeitem", { name: /^vercel-deploy/ })).toHaveLength(1);
  });

  // Slice 3 (Figma 97.2): shelf subheaders are quiet labels, not tree items, so an item under a shelf sits at level 2
  // (its group's child) instead of 3, and only zones and groups are collapsible headers.
  it("zone and group headers are tree items with aria-level and aria-expanded; group headers carry no count; shelves are not", () => {
    renderSidebar({}, {}, undefined, {});
    const zone = screen.getByRole("treeitem", { name: "Live" });
    expect(zone).toHaveAttribute("aria-level", "1");
    expect(zone).toHaveAttribute("aria-expanded", "true");
    const group = groupRow("factory");
    expect(group).toHaveAttribute("aria-level", "1");
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(group.querySelector(".st-group-count")).toBeNull();
    expect(within(screen.getByRole("tree")).queryByRole("treeitem", { name: /^Working/ })).toBeNull();
    expect(itemRow("factory, Working")).toHaveAttribute("aria-level", "2");
  });

  // The shelf click went with the shelf chevron (slice 3): shelves are labels, not toggles.
  it("header clicks collapse the zone or group and ↗ opens the scope without collapsing", () => {
    const h = renderSidebar();
    fireEvent.click(screen.getByRole("treeitem", { name: "Live" }));
    fireEvent.click(screen.getByRole("treeitem", { name: "deploy" }));
    expect(document.querySelector("[data-shelf-header]")).toBeNull();
    expect(h.onToggle.mock.calls.map(([key]) => key)).toEqual(["z:live", "g:space:proj:deploy"]);
    fireEvent.click(screen.getByRole("button", { name: "Open deploy" }));
    expect(h.onOpenScope).toHaveBeenCalledWith({ kind: "space", id: "proj:deploy" });
    expect(h.onToggle).toHaveBeenCalledTimes(2);
    expect(h.onOpen).not.toHaveBeenCalled();
  });

  it("opens the per-group Older footer from the keyboard and keeps current rows marked with a dot", () => {
    const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "computer", thenBy: "status", idleShelfDays: 7 } as const;
    const sources = { now: NOW, computers: [{ ...SOURCES[0]!, terminals: [
      { id: "local-live", title: "Build", status: "working" as const },
      { id: "local-old", title: "Old build", status: "idle" as const, updatedAt: "2026-12-01T12:00:00Z" },
    ] }] };
    const onOpen = vi.fn();
    function OlderSidebar() {
      const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
      return <StudioSidebar computers={TREE.slice(0, 1)} rows={buildSidebarModel(config, sources, { collapsed }).rows}
        groupBy="computer" signedIn selection="all" search="" split={0.4} onSearch={vi.fn()} onSelect={vi.fn()}
        onOpen={onOpen} onToggle={(key) => setCollapsed((state) => ({ ...state, [key]: !state[key] }))} />;
    }
    render(<OlderSidebar />);
    const live = screen.getByRole("treeitem", { name: "Build, Working" });
    expect(live.querySelector('.st-row-status [data-status="working"] svg:not(.st-status-dot)')).not.toBeNull();
    expect(screen.queryByRole("treeitem", { name: "Old build, Idle" })).toBeNull();
    const older = screen.getByRole("treeitem", { name: "Older · 1" });
    expect(older).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(older);
    expect(older).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(older, { key: "ArrowDown" });
    const old = screen.getByRole("treeitem", { name: "Old build, Idle" });
    expect(old).toHaveFocus();
    fireEvent.keyDown(old, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ session: expect.objectContaining({ id: "local-old" }) }));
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
    fireEvent.click(itemRow("factory, Working"));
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
