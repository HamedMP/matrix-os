// Sidebar slice 1b follow-ups (requests/sidebar-option-a.md "UX research CONFIRMED", "Hamed 14:4x: projects and folders
// are ONE thing", "Live cwd"; Figma 97.2 `3617:2`): Review shelf, Then by: Folder, the Project lens grouping by folder,
// the `folder` config alias and live folders. Faults detected: an open PR not landing on Review (or beating Needs you);
// shelves in the old order; Then by: Folder missing or nesting chats under a folder; the Project lens dropping a
// terminal outside every project into Unsorted instead of its folder group, or putting a folder-less item anywhere
// but Unsorted; the `folder` lens crashing or differing from Project; a stale live folder (wrong incarnation) moving a
// row; a cleared live folder not falling back to the launch folder; This Computer's native folder leaking onto an SSH
// machine's terminal.
import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarModelConfig } from "../../packages/ui/src/studio/model/sidebar-config";
import {
  buildSidebarModel, sidebarComputerSource, type SidebarChatSource, type SidebarComputerSource, type SidebarSources,
} from "../../packages/ui/src/studio/model/sidebar-model";
import { SIDEBAR_STATUS_SHELVES, sidebarStatusShelf } from "../../packages/ui/src/studio/model/sidebar-shelves";
import {
  sidebarLiveFolder, withEventFolders, withNativeFolders,
} from "../../packages/ui/src/studio/model/sidebar-live-folder";
import type { SidebarRow } from "../../packages/ui/src/studio/model/session-tree";
import { buildSpacePageModel } from "../../packages/ui/src/studio/model/scope-pages";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const inc = (n: number) => `ti_${String(n).padStart(32, "0")}`;

