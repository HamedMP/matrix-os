import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

describe("terminal workspace store", () => {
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

  it("renames and pins a tab whose output moved its revision since the client read it", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-rename-output-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "Terminal", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const listed = (await store.listWorkspaces())[0]!.tabs[0]!;

    await store.checkpointTab(ref, { ansi: "one", viewport: [], scrollback: ["one"] });
    await store.checkpointTab(ref, { ansi: "two", viewport: [], scrollback: ["two"] });

    const renamed = await store.renameTab(ref, { name: "build", baseRevision: listed.revision });
    expect(renamed.name).toBe("build");
    await store.checkpointTab(ref, { ansi: "three", viewport: [], scrollback: ["three"] });
    await expect(store.updateTabUiState(ref, { pinned: true, baseRevision: renamed.revision }))
      .resolves.toMatchObject({ name: "build", uiState: { pinned: true } });
  });

  it("still rejects a rename or ui-state change read before the tab's last metadata change", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-rename-stale-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "Terminal", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const stale = (await store.listWorkspaces())[0]!.tabs[0]!.revision;

    const first = await store.renameTab(ref, { name: "first", baseRevision: stale });
    await expect(store.renameTab(ref, { name: "second", baseRevision: stale })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.updateTabUiState(ref, { pinned: true, baseRevision: stale })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.renameTab(ref, { name: "future", baseRevision: first.revision + 1 })).rejects.toMatchObject({ code: "conflict" });
    const pinned = await store.updateTabUiState(ref, { pinned: true, baseRevision: first.revision });
    await expect(store.renameTab(ref, { name: "third", baseRevision: first.revision })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.renameTab(ref, { name: "third", baseRevision: pinned.revision })).resolves.toMatchObject({ name: "third" });
  });

  it("after a restart rejects revisions read before it but accepts a fresh read during output", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-rename-restart-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "Terminal", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const beforeRestart = (await store.listWorkspaces())[0]!.tabs[0]!.revision;
    await store.renameTab(ref, { name: "first", baseRevision: beforeRestart });

    const restarted = new TerminalWorkspaceStore({ homePath });
    await expect(restarted.renameTab(ref, { name: "stale", baseRevision: beforeRestart })).rejects.toMatchObject({ code: "conflict" });
    const listed = (await restarted.listWorkspaces())[0]!.tabs[0]!.revision;
    await restarted.checkpointTab(ref, { ansi: "one", viewport: [], scrollback: ["one"] });
    await expect(restarted.renameTab(ref, { name: "fresh", baseRevision: listed })).resolves.toMatchObject({ name: "fresh" });
  });

  it("rejects a rename read before an ended tab was archived", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-rename-archive-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const created = await store.createTab(workspace.id, { name: "provider-auth", cwd: "", agent: { providerId: "codex" } });
    const ref = { workspaceId: workspace.id, tabId: created.id };
    const tab = await store.activateTab(ref, { tabId: 3, paneId: "terminal_2" });

    await store.archiveEndedTab(ref, { name: "provider-auth-ended", expectedName: tab.name, providerId: "codex",
      expectedIncarnation: tab.incarnation!, baseRevision: tab.revision });
    await expect(store.renameTab(ref, { name: "stale", baseRevision: tab.revision })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.getTab(ref)).resolves.toMatchObject({ name: "provider-auth-ended" });
  });

  it("lets a fresh read rename or pin again after a rename failed to save", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-rename-save-failure-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "Terminal", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };

    await chmod(join(homePath, "system"), 0o500);
    try {
      await expect(store.renameTab(ref, { name: "lost", baseRevision: tab.revision })).rejects.toBeDefined();
      await expect(store.updateTabUiState(ref, { pinned: true, baseRevision: tab.revision })).rejects.toBeDefined();
    } finally {
      await chmod(join(homePath, "system"), 0o700);
    }
    const fresh = (await store.getTab(ref))!;
    expect(fresh).toMatchObject({ name: "Terminal", revision: tab.revision });
    const renamed = await store.renameTab(ref, { name: "saved", baseRevision: fresh.revision });
    await expect(store.updateTabUiState(ref, { pinned: true, baseRevision: renamed.revision }))
      .resolves.toMatchObject({ name: "saved", uiState: { pinned: true } });
  });

  it("rejects a stale rename after a save that landed on disk but then reported an error", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-terminal-rename-late-save-error-"));
    homes.push(homePath);
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace();
    const tab = await store.createTab(workspace.id, { name: "Terminal", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const internals = store as unknown as { persist: (state: unknown) => Promise<void> };
    const persist = internals.persist.bind(store);
    internals.persist = async (state) => {
      await persist(state);
      throw new Error("directory sync failed");
    };

    await expect(store.renameTab(ref, { name: "saved", baseRevision: tab.revision })).rejects.toThrow("directory sync failed");
    internals.persist = persist;
    await expect(store.getTab(ref)).resolves.toMatchObject({ name: "saved" });
    await expect(store.renameTab(ref, { name: "stale", baseRevision: tab.revision })).rejects.toMatchObject({ code: "conflict" });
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
