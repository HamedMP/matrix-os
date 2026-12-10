import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarConfig } from "./config";
import { buildSidebarModel, rowHeight, scopeItems, type SbItem, type SidebarData, type SidebarRow, type SidebarUi } from "./model";

/** Figma 95.16 option A: the spaces pane, then the selected space's list; no status subheaders. */
const SCOPES: SidebarConfig = Object.assign({}, DEFAULT_SIDEBAR_CONFIG, { layout: "scopes", thenBy: "none" } as const);
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-10T12:00:00Z");

function item(key: string, patch: Partial<SbItem> = {}): SbItem {
  return {
    key, kind: "terminal", computer: "primary", title: key, status: "idle", space: "primary:main", project: null, folder: "~/projects",
    parent: null, activeAt: NOW - 60_000, ...patch,
  };
}

/** The 95.16 sample, reduced: factory space with an agent tree and a split, support space, build-server collapsed. */
function data(): SidebarData {
  return {
    now: NOW,
    computers: [
      { slot: "primary", label: "Main computer", kind: "cloud", health: "online" },
      { slot: "build", label: "build-server", kind: "ssh", health: "online" },
    ],
    spaces: [
      { id: "primary:factory", computer: "primary", name: "factory", color: "yellow", repo: "matrix-os", behind: 242, local: false },
      { id: "primary:support", computer: "primary", name: "support", color: "red", local: true },
      { id: "build:deploy", computer: "build", name: "deploy", color: "cyan", repo: "matrix-os-site", local: false },
    ],
    projects: [
      { id: "primary:mos", computer: "primary", name: "matrix-os", letter: "m", behind: 10 },
      { id: "build:site", computer: "build", name: "matrix-os-site", letter: "s" },
    ],
    items: [
      item("a:primary:factory", { kind: "agent", agent: "claude", process: "claude", status: "working", space: "primary:factory", project: "primary:mos" }),
      item("a:primary:reviewer", { kind: "agent", agent: "codex", process: "codex", status: "working", space: "primary:factory", project: "primary:mos", parent: "a:primary:factory" }),
      item("a:primary:buntest", { kind: "terminal", process: "bun", status: "working", space: "primary:factory", project: "primary:mos", parent: "a:primary:reviewer" }),
      item("a:primary:ws9", { kind: "agent", agent: "claude", status: "needs-you", space: "primary:factory", project: "primary:mos", parent: "a:primary:factory" }),
      item("t:zsh", { space: "primary:factory", project: "primary:mos" }),
      item("t:bundev", { status: "working", space: "primary:factory" }),
      item("t:logs", { space: "primary:factory" }),
      item("t:mos", { kind: "terminal", agent: "claude", status: "working", space: "primary:factory", project: "primary:mos" }),
      item("c:plan", { kind: "chat", status: "working", space: "primary:factory", folder: null }),
      item("t:mail", { space: "primary:support" }),
      item("t:old", { space: "primary:support", activeAt: NOW - 5 * DAY }),
      item("a:build:deploy-check", { kind: "agent", computer: "build", status: "needs-you", space: "build:deploy", project: "build:site" }),
      item("t:build:deploy", { computer: "build", status: "failed", space: "build:deploy", project: "build:site", parent: "a:build:deploy-check" }),
    ],
    splits: [{ key: "s:gateway", computer: "primary", title: "gateway", panes: ["t:zsh", "t:bundev", "t:logs"] }],
  };
}

function ui(patch: Partial<SidebarUi> = {}): SidebarUi {
  return { query: "", chips: [], selection: { kind: "space", id: "primary:factory" }, isOpen: (_key, fallback) => fallback, ...patch };
}

const keys = (rows: readonly SidebarRow[]) => rows.map((row) => row.key);
const listRows = (rows: readonly SidebarRow[]) => rows.slice(rows.findIndex((row) => row.type === "divider") + 1);

