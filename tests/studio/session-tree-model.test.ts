// Outcome: the sidebar shows every computer's projects and sessions in Figma order, with honest counts.
// Faults detected: wrong grouping, a computer with nothing running shown with a bare name, the pinned
// slot below Chats, filters hiding a match's parents, an uncapped 10k+ row list.
import { describe, expect, it } from "vitest";
import { activeTabBranch, buildSessionTree, fleetHealth, type TreeComputer } from "@matrix-os/ui/studio/model";

// Figma section 89 / 3b.14: the status bar shows the active tab's branch: its terminal's own branch, else its project's
// default branch. Fault: a branch from another project, or a stale branch with no project tab active.
describe("active tab branch", () => {
  it("prefers the terminal's branch, falls back to its project's default, and is empty without either", () => {
    const projects = [{ slug: "site", name: "site", defaultBranch: "main" }, { slug: "api", name: "api", defaultBranch: "trunk" }];
    expect(activeTabBranch({ session: { branch: "fix-ci" }, project: { slug: "site" }, projects })).toBe("fix-ci");
    expect(activeTabBranch({ session: { branch: undefined }, project: { slug: "site" }, projects })).toBe("main");
    expect(activeTabBranch({ project: { slug: "api" }, projects })).toBe("trunk");
    expect(activeTabBranch({ project: null, projects })).toBeUndefined();
    expect(activeTabBranch({ project: { slug: "gone" }, projects })).toBeUndefined();
  });
});

const main: TreeComputer = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [
    { id: "matrix-os", name: "matrix-os", meta: "main", sessions: [
      { id: "s1", title: "fix-ci · claude", kind: "terminal", status: "working", meta: "2m" },
      { id: "s2", title: "ux-pass · codex", kind: "terminal", status: "needs-you" },
      { id: "s3", title: "dev server", kind: "terminal", status: "idle" },
    ], workspaces: [{ id: "wt", name: "fix-ci worktree", sessions: [{ id: "s4", title: "worktree shell", kind: "terminal", status: "done" }] }] },
  ],
};
const mac: TreeComputer = { id: "local", label: "This Mac", kind: "local", connection: "connected", projects: [{ id: "site", name: "matrix-os-site", sessions: [] }] };

describe("session tree", () => {
  it("groups computer → project → workspace → session, then Pinned above Chats", () => {
    const rows = buildSessionTree({
      computers: [main, mac], selection: "all",
      pinned: [{ id: "m", title: "Matrix", status: "idle" }],
      chats: [{ id: "c1", title: "Plan my week", status: "idle" }],
    });
    expect(rows.map((r) => r.type)).toEqual([
      "computer", "project", "session", "session", "session", "workspace", "session",
      "computer", "project", "section", "chat", "section", "chat",
    ]);
    const sections = rows.filter((r) => r.type === "section").map((r) => (r.type === "section" ? r.section : ""));
    expect(sections).toEqual(["pinned", "chats"]);
  });

  it("counts working and needs-you as running, and says idle when nothing runs", () => {
    const rows = buildSessionTree({ computers: [main, mac], selection: "all" });
    const metas = rows.flatMap((r) => (r.type === "computer" ? [r.meta] : []));
    expect(metas).toEqual(["2 running", "idle"]);
  });

  it("one computer selection shows only that computer", () => {
    const rows = buildSessionTree({ computers: [main, mac], selection: "local" });
    expect(rows.filter((r) => r.type === "computer")).toHaveLength(1);
  });

  it("collapsing a project hides its sessions; a filter keeps the match's parents", () => {
    const collapsed = buildSessionTree({ computers: [main], selection: "all", collapsed: { "p:computer:main:matrix-os": true } });
    expect(collapsed.filter((r) => r.type === "session")).toHaveLength(0);
    const filtered = buildSessionTree({ computers: [main, mac], selection: "all", filter: "worktree shell" });
    expect(filtered.slice(0, 4).map((r) => r.type)).toEqual(["computer", "project", "workspace", "session"]);
  });

  it("caps the session tree at 10,000 rows with the cap row after it; the docked Chats section follows", () => {
    const big: TreeComputer = { ...main, projects: [{ id: "p", name: "p", sessions: Array.from({ length: 10_050 }, (_, i) => ({ id: `s${i}`, title: `s${i}`, kind: "terminal" as const, status: "idle" as const })) }] };
    const rows = buildSessionTree({ computers: [big], selection: "all" });
    expect(rows).toHaveLength(10_002);
    expect(rows[10_000]).toMatchObject({ type: "cap", shown: 10_000 });
    expect(rows.at(-1)).toMatchObject({ type: "section", section: "chats" });
  });
});

describe("fleet health", () => {
  it("zero computers is never healthy", () => {
    const health = fleetHealth([], true);
    expect(health.healthy).toBe(false);
    expect(health.text).toBe("No computers");
  });

  it("matches the Figma status bar copy", () => {
    const four = [
      { id: "a", label: "Main computer", connection: "connected" as const },
      { id: "b", label: "This Mac", connection: "connected" as const },
      { id: "c", label: "build", connection: "connected" as const },
      { id: "d", label: "kiki", connection: "reconnecting" as const },
    ];
    expect(fleetHealth(four, true)).toMatchObject({ text: "4 computers", reconnecting: 1, healthy: false });
    expect(fleetHealth([{ ...four[0]!, connection: "offline" }, four[1]!], true).text).toBe("Main computer offline");
    expect(fleetHealth(four.slice(0, 2), false).text).toBe("2 computers · Not signed in");
    expect(fleetHealth(four.slice(0, 3), true)).toMatchObject({ healthy: true, tone: "ok" });
  });

  // Figma section 89 Status bar · 1 computer (3435:237907, t1jb on QA 746e014ef4): one computer is named with its kind
  // icon, not "1 computer" with the stack. Fault: the single computer reduced to a count.
  it("names a single computer and carries its kind for the icon", () => {
    expect(fleetHealth([{ id: "a", label: "Main computer", connection: "connected", kind: "matrix" }], true))
      .toMatchObject({ text: "Main computer", kind: "matrix", healthy: true, total: 1 });
    expect(fleetHealth([{ id: "a", label: "Main computer", connection: "reconnecting", kind: "matrix" }], true))
      .toMatchObject({ text: "Main computer", kind: "matrix", reconnecting: 1 });
    expect(fleetHealth([{ id: "a", label: "Main computer", connection: "offline", kind: "matrix" }], true).text).toBe("Main computer offline");
    expect(fleetHealth([{ id: "a", label: "Main computer", connection: "connected", kind: "matrix" }], false).text).toBe("1 computer · Not signed in");
    const two = fleetHealth([{ id: "a", label: "A", connection: "connected" }, { id: "b", label: "B", connection: "connected" }], true);
    expect(two.text).toBe("2 computers");
    expect(two.kind).toBeUndefined();
  });
});
