import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
    const statePath = join(homePath, "system", "terminal-workspaces.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    for (const w of Object.values(state.workspaces) as Array<{ tabs: Record<string, Record<string, unknown>>; nextAddressNumber?: number }>) {
      delete w.nextAddressNumber;
      for (const tab of Object.values(w.tabs)) delete tab.addressNumber;
    }
    await writeFile(statePath, JSON.stringify(state));
    const reloaded = new TerminalWorkspaceStore({ homePath });
    const directory = createTerminalDirectory({ store: reloaded });
    expect((await directory.list()).map((entry) => entry.localAddress)).toEqual(["main/1", "main/2"]);
    await reloaded.createTab(workspace.id, { name: "new", cwd: "" });
    expect((await directory.list()).map((entry) => entry.localAddress)).toEqual(["main/1", "main/2", "main/3"]);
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
