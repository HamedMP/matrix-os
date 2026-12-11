// Sidebar slice 5 (fid-shell; Figma 97.3 space page, 97.5 computer page): the scope pages' models, built from the SAME
// sidebar sources and lens code as the sidebar, so a page never disagrees with the group whose ↗ opened it.
// Faults detected: a page listing items the sidebar group doesn't hold (or missing some); rows not under the Then by
// Status shelves; computer chips at one computer or missing at two; the linked project, intake rule or pinned setting
// invented or lost; a removed scope rendering stale data instead of null; stats/ports filled with numbers no source
// reports; the computer page missing its ↳ space links, projects, or spaces with items here; a tab token that changes
// between builds, collides across spaces or breaks the builtin param rule.
import { describe, expect, it } from "vitest";
import { StudioTabRefSchema } from "@matrix-os/contracts/studio";
import {
  buildComputerPageModel, buildSpacePageModel, buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, studioScopeToken,
  type SidebarComputerSource, type SidebarModelConfig, type SidebarRow, type SidebarSources,
} from "@matrix-os/ui/studio";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const CONFIG: SidebarModelConfig = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space", thenBy: "status" };

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os", folder: "code/matrix-os", branch: "main" }],
  terminals: [
    { id: "w:t1", title: "worker-1", status: "needs-you", projectId: "matrix-os", updatedAt: ago(4) },
    { id: "w:t2", title: "gateway logs", status: "working", projectId: "matrix-os", updatedAt: ago(9) },
    { id: "w:t3", title: "fix-ui", status: "idle", projectId: "matrix-os", checkout: "fix-ui", updatedAt: ago(30) },
  ],
};
const BUILD: SidebarComputerSource = {
  id: "computer:build", label: "build-server", kind: "owned", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os" }, { id: "site", name: "matrix-os-site", folder: "code/site" }],
  terminals: [
    { id: "b:t1", title: "api-soak", status: "failed", meta: "exited 1", projectId: "matrix-os", updatedAt: ago(60) },
    { id: "b:t2", title: "scratch", status: "idle", updatedAt: ago(90) },
  ],
};
const SOURCES: SidebarSources = {
  computers: [MAIN, BUILD],
  chats: [{ id: "c1", title: "Plan launch week", status: "working", projectId: "matrix-os", computerId: "computer:main", updatedAt: ago(5) }],
  now: NOW,
};

const titles = (rows: readonly SidebarRow[]) => rows.flatMap((row) => (row.type === "session" ? [row.session.title] : row.type === "chat" ? [row.chat.title] : []));
const shelves = (rows: readonly SidebarRow[]) => rows.flatMap((row) => (row.type === "group" && row.group === "shelf" ? [row.label] : []));

describe("studioScopeToken", () => {
  it("is stable, distinct per id, and a valid builtin tab param", () => {
    const ids = ["proj:matrix-os", "proj:Matrix OS", "herdr:computer:main:work:3f", "user:a", "user:b", "x".repeat(300)];
    const tokens = ids.map(studioScopeToken);
    expect(new Set(tokens).size).toBe(ids.length);
    expect(studioScopeToken("proj:matrix-os")).toBe(tokens[0]);
    expect(tokens[0]).toMatch(/^proj-matrix-os-[0-9a-f]{16}$/);
    for (const token of tokens) {
      expect(StudioTabRefSchema.safeParse({ kind: "builtin", computerId: "local", path: "__space__", params: { space: token } }).success).toBe(true);
    }
  });
});

