import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TerminalRuntime,
  type ZellijAttachment,
  type ZellijObserver,
  type ZellijRuntimeAdapter,
} from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalStateCorruptError, TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import { TerminalExitRecorder } from "../../packages/terminal-runtime/src/exit-recorder.js";
import { TerminalWorkspaceStore as PreStackStore } from "./fixtures/pre-2706-workspace-store.js";
import { createTerminalDirectory } from "../../packages/terminal-runtime/src/terminal-directory.js";

// Fault detected (review of #3540 and #3542): spec 2706's launch facts were
// saved in the strict schemaVersion 2 workspace file, so after a host-bundle
// rollback (which keeps the owner's home) the previous runtime rejected the
// whole file and terminals became unreachable. Launch facts now live in a
// separate file the previous reader never opens.

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

class TabsZellij implements ZellijRuntimeAdapter {
  private nextTabId = 1;
  async ensureSession(): Promise<void> { /* implicit */ }
  async createTab() {
    const tabId = this.nextTabId++;
    return { tabId, paneId: `terminal_${tabId}` };
  }
  async openAttachment(): Promise<ZellijAttachment> {
    return { write: async () => undefined, resize: async () => undefined, close: async () => undefined };
  }
  async subscribeWorkspace(): Promise<ZellijObserver> { return { close: async () => undefined }; }
  async listHeldPaneExits() { return []; }
}

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "matrix-state-rollback-"));
  homes.push(dir);
  return dir;
}

const statePath = (homePath: string) => join(homePath, "system", "terminal-workspaces.json");

/** A shell and a command tab, activated by the current runtime. */
async function writeWithCurrentRuntime(homePath: string) {
  const store = new TerminalWorkspaceStore({ homePath });
  const exits = new TerminalExitRecorder({ directory: join(homePath, "system", "terminal-workspaces", "exits") });
  await exits.prepare();
  const runtime = new TerminalRuntime({ store, zellij: new TabsZellij(), exits });
  const workspace = await runtime.ensureWorkspace({ projectId: "app" });
  const shell = await runtime.createTab(workspace.id, { name: "shell", cwd: "" });
  const command = await runtime.createTab(workspace.id, { name: "tests", cwd: "", command: ["bun", "test"] });
  await runtime.flushCheckpoints();
  return { store, workspace, shell, command };
}