describe("buildSidebarModel · Group by Space (95.16)", () => {
  const rows = buildSidebarModel(SCOPES, data(), ui());

  it("lists each computer's spaces, then its projects, then the selected space's items", () => {
    expect(keys(rows).slice(0, 9)).toEqual([
      "head:scopes", "computer:primary", "space:primary:factory", "space:primary:support", "sub:primary", "project:primary:mos",
      "computer:build", "space:build:deploy", "sub:build",
    ]);
    const head = rows.find((row) => row.key === "head:list");
    expect(head).toMatchObject({ type: "head", label: "In factory" });
  });

  it("agents hold their subagents and terminals; a split holds its panes; chats come last", () => {
    const list = listRows(rows).filter((row) => row.type === "item" || row.type === "split" || row.type === "pane");
    expect(list.map((row) => [row.key, (row as { depth: number }).depth])).toEqual([
      ["item:a:primary:factory", 0],
      ["item:a:primary:reviewer", 1],
      ["item:a:primary:buntest", 2],
      ["item:a:primary:ws9", 1],
      ["split:s:gateway", 0],
      ["pane:t:zsh", 1],
      ["pane:t:bundev", 1],
      ["pane:t:logs", 1],
      ["item:t:mos", 0],
      ["item:c:plan", 0],
    ]);
  });

  it("tree guides: a child knows if it is the last sibling and which ancestor columns continue", () => {
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    expect(byKey["item:a:primary:reviewer"]).toMatchObject({ last: false, guides: [] });
    expect(byKey["item:a:primary:buntest"]).toMatchObject({ last: true, guides: [true] });
    expect(byKey["item:a:primary:ws9"]).toMatchObject({ last: true });
    expect(byKey["pane:t:logs"]).toMatchObject({ last: true });
  });

  it("the space's count is what the list holds; another space with attention gets a badge", () => {
    const head = rows.find((row) => row.key === "head:list");
    expect(head).toMatchObject({ count: 9 });
    const deploy = rows.find((row) => row.key === "space:build:deploy");
    expect(deploy).toMatchObject({ badge: 2, selected: false });
    expect(rows.find((row) => row.key === "space:primary:factory")).toMatchObject({ selected: true, badge: 0 });
  });

  it("a collapsed computer hides its spaces and projects and keeps its roll-ups (95.13)", () => {
    const collapsed = buildSidebarModel(SCOPES, data(), ui({ isOpen: (key, fallback) => (key === "computer:build" ? false : fallback) }));
    expect(keys(collapsed)).not.toContain("space:build:deploy");
    expect(collapsed.find((row) => row.key === "computer:build")).toMatchObject({ open: false, rollup: { needsYou: 1, failed: 1, working: 0 }, spaces: 1 });
  });

  it("an idle terminal untouched for 3 days moves to the Idle 3d+ shelf (95.9)", () => {
    const support = buildSidebarModel(SCOPES, data(), ui({ selection: { kind: "space", id: "primary:support" } }));
    const list = listRows(support);
    expect(keys(list)).toEqual(["head:list", "item:t:mail", "idle:list"]);
    expect(list.at(-1)).toMatchObject({ type: "idle", count: 1, open: false, keys: ["t:old"] });
    const open = buildSidebarModel(SCOPES, data(), ui({ selection: { kind: "space", id: "primary:support" }, isOpen: (key, fallback) => (key === "idle:list" ? true : fallback) }));
    expect(keys(listRows(open))).toEqual(["head:list", "item:t:mail", "idle:list", "item:t:old"]);
  });

  it("selecting a project lists its rows across spaces, each tagged with its space (95.15)", () => {
    const project = buildSidebarModel(SCOPES, data(), ui({ selection: { kind: "project", id: "primary:mos" } }));
    const head = project.find((row) => row.key === "head:list");
    expect(head).toMatchObject({ label: "In matrix-os", note: "all spaces" });
    const factory = project.find((row) => row.key === "item:a:primary:factory");
    expect(factory).toMatchObject({ tag: { id: "primary:factory" } });
    expect(keys(project)).toContain("project:primary:mos");
    expect(project.find((row) => row.key === "project:primary:mos")).toMatchObject({ selected: true, count: 6 });
  });

  it("falls back to the first space with something in it when the saved selection is gone", () => {
    const rows2 = buildSidebarModel(SCOPES, data(), ui({ selection: { kind: "space", id: "primary:gone" } }));
    expect(rows2.find((row) => row.key === "head:list")).toMatchObject({ label: "In factory" });
  });

  it("hides projects when the config says so", () => {
    const config: SidebarConfig = { ...SCOPES, showProjects: false };
    expect(keys(buildSidebarModel(config, data(), ui())).some((key) => key.startsWith("project:"))).toBe(false);
  });
});

