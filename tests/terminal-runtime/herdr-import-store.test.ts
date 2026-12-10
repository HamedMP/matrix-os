// Detects (Herdr import phase 3b, WS-1 decision): adopted Herdr spaces written into the
// strict legacy workspace files (an older runtime would refuse its whole state), an adopted
// space or tab duplicated on a second adopt, identifiers that change when Herdr renames the
// space, and adopted tabs that are not ordinary running TerminalRefs.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalWorkspaceSchema } from "@matrix-os/contracts";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });
async function store() {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-herdr-import-store-"));
  homes.push(homePath);
  return { homePath, store: new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" }) };
}
const SPACE = { id: "spe474ff3ac540877c875fedcb7c2b6d4a", name: "matrix-os" };
const name = (n: number) => `matrix-tab-${n.toString(16).padStart(32, "0")}`;

describe("adopted Herdr spaces in the workspace store", () => {
  it("keeps one workspace per owner session and Herdr space, with stable ids and a name that follows Herdr", async () => {
    const { store: s } = await store();
    const first = await s.adoptHerdrWorkspace({ herdrSession: "default", herdrSpace: SPACE });
    expect(TerminalWorkspaceSchema.parse(first)).toMatchObject({ scope: "herdr", herdrSession: "default", herdrSpace: SPACE, tabs: [] });
    const renamed = await s.adoptHerdrWorkspace({ herdrSession: "default", herdrSpace: { ...SPACE, name: "matrix" } });
    expect(renamed.id).toBe(first.id);
    expect(renamed).toMatchObject({ herdrSpace: { id: SPACE.id, name: "matrix" } });
    const other = await s.adoptHerdrWorkspace({ herdrSession: "work", herdrSpace: SPACE });
    expect(other.id).not.toBe(first.id);
    // The owner's main workspace is unaffected and still unique.
    const main = await s.ensureWorkspace();
    expect((await s.listWorkspaces()).map((workspace) => workspace.scope).sort()).toEqual(["herdr", "herdr", "main"]);
    expect(main.scope).toBe("main");
  });

  it("records adopted terminals as running tabs at their herdr address, once", async () => {
    const { store: s } = await store();
    const workspace = await s.adoptHerdrWorkspace({ herdrSession: "default", herdrSpace: SPACE });
    const entries = [
      { internalName: name(1), address: "t1jb", name: "integration lead", cwd: "projects/matrix-os" },
      { internalName: name(2), address: "t22r", name: null, cwd: null },
    ];
    const tabs = await s.adoptHerdrTabs(workspace.id, entries);
    expect(tabs.map((tab) => ({ name: tab.name, status: tab.status, cwd: tab.cwd }))).toEqual([
      { name: "integration lead", status: "running", cwd: "projects/matrix-os" },
      { name: "t22r", status: "running", cwd: "" },
    ]);
    expect((await s.adoptHerdrTabs(workspace.id, entries)).map((tab) => tab.id)).toEqual(tabs.map((tab) => tab.id));
    const runtime = await s.getRuntimeWorkspace(workspace.id);
    expect(Object.values(runtime!.tabs).map((tab) => [tab.zellijTabName, tab.zellijPaneId])).toEqual([
      [name(1), expect.stringMatching(/^terminal_[0-9]+$/)],
      [name(2), expect.stringMatching(/^terminal_[0-9]+$/)],
    ]);
  });

  it("persists adopted spaces only in their own versioned file, which a fresh store reads back", async () => {
    const { homePath, store: s } = await store();
    await s.ensureWorkspace();
    const workspace = await s.adoptHerdrWorkspace({ herdrSession: "default", herdrSpace: SPACE });
    await s.adoptHerdrTabs(workspace.id, [{ internalName: name(1), address: "t1jb", name: "lead", cwd: "" }]);
    const dir = join(homePath, "system");
    const legacy = await readFile(join(dir, "terminal-workspaces.json"), "utf8");
    const herdrEngine = await readFile(join(dir, "terminal-workspaces", "herdr-workspaces.json"), "utf8");
    const imports = JSON.parse(await readFile(join(dir, "terminal-workspaces", "herdr-imports.json"), "utf8"));
    expect(legacy).not.toContain("\"herdr\"");
    expect(herdrEngine).not.toContain("\"scope\": \"herdr\"");
    expect(imports.version).toBe(1);
    expect(Object.keys(imports.workspaces)).toEqual([workspace.id]);
    const reread = await new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" }).listWorkspaces();
    expect(reread.find((entry) => entry.id === workspace.id)).toMatchObject({ scope: "herdr", tabs: [{ name: "lead", status: "running" }] });
  });
});
