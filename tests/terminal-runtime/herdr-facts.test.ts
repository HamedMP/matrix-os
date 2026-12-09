// A3 (spec 2772 E3): agent status on herdr workspaces comes from herdr facts,
// with no status files and no sweep. Real pinned core.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalAgentStatusIndex } from "../../packages/terminal-runtime/src/agent-status.js";
import { TerminalRuntimeError } from "../../packages/terminal-runtime/src/errors.js";
import { createEngineRoutingAdapter } from "../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { TerminalRuntime } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers(); });

async function until<T>(check: () => Promise<T | undefined | false>, label: string, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function setup() {
  const core: ScratchCore = await createScratchCore(hc!);
  cleanups.push(() => core.dispose());
  await core.start();
  const homePath = join(core.root, "home-matrix");
  await mkdir(join(homePath, "system"), { recursive: true });
  const herdr = new HerdrCoreRuntimeAdapter({
    socketPath: core.socketPath, homePath,
    mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
  });
  cleanups.push(async () => herdr.close());
  const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
  const runtime = new TerminalRuntime({ store, zellij: createEngineRoutingAdapter({ herdr }) });
  cleanups.push(() => runtime.shutdown());
  await runtime.restoreAll();
  return { core, homePath, herdr, store, runtime };
}

const REPORT = (state: string, message: string) =>
  `printf '\\033]7501;state=${state}:msg=%s\\033\\\\' "$(printf '%s' '${message}' | base64)"; exec sh`;

describe.skipIf(skip)("herdr facts", () => {
  it("herdr status fact drives agent status without status files", async () => {
    const { homePath, herdr, store, runtime } = await setup();
    const workspace = await runtime.ensureWorkspace({});
    const tab = await runtime.createTab(workspace.id, { name: "agent", cwd: "", command: ["sh", "-c", REPORT("blocked", "Allow edit?")] });
    const index = createTerminalAgentStatusIndex({ homePath, store, herdr });
    const [entry] = await until(async () => {
      const entries = await index.list();
      return entries.length > 0 && entries;
    }, "status from herdr");
    expect(entry).toMatchObject({ ref: { workspaceId: workspace.id, tabId: tab.id }, status: "blocked", message: "Allow edit?", source: "osc" });
    expect(existsSync(join(homePath, "system", "terminal-status"))).toBe(false);
  }, 30_000);

  it("a failed herdr read keeps the last reported statuses instead of clearing them", async () => {
    const { homePath, herdr, store, runtime } = await setup();
    const workspace = await runtime.ensureWorkspace({});
    await runtime.createTab(workspace.id, { name: "agent", cwd: "", command: ["sh", "-c", REPORT("blocked", "Allow edit?")] });
    // Failure injection only: a read that times out (the core restarts itself, so a real outage is not deterministic).
    let failing = false;
    const source = {
      statuses: (sessionNames: readonly string[]) => failing ? Promise.reject(new TerminalRuntimeError("unavailable")) : herdr.statuses(sessionNames),
    };
    const index = createTerminalAgentStatusIndex({ homePath, store, herdr: source });
    const reported = await until(async () => {
      const entries = await index.list();
      return entries.length > 0 && entries;
    }, "status from herdr");
    failing = true;
    await expect(index.list()).resolves.toEqual(reported);
  }, 30_000);

  it("no sweep or scroll query for herdr workspaces over 10s", async () => {
    const { herdr, runtime } = await setup();
    const workspace = await runtime.ensureWorkspace({});
    await runtime.createTab(workspace.id, { name: "shell", cwd: "" });
    const calls = vi.spyOn(herdr as unknown as { call: (...args: unknown[]) => Promise<unknown> }, "call");
    const before = calls.mock.calls.length;
    // What the service's 2 s held-pane sweep does, five times over.
    for (let i = 0; i < 5; i += 1) {
      await runtime.sweepRecordedExits();
      await runtime.sweepHeldPaneExits();
    }
    expect(calls.mock.calls.length - before).toBe(0);
  }, 30_000);

  it("exit fact archives the ended tab", async () => {
    const { runtime } = await setup();
    const workspace = await runtime.ensureWorkspace({});
    const tab = await runtime.createTab(workspace.id, { name: "short", cwd: "", command: ["sh", "-c", "sleep 0.3; exit 4"] });
    const ended = await until(async () => {
      const current = (await runtime.listWorkspaces()).find((w) => w.id === workspace.id)?.tabs.find((t) => t.id === tab.id);
      return current && (current.status === "exited" || current.status === "failed") && current;
    }, "tab exited");
    expect(ended.status).toBe("exited");
  }, 30_000);

  it("herdr tabs are never count-capped; the legacy counts still bound Zellij tabs (E4)", async () => {
    const core: ScratchCore = await createScratchCore(hc!);
    cleanups.push(() => core.dispose());
    await core.start();
    const homePath = join(core.root, "home-matrix");
    await mkdir(join(homePath, "system"), { recursive: true });
    const herdr = new HerdrCoreRuntimeAdapter({
      socketPath: core.socketPath, homePath,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
    });
    cleanups.push(async () => herdr.close());
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
    const runtime = new TerminalRuntime({ store, zellij: createEngineRoutingAdapter({ herdr }), maxTabsPerWorkspace: 2, maxTabsTotal: 2 });
    cleanups.push(() => runtime.shutdown());
    const workspace = await runtime.ensureWorkspace({});
    for (const name of ["a", "b", "c"]) await runtime.createTab(workspace.id, { name, cwd: "" });
    const listed = await core.hcJson(["ls"]) as { terminals: unknown[] };
    expect(listed.terminals).toHaveLength(3);
  }, 30_000);

  // Detects: a launch path that calls createTab directly (agent runs, canvas, project
  // tasks) starting herdr processes without any bound once the route returns 429.
  it("herdr tab creation over the runtime-wide rate limit is refused until the window passes (E4)", async () => {
    const core: ScratchCore = await createScratchCore(hc!);
    cleanups.push(() => core.dispose());
    await core.start();
    const homePath = join(core.root, "home-matrix");
    await mkdir(join(homePath, "system"), { recursive: true });
    const herdr = new HerdrCoreRuntimeAdapter({
      socketPath: core.socketPath, homePath,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
    });
    cleanups.push(async () => herdr.close());
    let clock = Date.parse("2026-12-08T01:00:00.000Z");
    const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr", now: () => new Date(clock) });
    const runtime = new TerminalRuntime({
      store, zellij: createEngineRoutingAdapter({ herdr }),
      herdrTabCreateRate: { maxAttempts: 2, windowMs: 60_000 },
    });
    cleanups.push(() => runtime.shutdown());
    const workspace = await runtime.ensureWorkspace({});
    await runtime.createTab(workspace.id, { name: "a", cwd: "" });
    await runtime.createTab(workspace.id, { name: "b", cwd: "", command: ["sh", "-c", "exec sh"] });
    await expect(runtime.createTab(workspace.id, { name: "c", cwd: "" })).rejects.toMatchObject({ code: "capacity" });
    expect(((await core.hcJson(["ls"])) as { terminals: unknown[] }).terminals).toHaveLength(2);
    clock += 60_001;
    await runtime.createTab(workspace.id, { name: "d", cwd: "" });
    expect(((await core.hcJson(["ls"])) as { terminals: unknown[] }).terminals).toHaveLength(3);
  }, 30_000);
});