describe("buildSidebarModel · other groupings (95.1b)", () => {
  it("Computer: every computer with everything on it; agents keep subagents, splits keep panes", () => {
    const rows = buildSidebarModel({ ...SCOPES, groupBy: "computer" }, data(), ui());
    expect(rows[0]).toMatchObject({ type: "head", key: "head:list", label: "Grouped by computer" });
    expect(rows[1]).toMatchObject({ type: "group", key: "group:computer:primary", label: "Main computer" });
    expect(keys(rows)).toContain("pane:t:logs");
    expect(rows.find((row) => row.key === "item:a:primary:reviewer")).toMatchObject({ depth: 1, offset: 1 });
    expect(keys(rows).some((key) => key.startsWith("space:"))).toBe(false);
  });

  it("Project: one group per project across computers, then No project", () => {
    const rows = buildSidebarModel({ ...SCOPES, groupBy: "project" }, data(), ui());
    const groups = rows.filter((row) => row.type === "group").map((row) => row.key);
    expect(groups).toEqual(["group:project:primary:mos", "group:project:build:site", "group:project:none"]);
  });

  it("Folder: one group per folder; chats get their own group", () => {
    const rows = buildSidebarModel({ ...SCOPES, groupBy: "folder" }, data(), ui());
    const groups = rows.filter((row) => row.type === "group").map((row) => (row as { label: string }).label);
    expect(groups).toEqual(["~/projects", "Chats"]);
  });
});

describe("lenses, then by status (Hamed 14:3x, Figma 97.2) — the default", () => {
  const rows = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, data(), ui());

  it("one live list grouped by space; no spaces pane, no second list", () => {
    expect(rows[0]).toMatchObject({ type: "head", label: "Live" });
    expect(rows.filter((row) => row.type === "group").map((row) => row.key)).toEqual(["group:space:primary:factory", "group:space:primary:support", "group:space:build:deploy"]);
    expect(rows.some((row) => row.type === "computer" || row.type === "space" || row.type === "divider")).toBe(false);
  });

  it("inside each group: Needs you · Running · Idle · Done subheaders; empty ones hidden; trees stay whole", () => {
    const factory = rows.slice(1, rows.findIndex((row) => row.key === "group:space:primary:support"));
    expect(factory.filter((row) => row.type === "status").map((row) => [row.key.split(":").at(-1), (row as { count: number }).count])).toEqual([["working", 4]]);
    expect(factory.find((row) => row.key === "item:a:primary:ws9")).toMatchObject({ depth: 1 });
  });

  it("failed counts as Needs you; a row names its computer when the list spans computers", () => {
    const deploy = rows.slice(rows.findIndex((row) => row.key === "group:space:build:deploy"));
    expect(deploy[1]).toMatchObject({ type: "status", status: "needs-you", count: 1 });
    // One computer in the group: no chip. The Status lens mixes computers, so rows name theirs.
    expect(deploy.find((row) => row.key === "item:a:build:deploy-check")).not.toHaveProperty("chip");
    const status = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "status" }, data(), ui());
    expect(status.find((row) => row.key === "item:a:build:deploy-check")).toMatchObject({ chip: "build" });
  });

  it("the Status lens is the state itself: Needs you, Running, Idle, Done groups and no subheaders", () => {
    const status = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "status" }, data(), ui());
    expect(status.filter((row) => row.type === "group").map((row) => row.key)).toEqual(["group:status:needs-you", "group:status:working", "group:status:idle", "group:status:done"].filter((key) => status.some((row) => row.key === key)));
    expect(status.some((row) => row.type === "status")).toBe(false);
    expect(status.find((row) => row.key === "group:status:needs-you")).toMatchObject({ count: 3 });
  });

  it("Then by: Nothing drops the subheaders", () => {
    const flat = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, thenBy: "none" }, data(), ui());
    expect(flat.some((row) => row.type === "status")).toBe(false);
  });

  it("an open header is quiet when its subheaders carry the counts; collapsed or flat, it shows its count", () => {
    expect(rows.find((row) => row.key === "group:space:primary:factory")).toMatchObject({ quiet: true });
    const closed = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, data(), ui({ isOpen: (key, fallback) => (key === "group:space:primary:factory" ? false : fallback) }));
    expect(closed.find((row) => row.key === "group:space:primary:factory")).not.toHaveProperty("quiet");
    const flat = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, thenBy: "none" }, data(), ui());
    expect(flat.find((row) => row.key === "group:space:primary:factory")).not.toHaveProperty("quiet");
  });

  it("a header names its computer only when another group has the same name (two 'main' spaces)", () => {
    const twin = data();
    twin.spaces.push({ id: "build:main", computer: "build", name: "factory", color: "magenta", local: false });
    twin.items.push(item("t:build:other", { computer: "build", space: "build:main" }));
    const lens = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, twin, ui());
    expect(lens.find((row) => row.key === "group:space:primary:factory")).toMatchObject({ meta: "Main computer" });
    expect(lens.find((row) => row.key === "group:space:build:main")).toMatchObject({ meta: "build-server" });
    expect(lens.find((row) => row.key === "group:space:primary:support")).not.toHaveProperty("meta");
    const projects = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "project" }, data(), ui());
    expect(projects.find((row) => row.key === "group:project:primary:mos")).not.toHaveProperty("meta");
  });
});

