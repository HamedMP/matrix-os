import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

describe("terminal workspace store", () => {

  it("keeps a look on the chosen tab across reconnects and clears it independently of pinning", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-pane-look-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace({ projectId: "matrix-os" });
    const left = await store.createTab(workspace.id, { name: "fix-ci", cwd: "projects/matrix-os" });
    const right = await store.createTab(workspace.id, { name: "docs-sync", cwd: "projects/matrix-os" });
    const ref = { workspaceId: workspace.id, tabId: right.id };
    const selected = await store.updateTabUiState(ref, { baseRevision: right.revision, expectedIncarnation: right.incarnation, themeOverrideId: "paper" });
    await store.updateTabUiState(ref, { baseRevision: selected.revision, pinned: true });

    const reopened = new TerminalWorkspaceStore({ homePath });
    const restored = await reopened.getTab(ref);
    expect(restored?.uiState).toMatchObject({ themeOverrideId: "paper", pinned: true });
    const legacyState = await readFile(join(homePath, "system", "terminal-workspaces.json"), "utf8");
    expect(legacyState).not.toContain("themeOverrideId");
    expect((await reopened.getTab({ workspaceId: workspace.id, tabId: left.id }))?.uiState?.themeOverrideId).toBeUndefined();

    const cleared = await reopened.updateTabUiState(ref, { baseRevision: restored!.revision, expectedIncarnation: restored!.incarnation, themeOverrideId: null });
    expect(cleared.uiState?.themeOverrideId).toBeUndefined();
    expect(cleared.uiState?.pinned).toBe(true);
    expect((await store.getTab(ref))?.uiState?.themeOverrideId).toBeUndefined();
  });

  it("rejects a pane look chosen for a removed terminal after reusing its tab ID and revision", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-pane-look-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const original = await store.createTab(workspace.id, { name: "original", cwd: "projects" });
    const ref = { workspaceId: workspace.id, tabId: original.id };
    await store.removeTab(ref);
    const replacement = await store.createTab(workspace.id, { tabId: ref.tabId, name: "replacement", cwd: "projects" });
    expect(replacement.revision).toBe(original.revision);
    expect(replacement.incarnation).not.toBe(original.incarnation);
    const patch = { baseRevision: original.revision, expectedIncarnation: original.incarnation, themeOverrideId: "paper" };
    await expect(store.updateTabUiState(ref, patch)).rejects.toMatchObject({ code: "conflict" });
    expect((await store.getTab(ref))?.uiState?.themeOverrideId).toBeUndefined();
  });
  it("makes workspace state and background scrollback renames directory-durable", async () => {
    const source = await readFile(
      join(process.cwd(), "packages/terminal-runtime/src/workspace-store.ts"),
      "utf8",
    );
    expect(source).toContain("await writeTextAtomic(this.statePath");
    expect(source).toContain("await writeTextAtomic(target, content)");
    expect(source).toContain('const directoryHandle = await open(dirname(path), "r")');
    expect(source).toContain("await directoryHandle.sync()");
    expect(source).toContain("await rm(temporaryPath, { force: true })");
  });

  it("enforces one durable workspace per project and one reserved main workspace", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-workspaces-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });

    const main = await store.ensureWorkspace();
    const firstProject = await store.ensureWorkspace({ projectId: "matrix-os" });
    const sameProject = await store.ensureWorkspace({ projectId: "matrix-os" });
    const tab = await store.createTab(firstProject.id, { name: "tests", cwd: "projects/matrix-os" });
    const pinnedTab = await store.updateTabUiState(
      { workspaceId: firstProject.id, tabId: tab.id },
      { pinned: true, baseRevision: tab.revision },
    );

    expect(main.scope).toBe("main");
    expect(sameProject.id).toBe(firstProject.id);
    expect(tab.workspaceId).toBe(firstProject.id);
    expect((await store.listWorkspaces()).map((workspace) => workspace.id)).toEqual([main.id, firstProject.id]);

    const restarted = new TerminalWorkspaceStore({ homePath });
    expect(await restarted.getTab({ workspaceId: firstProject.id, tabId: tab.id })).toMatchObject({
      name: "tests",
      accessScope: "owner",
      revision: pinnedTab.revision,
      uiState: { pinned: true },
    });

    const persisted = JSON.parse(await readFile(join(homePath, "system", "terminal-workspaces.json"), "utf8"));
    expect(persisted.schemaVersion).toBe(2);
    expect(persisted.workspaces[firstProject.id].zellijSessionName).toMatch(/^matrix-w-[0-9a-f]{32}$/);
    expect(persisted.workspaces[firstProject.id].tabs[tab.id].zellijTabName).toMatch(/^matrix-tab-[0-9a-f]{32}$/);
    expect(JSON.stringify(await store.listWorkspaces())).not.toContain("zellij");
  });

  it("persists a control-heavy snapshot at the public ANSI limit", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-snapshot-capacity-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "capacity", cwd: "" });
    const ansi = "\u0001".repeat(5 * 1024 * 1024);
    const scrollback = Array.from(
      { length: Math.ceil(ansi.length / 16_384) },
      (_, index) => ansi.slice(index * 16_384, (index + 1) * 16_384),
    );

    await expect(store.importSnapshot(
      { workspaceId: workspace.id, tabId: tab.id },
      { ansi, viewport: [], scrollback, seq: 1 },
    )).resolves.toMatchObject({ ansi, scrollback, seq: 1 });
    await expect(store.readSnapshot({ workspaceId: workspace.id, tabId: tab.id }))
      .resolves.toMatchObject({ ansi, scrollback, seq: 1 });
  });

  it("does not advance revisions when an exited-tab checkpoint is retried", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-exit-retry-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace({ projectId: "matrix-os" });
    const tab = await store.createTab(workspace.id, { name: "agent", cwd: "projects/matrix-os" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };

    const exited = await store.markTabExited(ref, 0);
    const workspaceAfterExit = (await store.listWorkspaces()).find((entry) => entry.id === workspace.id)!;
    const retried = await store.markTabExited(ref, 0);
    const workspaceAfterRetry = (await store.listWorkspaces()).find((entry) => entry.id === workspace.id)!;

    expect(retried).toEqual(exited);
    expect(workspaceAfterRetry.revision).toBe(workspaceAfterExit.revision);
  });

  it("persists startup intent internally until activation without exposing it publicly", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-startup-intent-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, {
      name: "setup",
      cwd: "projects/matrix-os",
      command: ["sh", "-lc", "claude"],
    });

    expect(tab).not.toHaveProperty("startupCommand");
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.startupCommand)
      .toEqual(["sh", "-lc", "claude"]);

    await store.activateTab({ workspaceId: workspace.id, tabId: tab.id }, { tabId: 1, paneId: "terminal_1" });
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]).not.toHaveProperty("startupCommand");
  });

  // Fault detected (#3297 review): status reports can only be told apart from a reused
  // pane's old program if the store records when the tab got its pane.
  it("records when a tab gets its pane and forgets it when the pane goes", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-workspaces-"));
    homes.push(homePath);
    let now = new Date("2026-11-11T10:00:00.000Z");
    const store = new TerminalWorkspaceStore({ homePath, now: () => now });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "pane", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    now = new Date("2026-11-11T10:05:00.000Z");
    const activated = await store.activateTab(ref, { tabId: 1, paneId: "terminal_7" });
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.zellijPaneAssignedAt).toBe("2026-11-11T10:05:00.000Z");
    expect(activated).not.toHaveProperty("zellijPaneAssignedAt");
    // A refresh (startup reconcile, ensure) re-activates the same pane: its reports stay valid.
    now = new Date("2026-11-11T10:09:00.000Z");
    await store.activateTab(ref, { tabId: 1, paneId: "terminal_7" });
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.zellijPaneAssignedAt).toBe("2026-11-11T10:05:00.000Z");
    // A different pane is a new program.
    await store.activateTab(ref, { tabId: 1, paneId: "terminal_8" });
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.zellijPaneAssignedAt).toBe("2026-11-11T10:09:00.000Z");
    await store.restoreTabStartupIntent(ref, []);
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]).not.toHaveProperty("zellijPaneAssignedAt");
  });

  // Fault detected (#3297 review): the pane time was the activation time, after the
  // command had already started, so a hook's first report was dropped as stale.
  it("records the launch boundary passed for a new pane instead of the activation time", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-workspaces-"));
    homes.push(homePath);
    let now = new Date("2026-11-11T10:00:00.000Z");
    const store = new TerminalWorkspaceStore({ homePath, now: () => now });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "pane", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const launchedAt = store.currentTime();
    now = new Date("2026-11-11T10:00:03.000Z");
    await store.activateTab(ref, { tabId: 1, paneId: "terminal_7", launchedAt });
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.zellijPaneAssignedAt).toBe("2026-11-11T10:00:00.000Z");
    // Re-activating the same pane keeps the recorded boundary.
    await store.activateTab(ref, { tabId: 1, paneId: "terminal_7", launchedAt: new Date("2026-11-11T10:00:09.000Z") });
    expect((await store.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]?.zellijPaneAssignedAt).toBe("2026-11-11T10:00:00.000Z");
  });

  it("does not stamp a pane time on a tab from older state when its pane is refreshed", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-workspaces-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "legacy", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    await store.activateTab(ref, { tabId: 1, paneId: "terminal_7" });
    // Simulate state written before the pane time existed.
    const statePath = join(homePath, "system", "terminal-workspaces.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    delete state.workspaces[workspace.id].tabs[tab.id].zellijPaneAssignedAt;
    await writeFile(statePath, JSON.stringify(state));
    const restarted = new TerminalWorkspaceStore({ homePath });
    await restarted.activateTab(ref, { tabId: 1, paneId: "terminal_7" });
    expect((await restarted.getRuntimeWorkspace(workspace.id))?.tabs[tab.id]).not.toHaveProperty("zellijPaneAssignedAt");
  });

  it("advances presentation revision only for intentional snapshot replacement", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-presentation-revision-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "revision", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };

    await expect(store.checkpointTab(ref, { ansi: "one", viewport: [], scrollback: ["one"] }))
      .resolves.toMatchObject({ presentationRevision: 0 });
    await expect(store.checkpointTab(ref, { ansi: "two", viewport: [], scrollback: ["two"] }))
      .resolves.toMatchObject({ presentationRevision: 0 });
    await expect(store.importSnapshot(ref, { ansi: "replacement", viewport: [], scrollback: ["replacement"], seq: 1 }))
      .resolves.toMatchObject({ presentationRevision: 1 });
    await expect(store.checkpointTab(ref, { ansi: "three", viewport: [], scrollback: ["three"] }))
      .resolves.toMatchObject({ presentationRevision: 1 });
  });
});
