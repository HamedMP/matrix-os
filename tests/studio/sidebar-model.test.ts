// Sidebar option A, slice 1 (requests/sidebar-option-a.md, Figma 95.1 `3566:282258`, 95.1b `3566:282657`):
// buildSidebarModel turns the config and today's sources into the rows both hosts render.
// Faults detected: a terminal listed twice or never, a terminal under the wrong space/project/folder, chats
// disappearing in a grouping, keys that collide across computers, a collapsed computer still listing its spaces,
// the idle shelf open by default or swallowing a working terminal, and the 10,000-row cap not holding.
import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, applySidebarConfigPatch, type SidebarGroupBy } from "../../packages/ui/src/studio/model/sidebar-config";
import {
  buildSidebarModel, sidebarComputerFromTree, sidebarComputerSource, type SidebarComputerSource, type SidebarSources,
} from "../../packages/ui/src/studio/model/sidebar-model";
import type { SidebarRow } from "../../packages/ui/src/studio/model/session-tree";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "factory", name: "factory", repo: "matrix-os" }, { id: "matrix-os", name: "matrix-os", branch: "main" }],
  terminals: [
    { id: "tws_f:t1", title: "factory", status: "working", projectId: "factory", cwd: "matrix-os", updatedAt: ago(6), agent: "claude" },
    { id: "tws_f:t2", title: "matrix-os-2", status: "idle", projectId: "factory", cwd: "matrix-os", updatedAt: ago(30) },
    { id: "tws_f:t3", title: "gateway", status: "working", projectId: "factory", cwd: "matrix-os/packages/gateway", updatedAt: ago(5) },
    { id: "tws_f:t4", title: "old-factory", status: "idle", projectId: "factory", cwd: "matrix-os", updatedAt: ago(4 * DAY) },
    { id: "tws_m:t1", title: "matrix-os", status: "idle", projectId: "matrix-os", cwd: "matrix-os", updatedAt: ago(60) },
    { id: "main:t9", title: "scratch", status: "idle", updatedAt: ago(5 * DAY) },
  ],
};
const BUILD: SidebarComputerSource = {
  id: "computer:build", label: "build-server", kind: "owned", connection: "connected",
  projects: [{ id: "deploy", name: "deploy", repo: "matrix-os-site" }],
  terminals: [
    { id: "tws_d:t1", title: "vercel-deploy", status: "working", projectId: "deploy", cwd: "matrix-os-site", updatedAt: ago(12) },
    { id: "tws_d:t2", title: "deploy", status: "failed", meta: "exit 1", projectId: "deploy", cwd: "matrix-os-site", updatedAt: ago(12) },
  ],
};
const CHATS = [
  { id: "c1", title: "Plan launch week", status: "working" as const },
  { id: "c2", title: "Research: OSC status", status: "done" as const },
];
const SOURCES: SidebarSources = { computers: [MAIN, BUILD], chats: CHATS, now: NOW };

const config = (groupBy: SidebarGroupBy) => applySidebarConfigPatch(DEFAULT_SIDEBAR_CONFIG, { groupBy });
const describeRow = (row: SidebarRow): string => {
  const pad = "  ".repeat(row.depth);
  switch (row.type) {
    case "computer": return `${pad}computer ${row.computer.label}${row.expanded ? "" : " (collapsed)"}`;
    case "space": return `${pad}space ${row.space.name}${row.selected ? " *" : ""}`;
    case "group": return `${pad}group ${row.label} ${row.count}${row.collapsible && !row.expanded ? " (collapsed)" : ""}`;
    case "session": return `${pad}terminal ${row.session.title}`;
    case "chat": return `${pad}chat ${row.chat.title}`;
    default: return row.type;
  }
};
const terminalKeys = (rows: readonly SidebarRow[]) => rows.filter((row) => row.type === "session").map((row) => row.key);