describe("terminal workspace state across a rollback", () => {
  it("projects only Zellij bindings to the previous runtime during a partial engine move", async () => {
    const homePath = await home();
    const { store, workspace, shell, command } = await writeWithCurrentRuntime(homePath);
    const ref = { workspaceId: workspace.id, tabId: shell.id };
    const source = (await store.getRuntimeWorkspace(workspace.id))!.tabs[shell.id]!;
    await store.commitEngineMove(ref, source, { engine: "herdr", tabId: 99, paneId: "terminal_99", cwd: "" }, () => undefined);
    const previous = new PreStackStore({ homePath });
    const [projection] = await previous.listWorkspaces();
    expect(projection!.tabs.map((tab) => tab.id)).toEqual([command.id]);
    await previous.renameTab({ workspaceId: workspace.id, tabId: command.id }, { name: "still on Zellij", baseRevision: command.revision });
    const mixed = await new TerminalWorkspaceStore({ homePath }).getRuntimeWorkspace(workspace.id);
    expect(mixed?.tabs[command.id]?.name).toBe("still on Zellij");
    expect(mixed?.tabs[shell.id]).toMatchObject({ engine: "herdr", previousEngine: "zellij", zellijPaneId: "terminal_99" });
  });

  it("recovers the original bindings after the rollback writer dies before its durable decision", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "original", cwd: "" });
    await store.activateTab({ workspaceId: workspace.id, tabId: tab.id }, { tabId: 99, paneId: "terminal_99" });
    // Exit the isolated writer at the last guard, after the candidate projection is on disk.
    const writer = `
      import { TerminalWorkspaceStore } from "./packages/terminal-runtime/src/workspace-store.ts";
      const [homePath, wsId, tabId] = process.argv.slice(1);
      const store = new TerminalWorkspaceStore({ homePath });
      const ws = await store.getRuntimeWorkspace(wsId);
      await store.finalizeEngineRollback([{ tab: ws.tabs[tabId], session: ws.zellijSessionName.replace("matrix-h-", "matrix-w-"),
        cwd: "", processIdentity: "1:123", ids: { tabId: 4, paneId: "terminal_4" } }], () => process.exit(73));
    `;
    await expect(promisify(execFile)(process.execPath, ["--conditions=development", "--import", "tsx", "--input-type=module",
      "-e", writer, homePath, workspace.id, tab.id], { timeout: 15_000 })).rejects.toMatchObject({ code: 73 });
    const restarted = new TerminalWorkspaceStore({ homePath });
    expect(await restarted.rollbackCommitted()).toBe(false);
    expect((await restarted.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.zellijPaneId).toBe("terminal_99");
    await restarted.ensureWorkspace();
    expect(await new PreStackStore({ homePath }).listWorkspaces()).toEqual([]);
  }, 30_000);

  it("is read by the pre-stack runtime after the current one activated tabs", async () => {
    const homePath = await home();
    const { workspace, shell, command } = await writeWithCurrentRuntime(homePath);
    const saved = JSON.parse(await readFile(statePath(homePath), "utf8"));
    expect(JSON.stringify(saved)).not.toMatch(/heldOnExit|exitRecorded/);

    const previous = new PreStackStore({ homePath });
    const listed = await previous.listWorkspaces();
    expect(listed.find((entry) => entry.id === workspace.id)?.tabs.map((tab) => tab.id).sort()).toEqual([shell.id, command.id].sort());
  });

  it("keeps launch facts when the pre-stack runtime rewrites the state, and reads its state as older state", async () => {
    const homePath = await home();
    const { workspace, shell, command } = await writeWithCurrentRuntime(homePath);
    // The rolled-back runtime changes something and writes the whole file.
    const previous = new PreStackStore({ homePath });
    await previous.renameTab({ workspaceId: workspace.id, tabId: shell.id }, { name: "renamed", baseRevision: shell.revision });

    const current = new TerminalWorkspaceStore({ homePath });
    const tabs = (await current.getRuntimeWorkspace(workspace.id))!.tabs;
    expect(tabs[shell.id]).toMatchObject({ name: "renamed", heldOnExit: false });
    expect(tabs[command.id]).toMatchObject({ heldOnExit: true, exitRecorded: true });
  });

  it("reads pre-stack state, with no launch facts, as tabs that may be held", async () => {
    const homePath = await home();
    const previous = new PreStackStore({ homePath });
    const workspace = await previous.ensureWorkspace({ projectId: "app" });
    expect(workspace.id).toMatch(/^tws_/);
    const current = new TerminalWorkspaceStore({ homePath });
    const runtimeWorkspace = await current.getRuntimeWorkspace(workspace.id);
    expect(runtimeWorkspace?.id).toBe(workspace.id);
  });

  it("moves facts an earlier build saved in the state file out of it on the next write", async () => {
    const homePath = await home();
    const { store, workspace, shell } = await writeWithCurrentRuntime(homePath);
    const saved = JSON.parse(await readFile(statePath(homePath), "utf8"));
    saved.workspaces[workspace.id].tabs[shell.id].heldOnExit = false;
    await writeFile(statePath(homePath), JSON.stringify(saved));
    expect((await store.getRuntimeWorkspace(workspace.id))!.tabs[shell.id]!.heldOnExit).toBe(false);

    await store.renameTab({ workspaceId: workspace.id, tabId: shell.id }, { name: "again", baseRevision: shell.revision });
    expect(await readFile(statePath(homePath), "utf8")).not.toMatch(/heldOnExit/);
    await expect(new PreStackStore({ homePath }).listWorkspaces()).resolves.toBeTruthy();
    expect((await store.getRuntimeWorkspace(workspace.id))!.tabs[shell.id]!.heldOnExit).toBe(false);
  });

  // Fault detected (Codex review of stack #4094, P0-1): a herdr workspace in the
  // shared state file made the previous release reject every Zellij workspace.
  it("keeps Zellij workspaces readable by the previous release once a herdr workspace exists", async () => {
    const homePath = await home();
    const { workspace } = await writeWithCurrentRuntime(homePath);
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const onHerdr = await store.ensureWorkspace({ projectId: "next" });
    const ref = { workspaceId: onHerdr.id, tabId: (await store.createTab(onHerdr.id, { name: "shell", cwd: "" })).id };
    await store.activateTab(ref, { tabId: 7, paneId: "terminal_7" });
    expect(await readFile(statePath(homePath), "utf8")).not.toMatch(/matrix-h-|"engine"/);

    // The rolled-back release reads and rewrites the state; it never sees the herdr workspace.
    const previous = new PreStackStore({ homePath });
    expect((await previous.listWorkspaces()).map((entry) => entry.id)).toEqual([workspace.id]);
    await previous.ensureWorkspace({ projectId: "other" });

    const current = new TerminalWorkspaceStore({ homePath });
    expect(await current.listWorkspaces()).toHaveLength(3);
    const restored = await current.getRuntimeWorkspace(onHerdr.id);
    expect(restored).toMatchObject({ engine: "herdr", zellijSessionName: expect.stringMatching(/^matrix-h-/) });
    expect(restored!.tabs[ref.tabId]).toMatchObject({ zellijPaneId: "terminal_7", heldOnExit: false });
  });

  // Fault detected (Greptile on #4086): the rolled-back release made a workspace
  // for the same project, and the next save dropped the hidden herdr workspace.
  it("keeps a herdr workspace on disk while a rolled-back release's workspace hides it", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const onHerdr = await store.ensureWorkspace({ projectId: "next" });
    const tab = await store.createTab(onHerdr.id, { name: "shell", cwd: "" });
    const onZellij = await new PreStackStore({ homePath }).ensureWorkspace({ projectId: "next" });

    const current = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    await current.ensureWorkspace({ projectId: "other" });
    expect((await current.listWorkspaces()).map((entry) => entry.id)).not.toContain(onHerdr.id);
    await current.removeWorkspace(onZellij.id);
    expect((await current.getRuntimeWorkspace(onHerdr.id))?.tabs[tab.id]).toMatchObject({ name: "shell" });
  });

  // Fault detected (Codex review of stack #4094, round 2, P0-1): downgrade, a workspace
  // made for the same project by the old release, then upgrade. Both records must survive
  // every later save with their live tabs, and the hidden one must be reported, not silent.
  it("keeps both workspaces of a project and their live tabs across downgrade and upgrade, and reports the hidden one", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const onHerdr = await store.ensureWorkspace({ projectId: "next" });
    const herdrTab = await store.createTab(onHerdr.id, { name: "agent", cwd: "" });
    await store.activateTab({ workspaceId: onHerdr.id, tabId: herdrTab.id }, { tabId: 7, paneId: "terminal_7" });

    const previous = new PreStackStore({ homePath });
    const onZellij = await previous.ensureWorkspace({ projectId: "next" });
    const zellijTab = await previous.createTab(onZellij.id, { name: "shell", cwd: "" });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const current = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
      await current.renameTab({ workspaceId: onZellij.id, tabId: zellijTab.id }, { name: "renamed", baseRevision: zellijTab.revision });
      await current.ensureWorkspace({ projectId: "other" });
      expect(warn.mock.calls.filter(([message]) => String(message).includes("hidden behind a zellij workspace"))).toEqual([[expect.any(String), 1]]);
      const sidecar = JSON.parse(await readFile(join(homePath, "system", "terminal-workspaces", "herdr-workspaces.json"), "utf8"));
      expect(sidecar.workspaces[onHerdr.id].tabs[herdrTab.id]).toMatchObject({ zellijPaneId: "terminal_7", status: "running" });
      expect((await current.getRuntimeWorkspace(onZellij.id))!.tabs[zellijTab.id]).toMatchObject({ name: "renamed" });

      await current.removeWorkspace(onZellij.id);
      expect((await current.getRuntimeWorkspace(onHerdr.id))!.tabs[herdrTab.id]).toMatchObject({ zellijPaneId: "terminal_7", status: "running" });
    } finally { warn.mockRestore(); }
  });

  it("keeps a hidden project's space and tab numbers reserved through a rollback", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const project = { projectId: "next" };
    const original = await store.ensureWorkspace(project);
    const first = await store.createTab(original.id, { name: "first", cwd: "" });
    const second = await store.createTab(original.id, { name: "second", cwd: "" });
    await store.removeTab({ workspaceId: original.id, tabId: first.id });
    const directory = createTerminalDirectory({ store, projectFolder: async () => "/projects/site" });
    expect(await directory.list()).toMatchObject([{ localAddress: "site/2" }]);

    const previous = new PreStackStore({ homePath });
    const replacement = await previous.ensureWorkspace(project);
    await previous.createTab(replacement.id, { name: "rollback shell", cwd: "" });
    const visible = await directory.list();
    expect(visible).toHaveLength(1);
    expect(visible[0]!.space).not.toBe("site");

    await store.removeWorkspace(replacement.id);
    const next = await store.createTab(original.id, { name: "next", cwd: "" });
    expect(await directory.list()).toMatchObject([
      { ref: { tabId: second.id }, localAddress: "site/2" },
      { ref: { tabId: next.id }, localAddress: "site/3" },
    ]);
  });

  it("fails closed on an unreadable herdr workspace file instead of forgetting herdr workspaces", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    await store.ensureWorkspace({ projectId: "next" });
    const sidecar = join(homePath, "system", "terminal-workspaces", "herdr-workspaces.json");
    await rm(sidecar);
    await symlink(statePath(homePath), sidecar);
    await expect(new TerminalWorkspaceStore({ homePath }).listWorkspaces()).rejects.toThrow(TerminalStateCorruptError);
  });

  // Fault detected (review of #4088): spec 2772's address numbers and spaces
  // were saved in the strict state file, which the previous runtime rejects.
  it("keeps address facts out of the state file the previous runtime reads, and keeps them across its writes", async () => {
    const homePath = await home();
    const { store, workspace, shell, command } = await writeWithCurrentRuntime(homePath);
    const directory = createTerminalDirectory({ store, projectFolder: async () => "/home/m/site" });
    const addresses = Object.fromEntries((await directory.list()).map((entry) => [entry.ref.tabId, entry.localAddress]));
    expect(addresses).toEqual({ [shell.id]: "site/1", [command.id]: "site/2" });
    expect(await readFile(statePath(homePath), "utf8")).not.toMatch(/addressNumber|nextAddressNumber|addressSpace|retiredAddressSpaces/);

    const previous = new PreStackStore({ homePath });
    await previous.renameTab({ workspaceId: workspace.id, tabId: shell.id }, { name: "renamed", baseRevision: (await previous.getTab({ workspaceId: workspace.id, tabId: shell.id }))!.revision });
    const third = await previous.createTab(workspace.id, { name: "made after rollback", cwd: "" });

    const current = new TerminalWorkspaceStore({ homePath });
    const after = Object.fromEntries((await createTerminalDirectory({ store: current, projectFolder: async () => "/elsewhere/renamed" }).list())
      .map((entry) => [entry.ref.tabId, entry.localAddress]));
    expect(after).toEqual({ [shell.id]: "site/1", [command.id]: "site/2", [third.id]: "site/3" });
  });

  it("treats an unreadable launch facts file as older state instead of failing", async () => {
    const homePath = await home();
    const { workspace, shell } = await writeWithCurrentRuntime(homePath);
    await writeFile(join(homePath, "system", "terminal-workspaces", "launch-facts.json"), "{not json");
    const current = new TerminalWorkspaceStore({ homePath });
    expect((await current.getRuntimeWorkspace(workspace.id))!.tabs[shell.id]!.heldOnExit).toBeUndefined();
  });
});