describe("search and status chips (95.4)", () => {
  it("searches every space and keeps each result's place (space › agent)", () => {
    const rows = buildSidebarModel(SCOPES, data(), ui({ query: "deploy" }));
    const list = listRows(rows);
    expect(list[0]).toMatchObject({ type: "head", label: "Results", count: 2, note: "of 13" });
    expect(keys(list)).toEqual(["head:list", "group:space:build:deploy", "item:a:build:deploy-check", "item:t:build:deploy"]);
  });

  it("a status chip narrows to that status; ancestors stay so the tree reads", () => {
    const rows = buildSidebarModel(SCOPES, data(), ui({ chips: ["needs-you"] }));
    expect(keys(listRows(rows))).toEqual(["head:list", "group:space:primary:factory", "item:a:primary:factory", "item:a:primary:ws9", "group:space:build:deploy", "item:a:build:deploy-check"]);
  });
});

describe("row limit", () => {
  it("shows the first N roots and a 'N more' row, keeping rows that need attention", () => {
    const many = data();
    many.items = Array.from({ length: 40 }, (_, index) => item(`t:${index}`, { space: "primary:factory", status: index === 33 ? "needs-you" : "idle" }));
    many.splits = [];
    const rows = buildSidebarModel({ ...SCOPES, rowLimit: 10 }, many, ui());
    const list = listRows(rows);
    expect(list.filter((row) => row.type === "item")).toHaveLength(11);
    expect(list.at(-1)).toMatchObject({ type: "more", label: "29 more in factory" });
  });
});

describe("scopeItems (scoped tabs, 95.12)", () => {
  it("a space, computer, project or folder scope keeps only its own rows", () => {
    const all = data();
    expect(scopeItems(all, { kind: "space", id: "primary:support" }).map((entry) => entry.key)).toEqual(["t:mail", "t:old"]);
    expect(scopeItems(all, { kind: "computer", id: "build" })).toHaveLength(2);
    expect(scopeItems(all, { kind: "project", id: "build:site" })).toHaveLength(2);
    expect(scopeItems(all, { kind: "folder", id: "primary:~/projects" }).every((entry) => entry.computer === "primary" && entry.folder === "~/projects")).toBe(true);
  });
});

describe("rowHeight", () => {
  it("rows are 28, computers 30, the projects caption 22, the divider 9, each plus the 1px gap (Figma 95.16)", () => {
    expect(rowHeight({ type: "computer" } as SidebarRow)).toBe(31);
    expect(rowHeight({ type: "item" } as SidebarRow)).toBe(29);
    expect(rowHeight({ type: "sub" } as SidebarRow)).toBe(23);
    expect(rowHeight({ type: "divider" } as SidebarRow)).toBe(10);
  });
});