describe("buildSidebarModel: Group by Space (default)", () => {
  it("lists computers › spaces on top and the first space with items below, chats and an idle shelf included", () => {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES);
    expect(model.spaces.map(describeRow)).toEqual([
      "computer Main computer",
      "  space factory *",
      "  space matrix-os",
      "  space Terminals",
      "computer build-server",
      "  space deploy",
    ]);
    expect(model.selectedSpaceKey).toBe("sp:computer:main:proj:factory");
    expect(model.rows.map(describeRow)).toEqual([
      "group In factory 4",
      "  terminal factory",
      "  terminal matrix-os-2",
      "  terminal gateway",
      "  group Idle 3d+ 1 (collapsed)",
      // ui-review: unscoped chats get their own group, so they don't look space-owned.
      "group All chats 2",
      "  chat Plan launch week",
      "  chat Research: OSC status",
    ]);
  });

  it("uses the row seam keys and keeps the space's repo as meta", () => {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES);
    const factory = model.spaces.find((row) => row.type === "space" && row.space.name === "factory");
    expect(factory).toMatchObject({ key: "sp:computer:main:proj:factory", computerId: "computer:main", space: { kind: "project", meta: "matrix-os", projectId: "factory" } });
    expect(model.spaces.find((row) => row.type === "space" && row.space.name === "matrix-os")).toMatchObject({ space: { meta: "main" } });
    expect(terminalKeys(model.rows)).toEqual(["t:computer:main:tws_f:t1", "t:computer:main:tws_f:t2", "t:computer:main:tws_f:t3"]);
    const first = model.rows.find((row) => row.type === "session");
    expect(first).toMatchObject({ computerId: "computer:main", projectId: "factory", session: { id: "tws_f:t1", kind: "terminal", status: "working" } });
  });

  it("selecting another computer's space lists only that space's terminals, with the chats in their own group", () => {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES, { selectedSpace: "sp:computer:build:proj:deploy" });
    expect(model.rows.map(describeRow)).toEqual(["group In deploy 2", "  terminal vercel-deploy", "  terminal deploy", "group All chats 2", "  chat Plan launch week", "  chat Research: OSC status"]);
    expect(terminalKeys(model.rows)).toEqual(["t:computer:build:tws_d:t1", "t:computer:build:tws_d:t2"]);
  });

  it("puts unspaced terminals in their computer's Terminals space and falls back from a missing selection", () => {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES, { selectedSpace: "sp:computer:main:__terminals__" });
    expect(model.rows.map(describeRow)).toEqual(["group In Terminals 1", "  group Idle 3d+ 1 (collapsed)", "group All chats 2", "  chat Plan launch week", "  chat Research: OSC status"]);
    const gone = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES, { selectedSpace: "sp:computer:gone:x" });
    expect(gone.selectedSpaceKey).toBe("sp:computer:main:proj:factory");
  });

  it("the idle shelf opens through the collapse store and never holds a working terminal", () => {
    const closed = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES);
    const shelf = closed.rows.find((row) => row.type === "group" && row.group === "idle")!;
    const open = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES, { collapsed: { [shelf.key]: true } });
    const openRows = open.rows.map(describeRow);
    const shelf = openRows.indexOf("  group Idle 3d+ 1");
    expect(openRows.slice(shelf, shelf + 2)).toEqual(["  group Idle 3d+ 1", "    terminal old-factory"]);
    const stale = { ...MAIN, terminals: [{ id: "w:busy", title: "busy", status: "working" as const, projectId: "factory", updatedAt: ago(10 * DAY) }] };
    const busy = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, { computers: [stale], now: NOW });
    expect(busy.rows.map(describeRow)).toEqual(["group In factory 1", "  terminal busy"]);
  });

  it("a computer header collapses its spaces (collapse memory key c:<id>)", () => {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES, { collapsed: { "c:computer:main": true } });
    expect(model.spaces.map(describeRow)).toEqual(["computer Main computer (collapsed)", "computer build-server", "  space deploy"]);
    // The list still shows the selected space: collapsing never filters.
    expect(model.selectedSpaceKey).toBe("sp:computer:main:proj:factory");
  });

  it("lists Herdr spaces read-only and user spaces before repo-bound ones", () => {
    const main: SidebarComputerSource = {
      ...MAIN,
      spaces: [{ id: "u1", name: "Reviews", color: "pink" }],
      terminals: [
        ...MAIN.terminals,
        { id: "herdr_ws:h1", title: "herdr shell", status: "idle", herdrSpace: "agents", herdrTab: "1" },
        { id: "tws_f:t7", title: "review", status: "idle", projectId: "factory", spaceId: "u1" },
      ],
    };
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, { computers: [main], now: NOW });
    expect(model.spaces.map(describeRow)).toEqual(["computer Main computer", "  space Reviews *", "  space agents", "  space factory", "  space matrix-os", "  space Terminals"]);
    expect(model.spaces.find((row) => row.type === "space" && row.space.name === "agents")).toMatchObject({ key: "sp:computer:main:herdr:agents", space: { kind: "herdr", readOnly: true } });
    expect(model.rows.map(describeRow)).toEqual(["group In Reviews 1", "  terminal review"]);
  });

  it("search keeps spaces with a match, moves the selection to one, and filters the list", () => {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, SOURCES, { filter: "deploy" });
    expect(model.spaces.map(describeRow)).toEqual(["computer build-server", "  space deploy *"]);
    expect(model.rows.map(describeRow)).toEqual(["group In deploy 2", "  terminal vercel-deploy", "  terminal deploy"]);
  });
});