const config = (patch: Partial<SidebarModelConfig> = {}): SidebarModelConfig => ({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space", thenBy: "status", ...patch });
const describeRow = (row: SidebarRow): string => {
  const pad = "  ".repeat(row.depth);
  switch (row.type) {
    case "zone": return `${pad}zone ${row.label}`;
    case "group": return `${pad}${row.group === "shelf" ? "shelf" : row.depth > 0 && row.group === "folder" ? "folder" : "group"} ${row.label}`;
    case "session": return `${pad}terminal ${row.session.title}`;
    case "chat": return `${pad}chat ${row.chat.title}`;
    default: return `${pad}${row.type}`;
  }
};
const lines = (cfg: SidebarModelConfig, sources: SidebarSources, state = {}) => buildSidebarModel(cfg, sources, { collapsed: { "z:idle": false }, ...state }).rows.map(describeRow);

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os", folder: "code/matrix-os" }, { id: "kiki", name: "kiki" }],
  terminals: [
    { id: "w:t1", title: "gateway", status: "working", projectId: "matrix-os", cwd: "code/matrix-os/packages/gateway", updatedAt: ago(5) },
    { id: "w:t2", title: "kiki deploy", status: "idle", projectId: "kiki", cwd: "kiki", updatedAt: ago(5) },
    { id: "w:t3", title: "pantry", status: "idle", cwd: "code/pantry-ai", updatedAt: ago(5) },
    { id: "w:t4", title: "home shell", status: "idle", cwd: "", updatedAt: ago(5) },
    { id: "w:t5", title: "mystery", status: "idle", updatedAt: ago(5) },
    { id: "w:t6", title: "inside", status: "idle", cwd: "code/matrix-os/docs", updatedAt: ago(5) },
  ],
};
const CHATS: SidebarChatSource[] = [{ id: "c1", title: "Plan launch week", status: "working", updatedAt: ago(5) }];

describe("Review shelf", () => {
  it("the shelves are Needs you · Review · Working · Idle · Done", () => {
    expect(SIDEBAR_STATUS_SHELVES.map((shelf) => [shelf.id, shelf.label])).toEqual([
      ["needs-you", "Needs you"], ["review", "Review"], ["working", "Working"], ["idle", "Idle"], ["done", "Done"],
    ]);
  });

  it("an open PR goes to Review unless the item needs you; failed still folds into Needs you with the red mark", () => {
    expect(sidebarStatusShelf("working", { state: "open" })).toEqual({ shelf: "review", failed: false });
    expect(sidebarStatusShelf("idle", { state: "open" }).shelf).toBe("review");
    expect(sidebarStatusShelf("needs-you", { state: "open" }).shelf).toBe("needs-you");
    expect(sidebarStatusShelf("failed", { state: "open" })).toEqual({ shelf: "needs-you", failed: true });
    expect(sidebarStatusShelf("working", { state: "merged" }).shelf).toBe("working");
    expect(sidebarStatusShelf("working").shelf).toBe("working");
  });

  it("a space page puts rows and chats with an open PR on Review between Needs you and Working", () => {
    const computer: SidebarComputerSource = { ...MAIN, terminals: [
      { id: "w:a", title: "ux-pass", status: "working", projectId: "matrix-os", updatedAt: ago(1), pr: { state: "open" } },
      { id: "w:b", title: "reconnect", status: "working", projectId: "matrix-os", updatedAt: ago(1) },
      { id: "w:c", title: "worker", status: "needs-you", projectId: "matrix-os", updatedAt: ago(1), pr: { state: "open" } },
    ] };
    const page = buildSpacePageModel(config(), {
      computers: [computer],
      chats: [{ id: "c9", title: "PR chat", projectId: "matrix-os", status: "idle", updatedAt: ago(1), pr: { state: "open" } }],
      now: NOW,
    }, "proj:matrix-os");
    expect(page?.rows.map(describeRow)).toEqual([
      "  shelf Needs you", "    terminal worker",
      "  shelf Review", "    terminal ux-pass", "    chat PR chat",
      "  shelf Working", "    terminal reconnect",
    ]);
  });
});

describe("Project lens groups by folder (projects are folders)", () => {
  it("a project's group, then one group per non-project folder (named by its folder), then Unsorted for folder-less items only", () => {
    expect(lines(config({ groupBy: "project", thenBy: "none" }), { computers: [MAIN], chats: CHATS, now: NOW })).toEqual([
      "zone Live",
      "group matrix-os", "  terminal gateway", "  terminal inside",
      "group kiki", "  terminal kiki deploy",
      "group ~/code/pantry-ai", "  terminal pantry",
      "group ~", "  terminal home shell",
      "group Unsorted", "  chat Plan launch week", "  terminal mystery",
    ]);
  });

  it("the `folder` config value is an alias of Project (same rows, no crash)", () => {
    const sources = { computers: [MAIN], chats: CHATS, now: NOW };
    expect(lines(config({ groupBy: "folder" }), sources)).toEqual(lines(config({ groupBy: "project" }), sources));
  });

  it("a folder group's header opens its folder page (↗ scope kind folder)", () => {
    const rows = buildSidebarModel(config({ groupBy: "project" }), { computers: [MAIN], now: NOW }).rows;
    const pantry = rows.find((row) => row.type === "group" && row.label === "~/code/pantry-ai");
    expect(pantry).toMatchObject({ group: "folder", scope: { kind: "folder", id: "~/code/pantry-ai" } });
  });
});

describe("Then by: Folder", () => {
  it("inside each group, items sit under their folder; items with no folder follow directly (Space stays independent of cwd)", () => {
    expect(lines(config({ thenBy: "folder" }), { computers: [MAIN], chats: CHATS, now: NOW })).toEqual([
      "zone Live",
      "group matrix-os",
      "  folder ~/code/matrix-os/packages/gateway", "    terminal gateway",
      "group kiki",
      "  folder ~/kiki", "    terminal kiki deploy",
      "group Unsorted",
      "  folder ~/code/pantry-ai", "    terminal pantry",
      "  folder ~", "    terminal home shell",
      "  folder ~/code/matrix-os/docs", "    terminal inside",
      "  chat Plan launch week",
      "  terminal mystery",
    ]);
  });

  it("in the Project lens, a project's sub-folders split its group", () => {
    const rows = lines(config({ groupBy: "project", thenBy: "folder" }), { computers: [MAIN], now: NOW });
    expect(rows.slice(0, 6)).toEqual([
      "zone Live", "group matrix-os", "  folder ~/code/matrix-os/packages/gateway", "    terminal gateway", "  folder ~/code/matrix-os/docs", "    terminal inside",
    ]);
  });

  it("is off in the Status lens, like Then by: Status", () => {
    const sources = { computers: [MAIN], now: NOW };
    expect(lines(config({ groupBy: "status", thenBy: "folder" }), sources)).toEqual(lines(config({ groupBy: "status", thenBy: "none" }), sources));
  });
});

describe("live folder", () => {
  it("uses a current folder only when its incarnation matches the listed tab", () => {
    expect(sidebarLiveFolder(inc(1), { cwd: "code/x", incarnation: inc(1), updatedAt: ago(1) })).toBe("code/x");
    expect(sidebarLiveFolder(inc(1), { cwd: "code/x", incarnation: inc(2), updatedAt: ago(1) })).toBeNull();
    expect(sidebarLiveFolder(undefined, { cwd: "code/x", incarnation: inc(1), updatedAt: ago(1) })).toBeNull();
    expect(sidebarLiveFolder(inc(1), { cwd: "", incarnation: inc(1), updatedAt: ago(1) })).toBe("");
    expect(sidebarLiveFolder(inc(1), null)).toBeNull();
    expect(sidebarLiveFolder(inc(1), { cwd: "../etc", incarnation: inc(1), updatedAt: ago(1) })).toBeNull();
    expect(sidebarLiveFolder(inc(1), { cwd: "/etc", incarnation: inc(1), updatedAt: ago(1) })).toBeNull();
  });

  it("the current folder wins over the launch folder for Project lens and Then by: Folder; display only", () => {
    const computer = sidebarComputerSource({
      id: "computer:main", label: "Main", kind: "matrix", connection: "connected", now: NOW,
      projects: [{ slug: "matrix-os", name: "matrix-os", localPath: "/home/matrix/home/code/matrix-os" }],
      sessions: [
        { name: "w:t1", title: "moved", incarnation: inc(1), projectId: "matrix-os", cwd: "code/matrix-os", currentFolder: { cwd: "code/pantry-ai", incarnation: inc(1), updatedAt: ago(1) } },
        { name: "w:t2", title: "stale", incarnation: inc(2), projectId: "matrix-os", cwd: "code/matrix-os", currentFolder: { cwd: "code/pantry-ai", incarnation: inc(9), updatedAt: ago(1) } },
        { name: "w:t3", title: "came back", incarnation: inc(3), cwd: "tmp", currentFolder: { cwd: "code/matrix-os/src", incarnation: inc(3), updatedAt: ago(1) } },
      ],
    });
    expect(computer.projects).toEqual([{ id: "matrix-os", name: "matrix-os", folder: "code/matrix-os" }]);
    expect(lines(config({ groupBy: "project", thenBy: "none" }), { computers: [computer], now: NOW })).toEqual([
      "zone Live",
      "group matrix-os", "  terminal stale", "  terminal came back",
      "group ~/code/pantry-ai", "  terminal moved",
    ]);
  });

  it("a cwd event updates the folder; a null event clears it back to the launch folder; no event keeps the listed one", () => {
    const sessions = [
      { name: "w:t1", incarnation: inc(1), cwd: "a", currentFolder: { cwd: "b", incarnation: inc(1), updatedAt: ago(2) } },
      { name: "w:t2", incarnation: inc(2), cwd: "a", currentFolder: { cwd: "b", incarnation: inc(2), updatedAt: ago(2) } },
      { name: "w:t3", incarnation: inc(3), cwd: "a", currentFolder: { cwd: "b", incarnation: inc(3), updatedAt: ago(2) } },
      { name: "w:t4", incarnation: inc(4), cwd: "a" },
    ];
    const tabs = {
      "w:t1": { ref: { workspaceId: "w", tabId: "t1" }, currentFolder: { cwd: "c", incarnation: inc(1), updatedAt: ago(1) } },
      "w:t2": { ref: { workspaceId: "w", tabId: "t2" }, currentFolder: null },
      "w:t3": { ref: { workspaceId: "w", tabId: "t3" } },
      "w:t4": { ref: { workspaceId: "w", tabId: "t4" }, currentFolder: { cwd: "d", incarnation: inc(99), updatedAt: ago(1) } },
    };
    const merged = withEventFolders(sessions, tabs);
    expect(merged.map((session) => sidebarLiveFolder(session.incarnation, session.currentFolder))).toEqual(["c", null, "b", null]);
    expect(withEventFolders(sessions, {})).toBe(sessions);
  });

  it("Electron This Computer: native facts match by address only, never an SSH machine's terminal", () => {
    const local: SidebarComputerSource = { id: "local", label: "This Mac", kind: "local", connection: "connected", projects: [], terminals: [
      { id: "t1", title: "one", status: "idle" }, { id: "t2", title: "two", status: "idle" },
    ] };
    const ssh: SidebarComputerSource = { id: "ssh:box", label: "box", kind: "ssh", connection: "connected", projects: [], terminals: [{ id: "box/t1", title: "remote", status: "idle" }] };
    const facts = [
      { id: "t1", currentFolder: { cwd: "code/x", updatedAt: ago(1) } },
      { id: "t2" },
      { id: "box/t1", currentFolder: { cwd: "code/remote", updatedAt: ago(1) } },
    ];
    expect(withNativeFolders(local, facts).terminals.map((t) => t.currentFolder ?? null)).toEqual(["code/x", null]);
    expect(withNativeFolders(ssh, facts)).toBe(ssh);
  });
});
