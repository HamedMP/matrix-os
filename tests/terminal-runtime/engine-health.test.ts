import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createEngineStatusReporter } from "../../packages/terminal-runtime/src/engine-status.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { HerdrCoreUnavailableError } from "../../packages/terminal-runtime/src/herdr-core-service.js";
import { TerminalRuntime } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import { TerminalWorkspaceStore as PreviousStore } from "./fixtures/pre-2706-workspace-store.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const close: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of close.splice(0).reverse()) await stop(); });

async function setup({ ready = true, zellij = false } = {}) {
  const core = await createScratchCore(hc!);
  close.push(() => core.dispose());
  await core.start();
  const herdr = new HerdrCoreRuntimeAdapter({ socketPath: core.socketPath, homePath: core.root,
    mode: { managed: false } });
  close.push(async () => herdr.close());
  const store = new TerminalWorkspaceStore({ homePath: core.root, newWorkspaceEngine: zellij ? "zellij" : "herdr" });
  const workspace = await store.ensureWorkspace();
  const tab = await store.createTab(workspace.id, { name: "saved", cwd: "" });
  const saved = (await store.getRuntimeWorkspace(workspace.id))!;
  const name = saved.tabs[tab.id]!.zellijTabName;
  const session = saved.zellijSessionName;
  const ids = zellij ? { tabId: 7, paneId: "terminal_7" } : await herdr.createTab(session, { internalName: name, cwd: "" });
  await store.activateTab({ workspaceId: workspace.id, tabId: tab.id }, ids);
  const runtime = new TerminalRuntime({ store, zellij: herdr });
  close.push(() => runtime.shutdown());
  const socketPath = join(core.root, "runtime.sock");
  const server = new TerminalRuntimeSocketServer({ runtime, socketPath, engineStatus: createEngineStatusReporter({
    engine: "zellij", bindings: { store, herdr },
    probe: async () => {
      if (!ready) throw new HerdrCoreUnavailableError("not_running");
      return { managed: false, version: PINNED_HC_VERSION, socketPath: core.socketPath };
    },
  }) });
  await server.start();
  close.push(() => server.close());
  const health = () => promisify(execFile)(process.execPath, ["--conditions=development", "--import", "tsx",
    "packages/terminal-runtime/src/service.ts", "--herdr-health-check"], {
    env: { ...core.env, MATRIX_HOME: core.root, MATRIX_TERMINAL_RUNTIME_SOCKET: socketPath }, timeout: 15_000,
  });
  return { core, herdr, store, runtime, workspace, name, session, ids, health };
}

describe.skipIf(skip)("running bundle --herdr-health-check", () => {
  it("fails when a live binding depends on an unavailable core", async () => {
    const h = await setup({ ready: false });
    await expect(h.health()).rejects.toMatchObject({ code: 1 });
  }, 30_000);

  it("accepts a Zellij-only installation with no available core", async () => {
    const h = await setup({ ready: false, zellij: true });
    await expect(h.health()).resolves.toBeDefined();
  }, 30_000);

  it("cannot pass restore and health using a different holder with the original label", async () => {
    const h = await setup();
    await h.herdr.closeTab(h.session, h.ids.tabId, h.name);
    await h.herdr.createTab(h.session, { internalName: h.name, cwd: "" });
    await h.runtime.restoreAll();
    await expect(h.health()).rejects.toMatchObject({ code: 1 });
  }, 30_000);

  it("requires the exact live holder for a hidden workspace", async () => {
    const h = await setup();
    await new PreviousStore({ homePath: h.core.root }).ensureWorkspace();
    expect(await h.store.getRuntimeWorkspace(h.workspace.id)).toBeUndefined();
    await expect(h.health()).resolves.toBeDefined();
    await h.herdr.closeTab(h.session, h.ids.tabId, h.name);
    await expect(h.health()).rejects.toMatchObject({ code: 1 });
    const replacement = await h.herdr.createTab(h.session, { internalName: h.name, cwd: "" });
    expect(replacement.tabId).not.toBe(h.ids.tabId);
    await expect(h.health()).rejects.toMatchObject({ code: 1 });
  }, 45_000);
});