describe("buildSidebarModel: other groupings", () => {
  it("Computer: each computer › everything running on it, chats with the current computer", () => {
    const model = buildSidebarModel(config("computer"), SOURCES);
    expect(model.spaces).toEqual([]);
    expect(model.rows.map(describeRow)).toEqual([
      "computer Main computer",
      "  terminal factory",
      "  terminal matrix-os-2",
      "  terminal gateway",
      "  terminal matrix-os",
      "  chat Plan launch week",
      "  chat Research: OSC status",
      "  group Idle 3d+ 2 (collapsed)",
      "computer build-server",
      "  terminal vercel-deploy",
      "  terminal deploy",
    ]);
    const collapsed = buildSidebarModel(config("computer"), SOURCES, { collapsed: { "c:computer:main": true } });
    expect(collapsed.rows.map(describeRow)).toEqual(["computer Main computer (collapsed)", "computer build-server", "  terminal vercel-deploy", "  terminal deploy"]);
  });

  it("Project: by repo across computers, the rest and the chats under No project", () => {
    const model = buildSidebarModel(config("project"), SOURCES);
    expect(model.rows.map(describeRow)).toEqual([
      "group factory 4",
      "  terminal factory",
      "  terminal matrix-os-2",
      "  terminal gateway",
      "  group Idle 3d+ 1 (collapsed)",
      "group matrix-os 1",
      "  terminal matrix-os",
      "group deploy 2",
      "  terminal vercel-deploy",
      "  terminal deploy",
      "group No project 3",
      "  chat Plan launch week",
      "  chat Research: OSC status",
      "  group Idle 3d+ 1 (collapsed)",
    ]);
    expect(model.rows.find((row) => row.type === "group" && row.label === "deploy")).toMatchObject({ meta: "build-server" });
  });

  it("Project: one repo on two computers shows together", () => {
    const other: SidebarComputerSource = { ...BUILD, projects: [{ id: "p-mos", name: "matrix-os" }], terminals: [{ id: "w:x", title: "ci", status: "idle", projectId: "p-mos", updatedAt: ago(1) }] };
    const model = buildSidebarModel(config("project"), { computers: [MAIN, other], now: NOW });
    const group = model.rows.findIndex((row) => row.type === "group" && row.label === "matrix-os");
    expect(model.rows.slice(group, group + 3).map(describeRow)).toEqual(["group matrix-os 2", "  terminal matrix-os", "  terminal ci"]);
    expect(model.rows[group]).not.toHaveProperty("meta", "Main computer");
  });

  it("Folder: by exact start folder, chats in their own group", () => {
    const model = buildSidebarModel(config("folder"), SOURCES);
    expect(model.rows.map(describeRow)).toEqual([
      "group ~/matrix-os 4",
      "  terminal factory",
      "  terminal matrix-os-2",
      "  terminal matrix-os",
      "  group Idle 3d+ 1 (collapsed)",
      "group ~/matrix-os/packages/gateway 1",
      "  terminal gateway",
      "group ~ 1",
      "  group Idle 3d+ 1 (collapsed)",
      "group ~/matrix-os-site 2",
      "  terminal vercel-deploy",
      "  terminal deploy",
      "group Chats 2",
      "  chat Plan launch week",
      "  chat Research: OSC status",
    ]);
  });

  it("a collapsed group hides its items; keys never collide across computers or groupings", () => {
    const model = buildSidebarModel(config("folder"), SOURCES);
    const head = model.rows.find((row) => row.type === "group" && row.label === "~/matrix-os")!;
    const collapsed = buildSidebarModel(config("folder"), SOURCES, { collapsed: { [head.key]: true } });
    expect(collapsed.rows.map(describeRow)[0]).toBe("group ~/matrix-os 4 (collapsed)");
    expect(collapsed.rows.map(describeRow)[1]).toBe("group ~/matrix-os/packages/gateway 1");
    for (const groupBy of ["space", "computer", "project", "folder"] as const) {
      const rows = buildSidebarModel(config(groupBy), SOURCES).rows;
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    }
  });
});

