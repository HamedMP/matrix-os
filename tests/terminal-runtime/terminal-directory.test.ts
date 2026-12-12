import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalDirectoryEntrySchema } from "@matrix-os/contracts/terminal-search";
import { createTerminalDirectory } from "../../packages/terminal-runtime/src/terminal-directory.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function store() {
  const homePath = await mkdtemp(join(tmpdir(), "mdir-"));
  roots.push(homePath);
  await mkdir(join(homePath, "system"), { recursive: true });
  return { homePath, store: new TerminalWorkspaceStore({ homePath }) };
}

describe("terminal directory", () => {
  it("address is <space>/<n> and stable across reorder of other tabs", async () => {
    const { store: s } = await store();
    const workspace = await s.ensureWorkspace();
    const a = await s.createTab(workspace.id, { name: "a", cwd: "" });
    const b = await s.createTab(workspace.id, { name: "b", cwd: "" });
    const c = await s.createTab(workspace.id, { name: "c", cwd: "" });
    const directory = createTerminalDirectory({ store: s });
    const before = Object.fromEntries((await directory.list()).map((entry) => [entry.name, entry.localAddress]));
    expect(before).toEqual({ a: "main/1", b: "main/2", c: "main/3" });
    const current = (await s.listWorkspaces())[0]!;
    await s.reorderTabs(workspace.id, { tabIds: [c.id, a.id, b.id], baseRevision: current.revision });
    await s.removeTab({ workspaceId: workspace.id, tabId: a.id });
    const d = await s.createTab(workspace.id, { name: "d", cwd: "" });
    const after = Object.fromEntries((await directory.list()).map((entry) => [entry.name, entry.localAddress]));
    expect(after).toEqual({ b: "main/2", c: "main/3", d: "main/4" });
    expect(d.id).toBeDefined();
    for (const entry of await directory.list()) expect(TerminalDirectoryEntrySchema.safeParse(entry).success).toBe(true);
  });

  it("numbers tabs from before spec 2772 once, oldest first, and keeps them", async () => {
    const { homePath, store: s } = await store();
    const workspace = await s.ensureWorkspace();
    await s.createTab(workspace.id, { name: "old-1", cwd: "" });
    await s.createTab(workspace.id, { name: "old-2", cwd: "" });
    // State from before spec 2772 has no address facts file.
    await rm(join(homePath, "system", "terminal-workspaces", "address-facts.json"), { force: true });
    const reloaded = new TerminalWorkspaceStore({ homePath });
    const directory = createTerminalDirectory({ store: reloaded });
    expect((await directory.list()).map((entry) => entry.localAddress)).toEqual(["main/1", "main/2"]);
    await reloaded.createTab(workspace.id, { name: "new", cwd: "" });
    expect((await directory.list()).map((entry) => entry.localAddress)).toEqual(["main/1", "main/2", "main/3"]);
  });

  // Fault detected (integrator, flaky run): tabs or projects created in the same millisecond
  // were ordered by their random id, so "oldest first" numbering came out either way.
  it("numbers legacy tabs and names projects in creation order when timestamps tie", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "mdir-"));
    roots.push(homePath);
    await mkdir(join(homePath, "system"), { recursive: true });
    const frozen = new Date("2026-12-08T10:00:00.000Z");
    for (let run = 0; run < 8; run += 1) {
      const s = new TerminalWorkspaceStore({ homePath: join(homePath, `run-${run}`), now: () => frozen });
      await mkdir(join(homePath, `run-${run}`, "system"), { recursive: true });
      const workspace = await s.ensureWorkspace();
      for (const name of ["t1", "t2", "t3", "t4"]) await s.createTab(workspace.id, { name, cwd: "" });
      await rm(join(homePath, `run-${run}`, "system", "terminal-workspaces", "address-facts.json"), { force: true });
      const reloaded = new TerminalWorkspaceStore({ homePath: join(homePath, `run-${run}`), now: () => frozen });
      const directory = createTerminalDirectory({ store: reloaded });
      expect((await directory.list()).map((entry) => `${entry.name}=${entry.localAddress}`))
        .toEqual(["t1=main/1", "t2=main/2", "t3=main/3", "t4=main/4"]);
      const one = await reloaded.ensureWorkspace({ projectId: "proj_one" });
      const two = await reloaded.ensureWorkspace({ projectId: "proj_two" });
      await reloaded.createTab(one.id, { name: "x", cwd: "" });
      await reloaded.createTab(two.id, { name: "y", cwd: "" });
      const named = createTerminalDirectory({ store: reloaded, projectFolder: async () => "/home/m/projects/site" });
      const spaces = Object.fromEntries((await named.list()).map((entry) => [entry.name, entry.space]));
      expect(spaces.x).toBe("site");
    }
  });

  it("names project spaces after their folder and keeps two same-named projects apart", async () => {
    const { store: s } = await store();
    const one = await s.ensureWorkspace({ projectId: "proj_one" });
    const two = await s.ensureWorkspace({ projectId: "proj_two" });
    await s.createTab(one.id, { name: "x", cwd: "" });
    await s.createTab(two.id, { name: "y", cwd: "" });
    const folders: Record<string, string> = { proj_one: "/home/m/projects/Matrix OS Site", proj_two: "/other/matrix-os-site" };
    const directory = createTerminalDirectory({ store: s, projectFolder: async (id) => folders[id] });
    const spaces = (await directory.list()).map((entry) => entry.space);
    expect(spaces[0]).toBe("matrix-os-site");
    expect(spaces[1]).not.toBe("matrix-os-site");
    expect(spaces[1]).toMatch(/^matrix-os-site-/);
  });

  // Fault detected (review of #4088): spaces were assigned again on every
  // listing, so deleting the first of two same-named projects moved the second
  // one's addresses, and the deleted project's addresses opened another terminal.
  it("keeps a project's space when a same-named project is deleted, and never gives a deleted space again", async () => {
    const { homePath, store: s } = await store();
    const one = await s.ensureWorkspace({ projectId: "proj_one" });
    const two = await s.ensureWorkspace({ projectId: "proj_two" });
    await s.createTab(one.id, { name: "x", cwd: "" });
    await s.createTab(two.id, { name: "y", cwd: "" });
    const folders: Record<string, string> = { proj_one: "/a/site", proj_two: "/b/site", proj_three: "/c/site" };
    const directory = createTerminalDirectory({ store: s, projectFolder: async (id) => folders[id] });
    const before = Object.fromEntries((await directory.list()).map((entry) => [entry.name, entry.localAddress]));
    expect(before.x).toBe("site/1");
    expect(before.y).toMatch(/^site-.+\/1$/);

    await s.removeWorkspace(one.id);
    const three = await s.ensureWorkspace({ projectId: "proj_three" });
    await s.createTab(three.id, { name: "z", cwd: "" });
    // A new store reads the spaces back from disk.
    const reread = createTerminalDirectory({ store: new TerminalWorkspaceStore({ homePath }), projectFolder: async (id) => folders[id] });
    const after = Object.fromEntries((await reread.list()).map((entry) => [entry.name, entry.localAddress]));
    expect(after.y).toBe(before.y);
    expect(after.z).not.toBe("site/1");
    expect(Object.values(after)).not.toContain("site/1");
  });

  it("does not name a project's space while its folder cannot be read", async () => {
    const { store: s } = await store();
    const project = await s.ensureWorkspace({ projectId: "proj_one" });
    await s.createTab(project.id, { name: "x", cwd: "" });
    let fail = true;
    const directory = createTerminalDirectory({
      store: s,
      projectFolder: async () => { if (fail) throw new Error("projects unavailable"); return "/a/site"; },
    });
    expect(await directory.list()).toEqual([]);
    fail = false;
    expect((await directory.list()).map((entry) => entry.localAddress)).toEqual(["site/1"]);
  });

  // Fault detected (review of #4088): Chat-scoped tabs were listed, but an address
  // link attaches without Chat context, so the WebSocket route refused them.
  it("leaves Chat-scoped tabs out, since an address link cannot attach to them", async () => {
    const { store: s } = await store();
    const workspace = await s.ensureWorkspace();
    await s.createTab(workspace.id, { name: "mine", cwd: "" });
    await s.createTab(workspace.id, { name: "chat", cwd: "", accessScope: "chat" });
    const directory = createTerminalDirectory({ store: s });
    expect((await directory.list()).map((entry) => entry.name)).toEqual(["mine"]);
  });

  it("prefers the agent's reported status for live tabs", async () => {
    const { store: s } = await store();
    const workspace = await s.ensureWorkspace();
    const tab = await s.createTab(workspace.id, { name: "agent", cwd: "" });
    const directory = createTerminalDirectory({
      store: s,
      agentStatus: { list: async () => [{ ref: { workspaceId: workspace.id, tabId: tab.id }, status: "blocked", reportedAt: "2026-12-08T01:00:00.000Z", source: "osc" }] },
    });
    expect((await directory.list())[0]).toMatchObject({ status: "blocked", statusAt: "2026-12-08T01:00:00.000Z" });
  });
});
