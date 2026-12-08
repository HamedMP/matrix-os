import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { TerminalEngineMigration } from "../../packages/terminal-runtime/src/engine-migration.js";
import { createEngineRoutingAdapter, engineSessionName } from "../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { TerminalRuntime } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import { ZellijCliRuntimeAdapter } from "../../packages/terminal-runtime/src/zellij-adapter.js";
import { initializeMatrixZellijConfig } from "../../packages/terminal-runtime/src/zellij-bootstrap.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip } from "./helpers/real-hc.js";
import { connectCutoverRenderer } from "./helpers/cutover-renderer.js";

const { hc, skip } = realHcOrSkip();
const binary = process.env.MATRIX_TEST_ZELLIJ_BIN;
const exec = promisify(execFile);

test.skipIf(skip || !binary)("keeps a real Zellij foreground command, then moves its idle shell and cwd into real herdr", async () => {
  const core = await createScratchCore(hc!);
  const home = core.env.HOME!;
  const env = { ...core.env, ZELLIJ_SOCKET_DIR: join(core.root, "z"), ZELLIJ_CONFIG_DIR: join(home, "system", "zellij") };
  const zellij = new ZellijCliRuntimeAdapter({ binaryPath: binary!, homePath: home, env });
  const herdr = new HerdrCoreRuntimeAdapter({ socketPath: core.socketPath, homePath: home,
    mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined } });
  const store = new TerminalWorkspaceStore({ homePath: home });
  const runtime = new TerminalRuntime({ store, zellij: createEngineRoutingAdapter({ zellij, herdr }) });
  let renderer: Awaited<ReturnType<typeof connectCutoverRenderer>> | undefined;
  let session: string | undefined;
  let phase = "startup";
  try {
    await core.start();
    await initializeMatrixZellijConfig(home);
    await mkdir(join(home, "changed"));
    const workspace = await store.ensureWorkspace();
    session = (await store.getRuntimeWorkspace(workspace.id))!.zellijSessionName;
    const created = await runtime.createTab(workspace.id, { name: "Real", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: created.id };
    renderer = await connectCutoverRenderer(home, runtime, ref);
    await expect.poll(() => renderer!.attachments, { timeout: 10_000 }).toBe(1);
    const source = (await store.getRuntimeWorkspace(workspace.id))!.tabs[created.id]!;
    const write = async (data: string) => {
      await zellij.writeToPane(session!, source.zellijPaneId!, Buffer.from(data));
      await exec(binary!, ["--session", session!, "action", "write", "--pane-id", source.zellijPaneId!, "13"], { env, timeout: 5_000 });
    };
    await write("cd changed; printf 'known-scrollback-line\\n'; sleep 60");
    const pane = () => zellij.migrationPane(session!, source.zellijTabId!, source.zellijPaneId!, source.zellijTabName);
    await expect.poll(pane).toMatchObject({ command: "sleep 60", cwd: join(home, "changed") });
    await expect.poll(() => renderer!.screen()).toContain("known-scrollback-line");
    let elapsedIdleMs = 0;
    const migration = new TerminalEngineMigration({
      homePath: home, directory: join(home, "migration"), seed: resolve("distro/customer-vps/host-bin/matrix-terminal-seed"),
      store, runtime, herdr, zellij, requestedEngine: "herdr", now: () => Date.now() + elapsedIdleMs,
      readStatus: async () => undefined, stopZellijUnits: async () => undefined,
    });
    expect(await migration.run()).toMatchObject({ moved: 0, reasons: { busy: 1 } });
    await exec(binary!, ["--session", session, "action", "write", "--pane-id", source.zellijPaneId!, "3"], { env, timeout: 5_000 });
    await expect.poll(async () => (await pane())?.command).toMatch(/sh/);
    phase = "forward";
    expect(await migration.run()).toMatchObject({ moved: 1, reasons: {} });
    const internal = (await store.getRuntimeWorkspace(workspace.id))!.tabs[created.id]!;
    expect(internal.cwd).toBe("changed");
    const target = engineSessionName(session, "herdr");
    const text = await herdr.dumpPaneText(target, internal.zellijPaneId!, true, source.zellijTabName);
    expect(text).toContain("known-scrollback-line");
    expect(text).toContain("Moved to the new terminal engine");
    await expect.poll(() => renderer!.attachments, { timeout: 10_000 }).toBe(2);
    await expect.poll(() => renderer!.screen()).toContain("Moved to the new terminal engine");
    renderer.sendInput("printf 'after-%s\\n' forward\r");
    await expect.poll(() => renderer!.screen()).toContain("after-forward");
    phase = "rollback";
    // The production runtime records the forwarded keystroke. Advance the migration
    // clock past its idle window only after the open renderer drew the evaluated output.
    elapsedIdleMs = 61_000;
    await migration.rollback();
    const restored = (await store.getRuntimeWorkspace(workspace.id))!.tabs[created.id]!;
    expect(restored.engine).toBeUndefined();
    // The seed process has written its marker. Give the Zellij renderer time to publish that frame.
    await expect.poll(() => zellij.dumpPaneText(session!, restored.zellijPaneId!, true), { timeout: 5_000 })
      .toContain("Moved back to Zellij");
    await expect.poll(() => renderer!.attachments, { timeout: 10_000 }).toBe(3);
    await expect.poll(() => renderer!.screen()).toContain("Moved back to Zellij");
    renderer.sendInput("printf 'after-%s\\n' reverse\r");
    await expect.poll(() => renderer!.screen()).toContain("after-reverse");
  } catch (error) {
    throw new Error(`Scratch cutover failed during ${phase}: ${(error as { stderr?: string }).stderr ?? ""}`, { cause: error });
  } finally {
    await renderer?.close();
    try { await runtime.shutdown(); }
    finally {
      herdr.close();
      try {
        if (session) await zellij.deleteSession(session).catch((error: unknown) => {
          const stderr = (error as { stderr?: string }).stderr ?? "";
          if (!/session.*(?:not found|does not exist)|no .*sessions/i.test(stderr)) console.warn("Scratch Zellij cleanup:", stderr);
        });
      } finally { await core.dispose(); }
    }
  }
}, 60_000);
