import { describe, expect, it } from "vitest";
import { toStudioComputers } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import { withGroup, MAX_ENTRIES } from "./collapse";
import { projectCwd } from "./projects";
import { buildSessionTree, countStatuses, markOffline, rowCount, type SessionKind, type TreeRow } from "./tree";

const Glyph = () => null;
const row = (id: string, computer: string | null, project?: string, status: SessionRow["status"] = "idle"): SessionRow => ({
  id, computer, icon: Glyph, title: id, status, open: () => undefined, ...(project ? { project: { id: project, name: project } } : {}),
});
const kinded = (entry: SessionRow, kind: SessionKind = "terminals"): TreeRow => ({ row: entry, kind });

const computers = toStudioComputers([
  { runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer" },
  { runtimeSlot: "build", label: "build", availability: "offline", kind: "ssh" },
]);

describe("toStudioComputers", () => {
  it("gives the primary the violet rabbit and reads unknown availability as reconnecting", () => {
    const [main] = toStudioComputers([{ runtimeSlot: "primary", availability: "starting" }]);
    expect(main?.identity).toEqual({ emoji: "🐇", color: "violet" });
    expect(main?.health).toBe("reconnecting");
    expect(computers[1]?.kind).toBe("ssh");
  });
});

describe("buildSessionTree", () => {
  it("never shows a terminal's raw project id: loading until the list arrives, then the name or Unknown project", () => {
    const raw = "proj_b1b5661e-ae1f-48a8-ab74-40c7935610f1";
    const loading = buildSessionTree(computers, [kinded(row("t", "primary", raw))], null);
    expect(loading.computers[0]?.projects[0]).toMatchObject({ name: "Loading project…", letter: "l" });
    const named = buildSessionTree(computers, [kinded(row("t", "primary", `primary:${raw}`))], null, {
      primary: [{ id: raw, name: "fid-j5", slug: "fid-j5", cwd: "/p" }],
    });
    expect(named.computers[0]?.projects.map((project) => [project.name, rowCount(project.kinds)])).toEqual([["fid-j5", 1]]);
    const gone = buildSessionTree(computers, [kinded(row("t", "primary", raw))], null, { primary: [] });
    expect(gone.computers[0]?.projects[0]?.name).toBe("Unknown project");
    const offline = buildSessionTree(computers, [kinded(row("t", "build", raw))], null);
    expect(offline.computers[1]?.projects[0]?.name).toBe("Unknown project");
  });

  it("groups rows computer › project › kind and sends computer-less rows to Chats", () => {
    const tree = buildSessionTree(computers, [
      kinded(row("a", "primary", "p")), kinded(row("b", "primary")), kinded(row("c", null), "chats"),
      kinded(row("d", "primary", "p"), "chats"), kinded(row("e", "primary", "p")), kinded(row("x", "gone")),
    ], null);
    expect(tree.computers.map((group) => group.computer.slot)).toEqual(["primary", "build"]);
    const project = tree.computers[0]?.projects[0];
    expect(project?.id).toBe("primary:p");
    expect(project?.kinds.map((group) => [group.kind, group.rows.map((r) => r.id)])).toEqual([["terminals", ["a", "e"]], ["chats", ["d"]]]);
    expect(project && rowCount(project.kinds)).toBe(3);
    expect(tree.computers[0]?.loose.map((group) => group.rows.map((r) => r.id))).toEqual([["b"]]);
    expect(tree.chats.map((r) => r.id)).toEqual(["c"]);
  });

  it("keeps kinds in Terminals, Chats, Agents order whatever order rows arrive", () => {
    const tree = buildSessionTree(computers, [kinded(row("g", "primary"), "agents"), kinded(row("c", "primary"), "chats"), kinded(row("t", "primary"))], null);
    expect(tree.computers[0]?.loose.map((group) => group.kind)).toEqual(["terminals", "chats", "agents"]);
  });

  it("lists a computer's projects even before they have sessions, and files rows into them by gateway id", () => {
    const projects = { primary: [{ id: "proj_kiki", name: "kiki", slug: "kiki", cwd: "projects/kiki/repo" }] };
    const empty = buildSessionTree(computers, [], null, projects);
    expect(empty.computers[0]?.projects.map((project) => [project.name, project.project?.cwd])).toEqual([["kiki", "projects/kiki/repo"]]);
    const terminal = row("t", "primary");
    terminal.project = { id: "primary:proj_kiki", name: "proj_kiki" };
    const filed = buildSessionTree(computers, [kinded(terminal)], null, projects);
    expect(filed.computers[0]?.projects).toHaveLength(1);
    expect(filed.computers[0]?.projects[0]?.name).toBe("kiki");
    expect(filed.computers[0]?.projects[0]?.kinds[0]?.rows.map((r) => r.id)).toEqual(["t"]);
  });

  it("shows only the chosen computer", () => {
    const tree = buildSessionTree(computers, [kinded(row("a", "primary")), kinded(row("b", "build"))], "build");
    expect(tree.computers.map((group) => group.computer.slot)).toEqual(["build"]);
  });

  it("counts work in flight", () => {
    expect(countStatuses([row("a", "p", undefined, "working"), row("b", "p", undefined, "needs-you"), row("c", "p", undefined, "failed")]))
      .toEqual({ working: 1, needsYou: 1, running: 2 });
  });
});

describe("sidebar groups memory", () => {
  it("moves a toggled group to the newest end and drops the oldest past the cap", () => {
    let groups: Record<string, boolean> = {};
    for (let index = 0; index < MAX_ENTRIES + 5; index += 1) groups = withGroup(groups, `g${index}`, false);
    expect(Object.keys(groups)).toHaveLength(MAX_ENTRIES);
    expect(groups.g0).toBeUndefined();
    groups = withGroup(groups, "g10", true);
    expect(Object.keys(groups).at(-1)).toBe("g10");
    expect(groups.g10).toBe(true);
  });
});

describe("projectCwd", () => {
  it("starts project terminals in the project folder under home", () => {
    expect(projectCwd("/home/matrix/home/projects/kiki/repo", "kiki")).toBe("projects/kiki/repo");
    expect(projectCwd(undefined, "kiki")).toBe("projects/kiki");
  });
});

describe("markOffline (3f.4)", () => {
  it("shows rows of an offline computer as Offline and leaves the others and chats alone", () => {
    const entries = [kinded(row("a", "primary", undefined, "working")), kinded(row("b", "build", undefined, "needs-you")), kinded(row("c", null))];
    const [a, b, c] = markOffline(entries, computers);
    expect(a?.row.status).toBe("working");
    expect(b?.row).toMatchObject({ status: "offline", meta: "Offline", metaTone: "faint" });
    expect(c?.row.status).toBe("idle");
    expect(entries[1]?.row.status).toBe("needs-you");
  });
});
