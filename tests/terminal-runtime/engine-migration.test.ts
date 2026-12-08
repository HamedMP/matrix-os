import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalWorkspaceStore as PreviousStore } from "./fixtures/pre-2706-workspace-store.js";
import { createEngineMigrationControl } from "../../packages/terminal-runtime/src/engine-migration-service.js";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";
import { TerminalEngineMigration } from "../../packages/terminal-runtime/src/engine-migration.js";
import { createEngineRoutingAdapter, engineSessionName } from "../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { TerminalRuntime, type ZellijRuntimeAdapter } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const day = 86_400_000;

async function setup({ timeoutMs, requestedEngine = "herdr", shell }: {
  shell?: string; timeoutMs?: number; requestedEngine?: "zellij" | "herdr";
} = {}) {
  const core = await createScratchCore(hc!);
  cleanups.push(() => core.dispose());
  const bin = join(core.root, "bin");
  await mkdir(bin);
  core.env.PATH = `${bin}:${core.env.PATH}`;
  if (shell) core.env.SHELL = shell;
  await core.start();
  const cwd = join(core.root, "project");
  await mkdir(cwd);
  const herdr = new HerdrCoreRuntimeAdapter({ socketPath: core.socketPath, homePath: core.root,
    mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined } });
  cleanups.push(async () => herdr.close());
  const source = { tabId: 7, paneId: "terminal_7" };
  let sourceOpen = true;
  const zellij = {
    ensureSession: vi.fn(async () => undefined),
    createTab: vi.fn(async (_session?: string, input?: { command?: string[] }) => {
      sourceOpen = true;
      if (input?.command?.[1]) await unlink(input.command[1]);
      return source;
    }),
    findTabByInternalName: vi.fn(async () => sourceOpen ? source : undefined),
    closeTab: vi.fn(async () => { sourceOpen = false; }),
    openAttachment: vi.fn(async () => ({ write: async (bytes: Uint8Array) => { oldInput.push(Buffer.from(bytes).toString()); },
      resize: async () => undefined, close: async () => undefined })),
    subscribeWorkspace: vi.fn(async () => ({ close: async () => undefined })),
    dumpPaneText: vi.fn(async () => "old shell output\n"),
    migrationPane: vi.fn(async (_session?: string, _tabId?: number) => ({ cwd, command: "/bin/bash" })),
  } satisfies ZellijRuntimeAdapter;
  const oldInput: string[] = [];
  let now = Date.now();
  const store = new TerminalWorkspaceStore({ homePath: core.root, now: () => new Date(now) });
  const workspace = await store.ensureWorkspace();
  const tab = await store.createTab(workspace.id, { name: "Original", cwd: "" });
  const ref = { workspaceId: workspace.id, tabId: tab.id };
  await store.activateTab(ref, source);
  const saved = (await store.getRuntimeWorkspace(workspace.id))!;
  const internalName = saved.tabs[tab.id]!.zellijTabName;
  const session = engineSessionName(saved.zellijSessionName, "herdr");
  const runtime = new TerminalRuntime({ store, zellij: createEngineRoutingAdapter({ zellij, herdr }) });
  cleanups.push(() => runtime.shutdown());
  const stop = vi.fn(async () => undefined);
  const readStatus = vi.fn(async (): Promise<{ status: string; reportedAt: string } | undefined> => undefined);
  const migration = new TerminalEngineMigration({ store, runtime, zellij, herdr, readStatus, stopZellijUnits: stop,
    homePath: core.root, directory: join(core.root, "snapshots"), seed: resolve("distro/customer-vps/host-bin/matrix-terminal-seed"),
    requestedEngine, ...(timeoutMs === undefined ? {} : { timeoutMs }), now: () => now,
  });
  const current = async () => (await store.getRuntimeWorkspace(workspace.id))!.tabs[tab.id]!;
  return { core, cwd, ref, zellij, herdr, session, store, runtime, migration, current, stop, readStatus, internalName,
    oldInput, bin, advance: (ms: number) => { now += ms; } };
}