describe("buildSpacePageModel", () => {
  it("uses a persisted owner space's exact linked folder and settings, even with no live items", () => {
    const id = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
    const computer = { kind: "runtime" as const, runtimeSlot: "primary" };
    const sources = { ...SOURCES, ownerSpaces: {
      spaces: [{ id, revision: 3, name: "Release queue", color: "cyan" as const,
        placement: { kind: "computer" as const, computer }, source: { kind: "created" as const },
        linkedProject: { folder: { computer, path: "projects/release-worktree" } }, pinned: true,
        updatedAt: new Date().toISOString() }],
      computers: { [MAIN.id]: computer },
    } };
    expect(buildSpacePageModel(CONFIG, sources, `user:${id}`)).toMatchObject({
      label: "Release queue", color: "cyan", facts: { items: 0, boundTo: "release-worktree" },
      linkedProject: { name: "release-worktree", folder: { computerId: MAIN.id, path: "projects/release-worktree" } },
      settings: { computers: MAIN.label, pinned: true, color: "cyan" },
      intake: [{ id: "repo-rule" }, { id: "by-hand" }],
    });
    expect(buildSidebarModel(CONFIG, sources).rows).toContainEqual(expect.objectContaining({
      type: "scope", scope: { kind: "space", id: `user:${id}` }, label: "Release queue",
    }));
    expect(buildSidebarModel(CONFIG, sources).rows).toContainEqual(expect.objectContaining({
      type: "group", scope: { kind: "space", id: `user:${id}`, computerId: MAIN.id }, label: "Release queue",
    }));
  });

  it("lists the space's items under the Then by Status shelves, with chips at 2+ computers", () => {
    const model = buildSpacePageModel(CONFIG, SOURCES, "proj:matrix-os")!;
    expect(model).toMatchObject({ id: "proj:matrix-os", kind: "project", label: "matrix-os", facts: { items: 5, computers: 2, boundTo: "matrix-os" } });
    expect(shelves(model.rows)).toEqual(["Needs you", "Working", "Idle"]);
    expect(titles(model.rows)).toEqual(expect.arrayContaining(["worker-1", "api-soak", "gateway logs", "Plan launch week", "fix-ui"]));
    expect(titles(model.rows)).not.toContain("scratch");
    const api = model.rows.find((row) => row.type === "session" && row.session.title === "api-soak");
    expect(api).toMatchObject({ computerChip: "build-server", failed: true });
    // The same items as the sidebar's group for this space.
    const sidebar = buildSidebarModel(CONFIG, SOURCES).rows;
    const start = sidebar.findIndex((row) => row.type === "group" && row.scope?.id === "proj:matrix-os");
    const end = sidebar.findIndex((row, index) => index > start && row.depth === 0);
    expect(new Set(titles(model.rows))).toEqual(new Set(titles(sidebar.slice(start + 1, end))));
  });

  it("drops chips when the space's items run on one computer", () => {
    const model = buildSpacePageModel(CONFIG, { ...SOURCES, computers: [MAIN] }, "proj:matrix-os")!;
    expect(model.facts.computers).toBe(1);
    expect(model.rows.some((row) => row.type === "session" && row.computerChip)).toBe(false);
  });

  it("gives the linked project, the repo rule from its root folder, and the settings it knows", () => {
    const model = buildSpacePageModel({ ...CONFIG, pins: [{ kind: "space", id: "proj:matrix-os" }] }, SOURCES, "proj:matrix-os")!;
    expect(model.linkedProject).toEqual({ name: "matrix-os", projectId: "matrix-os", computers: 2, folder: { computerId: "computer:main", path: "code/matrix-os" }, branch: "main" });
    expect(model.intake).toEqual([{ id: "repo-rule", label: "Repo rule", detail: "New terminals started in ~/code/matrix-os, on any computer" }]);
    expect(model.settings).toEqual({ kind: "Project space", color: model.color, computers: "Any computer", pinned: true });
    expect(buildSpacePageModel(CONFIG, SOURCES, "proj:matrix-os")!.settings.pinned).toBe(false);
  });

  it("resolves a tab token, reads a Herdr space as adopted, and returns null for a space that is gone", () => {
    expect(buildSpacePageModel(CONFIG, SOURCES, studioScopeToken("proj:matrix-os-site"))).toMatchObject({ label: "matrix-os-site", rows: [] });
    expect(buildSpacePageModel(CONFIG, SOURCES, "proj:nope")).toBeNull();
    const herdr: SidebarSources = {
      ...SOURCES,
      computers: [{ ...MAIN, terminals: [{ id: "w:h1", title: "build", status: "working", herdrSession: "work", herdrSpaceId: "s1", herdrSpace: "factory", herdrTabId: "t1", herdrTab: "build" }] }],
    };
    const page = buildSpacePageModel(CONFIG, herdr, "herdr:computer:main:work:s1")!;
    expect(page.kind).toBe("herdr");
    expect(page.intake).toEqual([{ id: "herdr", label: "Adopted from Herdr", detail: "Herdr space \"factory\" on Main computer" }]);
    expect(page.settings.computers).toBe("Main computer");
    expect(page.linkedProject).toBeNull();
  });

  it("names each row's attention item when the sources carry one", () => {
    const ref = { kind: "terminal" as const, computerId: "computer:main", workspaceId: "w", tabId: "t1", incarnation: "i1" };
    const sources: SidebarSources = { ...SOURCES, computers: [{ ...MAIN, terminals: [{ ...MAIN.terminals[0]!, lifecycle: { item: ref } }] }, BUILD] };
    const model = buildSpacePageModel(CONFIG, sources, "proj:matrix-os")!;
    expect(model.attention["t:computer:main:w:t1"]).toEqual(ref);
  });
});

describe("buildComputerPageModel", () => {
  it("gives the header, health facts it has, and typed empty slots for stats and ports", () => {
    const model = buildComputerPageModel(CONFIG, SOURCES, "computer:build")!;
    expect(model).toMatchObject({ id: "computer:build", label: "build-server", kind: "owned", connection: "connected", offline: false });
    expect(model.facts).toEqual({ terminals: 2, agents: 0, needsYou: 1, working: 0 });
    expect(model.stats).toBeNull();
    expect(model.ports).toBeNull();
    expect(buildComputerPageModel(CONFIG, SOURCES, studioScopeToken("computer:build"))?.id).toBe("computer:build");
    expect(buildComputerPageModel(CONFIG, SOURCES, "computer:gone")).toBeNull();
  });

  it("lists what runs here under the shelves, with each item's space link", () => {
    const model = buildComputerPageModel(CONFIG, SOURCES, "computer:main")!;
    expect(shelves(model.rows)).toEqual(["Needs you", "Working", "Idle"]);
    expect(titles(model.rows)).toEqual(expect.arrayContaining(["worker-1", "gateway logs", "fix-ui"]));
    expect(titles(model.rows)).not.toContain("api-soak");
    expect(titles(model.rows)).not.toContain("Plan launch week");
    expect(model.spaceOf["t:computer:main:w:t1"]).toEqual({ id: "proj:matrix-os", label: "matrix-os" });
  });

  it("lists projects checked out here and spaces with items here", () => {
    const model = buildComputerPageModel(CONFIG, SOURCES, "computer:main")!;
    expect(model.projects).toEqual([{ id: "matrix-os", name: "matrix-os", folder: "code/matrix-os", branch: "main", terminals: 3, checkouts: ["fix-ui"] }]);
    expect(model.spaces).toEqual([{ id: "proj:matrix-os", label: "matrix-os", color: expect.any(String), here: 3, total: 5 }]);
  });

  it("reads an offline computer's last seen time", () => {
    const model = buildComputerPageModel(CONFIG, { ...SOURCES, computers: [MAIN, { ...BUILD, connection: "offline", lastSeen: ago(3 * 24 * 60) }] }, "computer:build")!;
    expect(model.offline).toBe(true);
    expect(model.lastSeen).toBe("3d");
  });
});