describe("buildSidebarModel: pins, cap and adapters", () => {
  it("pins move a terminal or chat to a Pinned group at the top of the list", () => {
    const pinned = applySidebarConfigPatch(config("computer"), { pins: { add: ["t:computer:build:tws_d:t2", "chat:c2"] } });
    const model = buildSidebarModel(pinned, SOURCES);
    expect(model.rows.map(describeRow).slice(0, 3)).toEqual(["group Pinned 2", "  terminal deploy", "  chat Research: OSC status"]);
    expect(model.rows.filter((row) => row.type === "session" && row.session.title === "deploy")).toHaveLength(1);
  });

  it("caps at 10,000 rows with a cap row", () => {
    const many: SidebarComputerSource = { ...MAIN, projects: [], terminals: Array.from({ length: 10_001 }, (_, i) => ({ id: `w:t${i}`, title: `t${i}`, status: "idle" as const })) };
    const model = buildSidebarModel(config("computer"), { computers: [many], now: NOW });
    expect(model.rows).toHaveLength(10_001);
    expect(model.rows.at(-1)).toMatchObject({ type: "cap", shown: 10_000 });
  });

  it("sidebarComputerSource reads host session summaries (project by id or slug, title with agent, cwd)", () => {
    const source = sidebarComputerSource({
      id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", now: NOW,
      projects: [{ id: "uuid-1", slug: "factory", name: "factory", defaultBranch: "main" }, { slug: "old", name: "old", archivedAt: ago(1) }],
      sessions: [
        { name: "tws_f:t1", title: "factory", projectId: "uuid-1", agent: "claude", cwd: "matrix-os", updatedAt: ago(6), visualStatus: "running" },
        { name: "main:t2", status: "exited" },
      ],
    });
    expect(source.projects).toEqual([{ id: "factory", name: "factory", branch: "main" }]);
    expect(source.terminals).toEqual([
      expect.objectContaining({ id: "tws_f:t1", title: "factory · claude", projectId: "factory", cwd: "matrix-os", status: "working", meta: "6m", agent: "claude" }),
      expect.objectContaining({ id: "main:t2", title: "main:t2", projectId: null, status: "done" }),
    ]);
  });

  it("sidebarComputerFromTree keeps another computer's project grouping", () => {
    const source = sidebarComputerFromTree({
      id: "ssh:box", label: "box", kind: "ssh", connection: "connected",
      projects: [
        { id: "site", name: "site", meta: "main", sessions: [{ id: "a", title: "a", kind: "terminal", status: "idle" }] },
        { id: "__loose__", name: "Terminals", loose: true, sessions: [{ id: "b", title: "b", kind: "terminal", status: "idle" }] },
      ],
    });
    expect(source.projects).toEqual([{ id: "site", name: "site", branch: "main" }]);
    expect(source.terminals.map((t) => [t.id, t.projectId])).toEqual([["a", "site"], ["b", null]]);
  });
});