describe.skipIf(skip)("terminal engine migration with real herdr-core", () => {
  it("migrates an idle shell with its scrollback and cwd", async () => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const tab = await h.current();
    expect(tab.engine).toBe("herdr");
    expect(tab.cwd).toBe("project");
    expect(await h.herdr.dumpPaneText(h.session, tab.zellijPaneId!, true, h.internalName)).toContain("old shell output");
    expect(await h.herdr.dumpPaneText(h.session, tab.zellijPaneId!, true, h.internalName)).toContain("Moved to the new terminal engine");
    expect(await h.store.getTab(h.ref)).toMatchObject({ id: h.ref.tabId });
    expect(h.zellij.closeTab).toHaveBeenCalledTimes(1);
    expect(h.stop).toHaveBeenCalledOnce();
  });

  it("relaunches an idle Claude pane in herdr using the session named by its source pane", async () => {
    const h = await setup();
    const sourceLive = join(h.cwd, "source-live");
    await writeFile(sourceLive, "");
    h.zellij.closeTab.mockImplementationOnce(async () => { await unlink(sourceLive); });
    await writeFile(join(h.bin, "claude"),
      '#!/bin/sh\n[ ! -e source-live ] || exit 11\nprintf "CLI arguments · %s %s\\n" "$1" "$2"\nexec /bin/sh -i\n', { mode: 0o700 });
    const project = join(h.core.env.HOME!, ".claude", "projects", "project");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "other-session.jsonl"), JSON.stringify({ cwd: h.cwd, sessionId: "other-session" }) + "\n");
    h.readStatus.mockResolvedValue({ status: "idle", reportedAt: new Date().toISOString() });
    h.zellij.migrationPane.mockResolvedValue({ cwd: h.cwd, command: "claude" });
    expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { agent_unknown: 1 } });
    expect(h.zellij.closeTab).not.toHaveBeenCalled();
    h.zellij.migrationPane.mockResolvedValue({ cwd: h.cwd, command: "claude --resume resume-id" });
    expect(await h.migration.run()).toMatchObject({ moved: 1, relaunched: 1 });
    const ids = await h.current();
    const screen = () => h.herdr.dumpPaneText(h.session, ids.zellijPaneId!, true, h.internalName);
    await expect.poll(screen).toContain("CLI arguments · --resume resume-id");
    expect(await screen()).toContain("Relaunched · claude --resume resume-id");
  });

  it.each(["staging", "recheck", "persistence"])("preserves both original holders and bindings on a late %s failure", async (failure) => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const first = await h.current();
    await h.store.setZellijTabDefaults();
    const second = await h.store.createTab(h.ref.workspaceId, { name: "second", cwd: "" });
    await h.store.activateTab({ workspaceId: h.ref.workspaceId, tabId: second.id }, await h.zellij.createTab());
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const before = (await h.store.getRuntimeWorkspace(h.ref.workspaceId))!.tabs[second.id]!;
    if (failure === "persistence") {
      const finalize = h.store.finalizeEngineRollback.bind(h.store);
      vi.spyOn(h.store, "finalizeEngineRollback").mockImplementationOnce((targets, guard) =>
        finalize(targets, () => { guard(); throw new Error("storage unavailable"); }));
    }
    let attempted = 0;
    const staged = new Map<string, { tabId: number; paneId: string }>();
    Object.assign(h.zellij, {
      findTabByInternalName: async (_session: string, name: string) => staged.get(name),
      closeTab: async (_session: string, _id: number, name: string) => { staged.delete(name); },
      createTab: async (_session: string, input: { internalName: string; command: string[] }) => {
        attempted++;
        if (attempted === 2) {
          if (failure === "staging") throw new Error("target unavailable");
          if (failure === "recheck") {
            const source = [first, before].find((tab) => tab.zellijTabName === input.internalName)!;
            await h.herdr.writeToPane(h.session, source.zellijPaneId!, Buffer.from("exec sleep 120\r"), source.zellijTabName);
          }
        }
        const id = 100 + staged.size;
        const ids = { tabId: id, paneId: `terminal_${id}` };
        staged.set(input.internalName, ids);
        await unlink(input.command[1]!);
        return ids;
      },
    });
    await expect(h.migration.rollback()).rejects.toThrow();
    for (const original of [first, before]) {
      const current = (await h.store.getRuntimeWorkspace(h.ref.workspaceId))!.tabs[original.id]!;
      expect(current).toMatchObject({ engine: "herdr", zellijTabId: original.zellijTabId, zellijPaneId: original.zellijPaneId });
      expect(await h.herdr.findTabByInternalName(h.session, original.zellijTabName)).toMatchObject({ paneId: original.zellijPaneId });
    }
    expect(attempted).toBe(2);
    expect(staged.size).toBe(0);
    expect(await h.migration.pinned()).toBe(false);
  });

  it("keeps a failed source retirement recoverable after a committed rollback", async () => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const source = await h.current();
    vi.spyOn(h.herdr, "closeTab").mockRejectedValueOnce(new Error("holder unavailable"));
    await h.migration.rollback();
    const older = new PreviousStore({ homePath: h.core.root });
    const [projected] = await older.listWorkspaces();
    const visible = projected?.tabs.find((tab) => tab.id === source.id);
    expect(visible).toBeDefined();
    await older.renameTab(h.ref, { name: "from older runtime", baseRevision: visible!.revision });
    expect(await h.current()).toMatchObject({
      name: "from older runtime", previousEngine: "herdr", previousBinding: { paneId: source.zellijPaneId }, zellijPaneId: "terminal_7",
    });
    await h.migration.rollback();
    expect((await h.current()).previousEngine).toBeUndefined();
    expect(await h.herdr.migrationTerminals()).toHaveLength(0);
  });

  it("cancels and drains a timed-out rollback before reporting refusal", async () => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const create = h.zellij.createTab.getMockImplementation()!;
    const staging = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    h.zellij.createTab.mockImplementationOnce(async (...args) => {
      staging.resolve();
      await release.promise;
      return create(...args);
    });
    const socketPath = join(h.core.root, "rollback.sock");
    const control = createEngineMigrationControl(h.migration);
    const server = new TerminalRuntimeSocketServer({ socketPath, runtime: h.runtime, engineMigration: control.dispatch });
    await server.start();
    try {
      const client = new TerminalRuntimeSocketClient({ socketPath, timeoutMs: 500 });
      let settled = false;
      const result = client.engineMigration("rollback").then((value) => value, () => false).finally(() => { settled = true; });
      await staging.promise;
      await new Promise((done) => setTimeout(done, 700));
      const refusedBeforeDrain = settled;
      release.resolve();
      expect(await result).toBe(false);
      expect(refusedBeforeDrain).toBe(false);
      expect((await h.current()).engine).toBe("herdr");
      expect(await h.herdr.findTabByInternalName(h.session, h.internalName)).toBeDefined();
      expect(await h.migration.pinned()).toBe(false);
    } finally { release.resolve(); await control.close(); await server.close(); }
  });

  it("refuses rollback before moving any shell if another Herdr tab runs a workload", async () => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const worker = await h.runtime.createTab(h.ref.workspaceId, { name: "worker", cwd: "", command: ["sleep", "120"] });
    const saved = (await h.store.getRuntimeWorkspace(h.ref.workspaceId))!.tabs[worker.id]!;
    await expect(h.migration.rollback()).rejects.toThrow();
    expect(h.zellij.createTab).not.toHaveBeenCalled();
    expect(await h.migration.pinned()).toBe(false);
    expect(await h.current()).toMatchObject({ engine: "herdr" });
    expect(await h.herdr.findTabByInternalName(h.session, saved.zellijTabName)).toMatchObject({ paneId: saved.zellijPaneId });
  });

  it("preserves an existing Herdr shell without primary prompt evidence", async () => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const native = await h.runtime.createTab(h.ref.workspaceId, { name: "existing", cwd: "" });
    const saved = (await h.store.getRuntimeWorkspace(h.ref.workspaceId))!.tabs[native.id]!;
    await expect(h.migration.rollback()).rejects.toThrow();
    expect(h.zellij.createTab).not.toHaveBeenCalled();
    expect(await h.herdr.findTabByInternalName(h.session, saved.zellijTabName)).toMatchObject({ paneId: saved.zellijPaneId });
  });

  it.each(["/bin/dash", "/bin/bash"])("keeps %s alive while its read builtin waits for input", async (shell) => {
    const h = await setup({ shell });
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const saved = await h.current();
    const send = (text: string) => h.herdr.writeToPane(h.session, saved.zellijPaneId!, Buffer.from(text + "\r"), h.internalName);
    const screen = () => h.herdr.dumpPaneText(h.session, saved.zellijPaneId!, true, h.internalName);
    await send('echo waiting-$$; read answer; echo "resumed-$answer"');
    await expect.poll(screen).toMatch(/waiting-[0-9]+/);
    await expect(h.migration.rollback()).rejects.toThrow();
    await send("confirmed");
    await expect.poll(screen).toContain("resumed-confirmed");
  });

  it.each(["/bin/dash", "/bin/bash"])("rolls an idle Herdr %s back in its verified live directory", async (shell) => {
    const h = await setup({ shell });
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const saved = await h.current();
    await h.herdr.writeToPane(h.session, saved.zellijPaneId!, Buffer.from("cd .. && echo ready-$$\r"), h.internalName);
    await expect.poll(() => h.herdr.dumpPaneText(h.session, saved.zellijPaneId!, true, h.internalName)).toMatch(/ready-[0-9]+/);
    await h.migration.rollback();
    expect((await h.current()).cwd).toBe("");
  });

  it("keeps a workload that starts during rollback capture", async () => {
    const h = await setup();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const saved = await h.current();
    const dump = h.herdr.dumpPaneText.bind(h.herdr);
    vi.spyOn(h.herdr, "dumpPaneText").mockImplementationOnce(async (...args) => {
      await h.herdr.writeToPane(h.session, saved.zellijPaneId!, Buffer.from("exec sleep 120\r"), h.internalName);
      await expect.poll(async () => (await dump(...args)).includes("exec sleep 120")).toBe(true);
      return dump(...args);
    });
    await expect(h.migration.rollback()).rejects.toThrow();
    expect(await h.herdr.findTabByInternalName(h.session, h.internalName)).toMatchObject({ paneId: saved.zellijPaneId });
    expect((await h.current()).engine).toBe("herdr");
    expect(await h.migration.pinned()).toBe(false);
  });

  it.each(["zellij", "herdr"] as const)("rollback pins Zellij through two scheduled passes (%s)", async (requestedEngine) => {
    const h = await setup({ requestedEngine });
    // Keep an unlaunched Zellij tab so a successful pass still has an armed timer.
    await h.store.createTab(h.ref.workspaceId, { name: "Pending", cwd: "" });
    const control = createEngineMigrationControl(h.migration);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      expect(await control.dispatch("migrate")).toBe(true);
      expect((await h.current()).engine).toBe("herdr");
      expect(vi.getTimerCount()).toBe(requestedEngine === "herdr" ? 1 : 0);
      expect(await control.dispatch("rollback")).toBe(true);
      expect(await h.migration.pinned()).toBe(true);
      expect(await control.dispatch("request")).toBe(false);
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(await h.herdr.migrationTerminals()).toHaveLength(0);
      expect((await h.current()).engine).toBeUndefined();
      expect(await control.dispatch("migrate")).toBe(true);
      expect(await h.migration.pinned()).toBe(false);
      expect((await h.current()).engine).toBe("herdr");
    } finally { await control.close(); vi.useRealTimers(); }
  });

  it("does not move a tab that received client input in the last 60s", async () => {
    const h = await setup();
    const viewer = await h.runtime.attach(h.ref, { viewerId: "viewer", send: () => undefined });
    await viewer.write("keep typing");
    expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { recent_input: 1 } });
    expect(h.zellij.closeTab).not.toHaveBeenCalled();
  });

  it("input during capture fails the re-check, leaves the ref on Zellij, and ends the seeded terminal", async () => {
    const h = await setup();
    const viewer = await h.runtime.attach(h.ref, { viewerId: "viewer", send: () => undefined });
    h.zellij.dumpPaneText.mockImplementationOnce(async () => {
      await viewer.write("during capture");
      return "before move";
    });
    expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { recent_input: 1 } });
    expect((await h.current()).engine).toBeUndefined();
    expect(h.oldInput).toEqual(["during capture"]);
    expect(await h.herdr.findTabByInternalName(h.session, h.internalName, { includeEnded: true })).toBeUndefined();
  });

  it("rechecks under the fence and releases held typing to Zellij on abort", async () => {
    const h = await setup();
    const viewer = await h.runtime.attach(h.ref, { viewerId: "viewer", send: () => undefined });
    let held: Promise<void> | undefined;
    h.readStatus.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      held = viewer.write("during recheck");
      expect(h.oldInput).toHaveLength(0);
      return undefined;
    });
    expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { recent_input: 1 } });
    await held;
    expect(h.oldInput).toEqual(["during recheck"]);
    expect(await h.herdr.migrationTerminals()).toHaveLength(0);
  });

  it("releases the fence to Zellij if held input exceeds 64 KiB before commit", async () => {
    const h = await setup();
    const viewer = await h.runtime.attach(h.ref, { viewerId: "viewer", send: () => undefined });
    const commit = h.store.commitEngineMove.bind(h.store);
    let writes: Promise<void>[] = [];
    vi.spyOn(h.store, "commitEngineMove").mockImplementationOnce(async (...args) => {
      writes = [viewer.write("x".repeat(64 * 1024)), viewer.write("end")];
      return commit(...args);
    });
    expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { input_fence: 1 } });
    await Promise.all(writes);
    expect(h.oldInput.map((value) => value.length)).toEqual([64 * 1024, 3]);
    expect((await h.current()).engine).toBeUndefined();
  });

  it("does not replay the old ANSI checkpoint on a new-engine attach", async () => {
    const h = await setup();
    await h.store.checkpointTab(h.ref, { ansi: "\x1b]52;c;secret\x07", viewport: ["old"], scrollback: [] });
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    expect(await h.runtime.getSnapshot(h.ref)).toBeUndefined();
  });

  it("routes mixed-workspace reads, writes and new tabs by engine", async () => {
    const h = await setup();
    const kept = await h.store.createTab(h.ref.workspaceId, { name: "Keep", cwd: "" });
    const keptRef = { workspaceId: h.ref.workspaceId, tabId: kept.id };
    await h.store.activateTab(keptRef, { tabId: 8, paneId: "terminal_1" });
    h.zellij.migrationPane.mockImplementation(async (_session?: string, tabId?: number) =>
      ({ cwd: h.cwd, command: tabId === 8 ? "sleep 999" : "bash" }));
    expect(await h.migration.run()).toMatchObject({ moved: 1, waiting: 1 });
    expect(h.stop).not.toHaveBeenCalled();
    await expect(h.runtime.captureScreen({ ...keptRef, lines: 2 })).resolves.toMatchObject({ viewport: ["old shell output"] });
    const fresh = await h.runtime.createTab(h.ref.workspaceId, { name: "New", cwd: "" });
    const saved = await h.store.getRuntimeWorkspace(h.ref.workspaceId);
    expect(saved?.tabs[fresh.id]?.engine).toBe("herdr");
    expect(saved?.tabs[kept.id]?.engine).toBeUndefined();
    expect((await h.runtime.captureScreen({ ...h.ref, lines: 100 }))?.viewport.join("\n")).toContain("Moved to the new terminal engine");
  });

  it("creates and observes a Herdr tab while the mixed workspace's Zellij subscription fails", async () => {
    const h = await setup();
    const kept = await h.store.createTab(h.ref.workspaceId, { name: "Keep", cwd: "" });
    await h.store.activateTab({ workspaceId: h.ref.workspaceId, tabId: kept.id }, { tabId: 8, paneId: "terminal_8" });
    h.zellij.migrationPane.mockImplementation(async (_session, id) => ({ cwd: h.cwd, command: id === 8 ? "sleep 999" : "bash" }));
    expect(await h.migration.run()).toMatchObject({ moved: 1, waiting: 1 });
    h.zellij.subscribeWorkspace.mockRejectedValue(new Error("offline"));
    const fresh = await h.runtime.createTab(h.ref.workspaceId, { name: "healthy", cwd: "" });
    const saved = (await h.store.getRuntimeWorkspace(h.ref.workspaceId))!.tabs[fresh.id]!;
    expect(await h.herdr.findTabByInternalName(h.session, saved.zellijTabName)).toMatchObject({ paneId: saved.zellijPaneId });
    await h.herdr.writeToPane(h.session, saved.zellijPaneId!, Buffer.from("exit 37\r"), saved.zellijTabName);
    await expect.poll(() => h.store.getTab({ workspaceId: h.ref.workspaceId, tabId: fresh.id })).toMatchObject({
      status: "exited", exitCode: 37,
    });
  });

  it("restores Zellij bindings even when the workspace default Herdr engine is offline", async () => {
    const h = await setup();
    const kept = await h.store.createTab(h.ref.workspaceId, { name: "Keep", cwd: "" });
    const ref = { workspaceId: h.ref.workspaceId, tabId: kept.id };
    await h.store.activateTab(ref, { tabId: 8, paneId: "terminal_8" });
    h.zellij.migrationPane.mockImplementation(async (_session, id) => ({ cwd: h.cwd, command: id === 8 ? "sleep 999" : "bash" }));
    expect(await h.migration.run()).toMatchObject({ moved: 1, waiting: 1 });
    vi.spyOn(h.herdr, "ensureSession").mockRejectedValue(new Error("offline"));
    const name = (await h.store.getRuntimeWorkspace(ref.workspaceId))!.tabs[kept.id]!.zellijTabName;
    Object.assign(h.zellij, { findTabsByInternalName: async () => ({ [name]: { tabId: 9, paneId: "terminal_9" } }) });
    await h.runtime.restoreAll();
    expect((await h.store.getRuntimeWorkspace(ref.workspaceId))!.tabs[kept.id]?.zellijPaneId).toBe("terminal_9");
    expect((await h.current()).status).toBe("running");
  });

  it("holds input after the passing re-check and reattaches clients to the same ref", async () => {
    const h = await setup();
    const disconnected = vi.fn();
    const old = await h.runtime.attach(h.ref, { viewerId: "old", send: () => undefined, onDisconnect: disconnected });
    const commit = h.store.commitEngineMove.bind(h.store);
    let held: Promise<void> | undefined;
    vi.spyOn(h.store, "commitEngineMove").mockImplementationOnce(async (...args) => {
      held = old.write("echo typed-after-recheck\r");
      expect(h.oldInput).toHaveLength(0);
      return commit(...args);
    });
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    await held;
    expect(h.oldInput).toHaveLength(0);
    expect(disconnected).toHaveBeenCalledOnce();
    let received = "";
    await h.runtime.attach(h.ref, { viewerId: "new", send: (bytes) => { received += Buffer.from(bytes).toString(); } });
    await expect.poll(() => received).toContain("typed-after-recheck");
  });

  it.each(["working", "blocked"])("never migrates a %s agent and reports needs-you after seven days waiting", async (status) => {
    const h = await setup();
    h.zellij.migrationPane.mockResolvedValue({ cwd: h.cwd, command: "claude" });
    h.readStatus.mockResolvedValue({ status, reportedAt: new Date(Date.now() - 8 * day).toISOString() });
    expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { [status === "blocked" ? "needs_you" : "working"]: 1 } });
    expect(h.zellij.closeTab).not.toHaveBeenCalled();
  });

  it("leaves a busy command running after 24 hours without a delivered warning", async () => {
    const h = await setup();
    h.zellij.migrationPane.mockResolvedValue({ cwd: h.cwd, command: "bun run watch" });
    for (const elapsed of [0, 23 * day / 24, day / 24, 7 * day]) {
      h.advance(elapsed);
      expect(await h.migration.run()).toMatchObject({ moved: 0, reasons: { busy: 1 } });
    }
    expect(h.zellij.closeTab).not.toHaveBeenCalled();
    expect((await h.current()).engine).toBeUndefined();
  });

  it("marks a timed-out step failed, stays on Zellij and retries next pass", async () => {
    const h = await setup({ timeoutMs: 1_000 });
    h.zellij.dumpPaneText.mockImplementationOnce(() => new Promise(() => undefined));
    expect(await h.migration.run()).toMatchObject({ failed: 1, reasons: { step_timeout: 1 } });
    expect((await h.current()).engine).toBeUndefined();
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
  });

  it("ends an orphan labelled herdr terminal and coalesces overlapping passes", async () => {
    const h = await setup();
    const orphan = await h.herdr.createMigrationTab(h.session, { internalName: h.internalName, cwd: "project" });
    const first = h.migration.run();
    expect(h.migration.run()).toBe(first);
    expect(await first).toMatchObject({ moved: 1 });
    expect((await h.current()).zellijPaneId).not.toBe(orphan.paneId);
    expect(await h.herdr.migrationTerminals()).toHaveLength(1);
    expect(h.zellij.closeTab).toHaveBeenCalledOnce();
  });

  it("recovers the surviving source when a committed destination disappears on restart", async () => {
    const h = await setup();
    h.zellij.closeTab.mockRejectedValueOnce(new Error("source still open"));
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    const moved = await h.current();
    await h.herdr.closeTab(h.session, moved.zellijTabId!, h.internalName);
    await h.runtime.restoreAll();
    await h.migration.run();
    expect(h.zellij.closeTab).toHaveBeenCalledTimes(1);
    expect(await h.current()).toMatchObject({ status: "running", zellijTabId: 7, zellijPaneId: "terminal_7", cwd: "" });
    expect((await h.current()).previousEngine).toBeUndefined();
    expect(h.stop).not.toHaveBeenCalled();
  });

  it("preserves a migration holder owned by a hidden workspace", async () => {
    const h = await setup();
    h.store.setNewWorkspaceEngine("herdr");
    const workspace = await h.store.ensureWorkspace({ projectId: "hidden" });
    const tab = await h.store.createTab(workspace.id, { cwd: "", name: "hidden shell" });
    const saved = (await h.store.getRuntimeWorkspace(workspace.id))!;
    const name = saved.tabs[tab.id]!.zellijTabName;
    const ids = await h.herdr.createMigrationTab(saved.zellijSessionName, { internalName: name, cwd: "" });
    await h.store.activateTab({ workspaceId: workspace.id, tabId: tab.id }, ids);
    await new PreviousStore({ homePath: h.core.root }).ensureWorkspace({ projectId: "hidden" });
    expect(await h.store.getRuntimeWorkspace(workspace.id)).toBeUndefined();
    await h.migration.run();
    expect(await h.herdr.findTabByInternalName(saved.zellijSessionName, name)).toEqual(ids);
  });

  it("closes a leftover Zellij tab after a crash mid-migration and rolls back", async () => {
    const h = await setup();
    h.zellij.closeTab.mockRejectedValueOnce(new Error("lost connection"));
    expect(await h.migration.run()).toMatchObject({ moved: 1 });
    expect(await h.migration.run()).toMatchObject({ moved: 0 });
    expect(h.zellij.closeTab).toHaveBeenCalledTimes(2);
    // The source is re-created as a Zellij tab and the original ref survives.
    await h.migration.rollback();
    expect((await h.current()).engine).toBeUndefined();
    expect(h.zellij.createTab).toHaveBeenCalledOnce();
    expect(await h.herdr.migrationTerminals()).toHaveLength(0);
  });
});
