import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { TerminalEngineMigration } from "../../../../packages/terminal-runtime/src/engine-migration.js";
import { TerminalRuntime } from "../../../../packages/terminal-runtime/src/runtime.js";
import { createEngineRoutingAdapter, engineSessionName } from "../../../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { HerdrCoreRuntimeAdapter } from "../../../../packages/terminal-runtime/src/herdr-core-adapter.js";
import type { TerminalWorkspaceStore } from "../../../../packages/terminal-runtime/src/workspace-store.js";
import { ZellijCliRuntimeAdapter } from "../../../../packages/terminal-runtime/src/zellij-adapter.js";
import { initializeMatrixZellijConfig } from "../../../../packages/terminal-runtime/src/zellij-bootstrap.js";
import { createScratchCore, resolveRealHc } from "../../../terminal-runtime/helpers/real-hc.js";

/** When the lane stages Zellij, keep real shell processes on both engines throughout admission. */
export async function prepareMixedWorkspace(home: string, store: TerminalWorkspaceStore, twoHerdrTabs = false) {
  const workspace = await store.ensureWorkspace();
  const session = (await store.getRuntimeWorkspace(workspace.id))!.zellijSessionName;
  const targetSession = engineSessionName(session, "herdr");
  const zellijBinary = process.env.MATRIX_TEST_ZELLIJ_BIN;
  const hc = resolveRealHc();
  if (zellijBinary && !hc) throw new Error("Mixed workspace qualification needs both engine binaries");
  const core = zellijBinary && hc ? await createScratchCore(hc) : undefined;
  const env = core && { ...core.env, ZELLIJ_SOCKET_DIR: join(core.root, "z"), ZELLIJ_CONFIG_DIR: join(home, "system/zellij") };
  const zellij = core && new ZellijCliRuntimeAdapter({ binaryPath: zellijBinary!, homePath: home, env: env! });
  const herdr = core && new HerdrCoreRuntimeAdapter({ homePath: home, socketPath: core.socketPath, mode: { managed: false } });
  let startedZellij = false;
  const close = async () => {
    try { if (startedZellij) await zellij!.deleteSession(session); }
    catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      if (stderr !== `Session: "${session}" not found.`) throw error;
    }
    finally { herdr?.close(); await core?.dispose(); }
  };
  const readers: Array<() => Promise<string>> = [];
  try {
    if (core && zellij) {
      await core.start();
      await initializeMatrixZellijConfig(home);
      await zellij.ensureSession(session);
      startedZellij = true;
    }
    const names = twoHerdrTabs ? ["Zellij", "Herdr", "Herdr 2"] : ["Zellij", "Herdr"];
    for (const [index, name] of names.entries()) {
      const tab = await store.createTab(workspace.id, { name, cwd: "" });
      const ref = { workspaceId: workspace.id, tabId: tab.id };
      const internalName = (await store.getRuntimeWorkspace(workspace.id))!.tabs[tab.id]!.zellijTabName;
      const ids = zellij ? await zellij.createTab(session, { internalName, cwd: "" }) : { tabId: index, paneId: "terminal_" + index };
      await store.activateTab(ref, ids);
      if (!core && index === 1) {
        const saved = (await store.getRuntimeWorkspace(workspace.id))!.tabs[tab.id]!;
        await store.commitEngineMove(ref, saved, { engine: "herdr", ...ids, cwd: "" }, () => undefined);
        await store.clearPreviousEngine(ref, internalName, "zellij");
      }
    }
    if (core && herdr && zellij) {
      const runtime = new TerminalRuntime({ store, zellij: createEngineRoutingAdapter({ herdr, zellij }) });
      try {
        const forward = new TerminalEngineMigration({
          homePath: home, store, runtime, herdr, zellij, requestedEngine: "herdr",
          directory: join(home, "migration"), seed: resolve("distro/customer-vps/host-bin/matrix-terminal-seed"),
          readStatus: async (_session, tab) => tab.name === "Zellij" ? { status: "working", reportedAt: new Date().toISOString() } : undefined,
          stopZellijUnits: async () => undefined,
        });
        expect(await forward.run()).toMatchObject({ moved: names.length - 1, reasons: { working: 1 } });
      } finally { await runtime.shutdown(); }
    }
    const saved = (await store.getRuntimeWorkspace(workspace.id))!;
    for (const name of names) {
      const tab = Object.values(saved.tabs).find(candidate => candidate.name === name)!;
      const internalName = tab.zellijTabName;
      const adapter = name === "Zellij" ? zellij : herdr;
      const sessionName = name === "Zellij" ? session : targetSession;
      const paneId = tab.zellijPaneId!;
      if (adapter) {
        // The shell reports its own PID on both sides of the updater operation.
        // Split the literal so echoed input cannot match the output expression.
        let sequence = 0;
        const readPid = async () => {
          sequence++;
          const command = "printf 'matrix-%s-pid=%s\\n' " + sequence + " $$";
          await adapter.writeToPane(sessionName, paneId, Buffer.from(command + (adapter === herdr ? "\r" : "")), internalName);
          if (adapter === zellij) {
            await promisify(execFile)(zellijBinary!, ["--session", sessionName, "action", "write", "--pane-id", paneId, "13"], { env, timeout: 5_000 });
          }
          const line = new RegExp("matrix-" + sequence + "-pid=(\\d+)");
          let pid = "";
          await expect.poll(async () => {
            const screen = await adapter.dumpPaneText(sessionName, paneId, true, internalName);
            pid = line.exec(screen)?.[1] ?? "";
            return pid;
          }).toMatch(/^\d+$/);
          return pid;
        };
        readers.push(readPid);
      }
    }
    if (core) expect(readers).toHaveLength(names.length);
    const pids = await Promise.all(readers.map((read) => read()));
    return { workspaceId: workspace.id, close, herdr, zellij, coreSocket: core?.socketPath, async waitForShellRead() {
      if (!herdr) throw new Error("Missing real Herdr shell");
      const state = await store.getRuntimeWorkspace(workspace.id);
      const tab = Object.values(state!.tabs).find((candidate) => candidate.name === "Herdr")!;
      const write = (value: string) => herdr.writeToPane(targetSession, tab.zellijPaneId!, Buffer.from(value + "\r"), tab.zellijTabName);
      const screen = () => herdr.dumpPaneText(targetSession, tab.zellijPaneId!, true, tab.zellijTabName);
      await write("printf 'waiting-%s\\n' here; IFS= read -r answer; printf 'received-%s\\n' \"$answer\"");
      await expect.poll(screen).toContain("waiting-here");
      return async () => {
        await write("original-input");
        await expect.poll(screen).toContain("received-original-input");
      };
    }, async verifyProjected() {
      if (!core || !zellij) throw new Error("Missing real engines for rollback qualification");
      const state = await store.getRuntimeWorkspace(workspace.id);
      const tab = Object.values(state!.tabs).find((candidate) => candidate.name === "Herdr")!;
      expect(tab.engine).toBeUndefined();
      expect(await readers[0]!()).toBe(pids[0]);
      await expect.poll(() => zellij.dumpPaneText(session, tab.zellijPaneId!, true, tab.zellijTabName), { timeout: 5_000 })
        .toContain("Moved back to Zellij");
    }, async verify() {
      if (!core) return;
      const current = await Promise.all(readers.map(async (read, index) => {
        try { return await read(); }
        catch (error) { throw new Error(`Could not read PID from fixture shell ${index}: ${(error as { stderr?: string }).stderr ?? ""}`, { cause: error }); }
      }));
      expect(current).toEqual(pids);
    } };
  } catch (error) {
    await close();
    throw new Error(`Could not prepare mixed engine fixture: ${(error as { stderr?: string }).stderr ?? ""}`, { cause: error });
  }
}
