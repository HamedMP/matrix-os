// Detects (Codex review of stack #4094, round 2), at the runtime:
// P1-3: a herdr program that exited while the runtime was down was marked
//   exited with no code, although the core still held its finished record.
// P1-2: a saved tab whose terminal is gone with no finished record (a holder
//   lost across a core restart) only produced a log; nothing could read it.
// P0-3 / P1-1: close and delete did not say which tab they meant, and a failed
//   removal must keep the tab's record.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEngineRoutingAdapter } from "../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { TerminalRuntimeError } from "../../packages/terminal-runtime/src/errors.js";
import { TerminalRuntime, type ZellijAttachment, type ZellijObserver, type ZellijRuntimeAdapter } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

const homes: string[] = [];
const runtimes: TerminalRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

/** What the core holds per tab label: a live terminal, a finished one with its code, or nothing. */
class FakeHerdr implements ZellijRuntimeAdapter {
  readonly live = new Map<string, number>();
  readonly finished = new Map<string, number | null>();
  readonly closed: Array<[number, string | undefined]> = [];
  failClose = false;
  private next = 1;
  async ensureSession(): Promise<void> { /* implicit */ }
  async createTab(_session: string, input: { internalName: string }) {
    const tabId = this.next++;
    this.live.set(input.internalName, tabId);
    return { tabId, paneId: `terminal_${tabId}` };
  }
  async openAttachment(): Promise<ZellijAttachment> {
    return { write: async () => undefined, resize: async () => undefined, close: async () => undefined };
  }
  async subscribeWorkspace(): Promise<ZellijObserver> { return { close: async () => undefined }; }
  async findTabByInternalName(_session: string, name: string) {
    const tabId = this.live.get(name);
    return tabId === undefined ? undefined : { tabId, paneId: `terminal_${tabId}` };
  }
  async findTabsByInternalName(_session: string, names: string[]) {
    return Object.fromEntries(names.filter((name) => this.live.has(name))
      .map((name) => [name, { tabId: this.live.get(name)!, paneId: `terminal_${this.live.get(name)!}` }]));
  }
  async endedTabExit(_session: string, name: string) {
    return this.finished.has(name) ? { exitCode: this.finished.get(name)! } : undefined;
  }
  async closeTab(_session: string, tabId: number, internalName?: string) {
    this.closed.push([tabId, internalName]);
    if (this.failClose) throw new TerminalRuntimeError("failed");
  }
}

async function start(homePath: string, herdr: FakeHerdr) {
  const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine: "herdr" });
  const runtime = new TerminalRuntime({ store, zellij: herdr });
  runtimes.push(runtime);
  return { store, runtime };
}

async function home() {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-herdr-restore-"));
  homes.push(homePath);
  return homePath;
}

describe("herdr tabs across a runtime restart", () => {
  it("keeps the exit code of a program that finished unobserved and counts terminals that vanished", async () => {
    const homePath = await home();
    const herdr = new FakeHerdr();
    const first = await start(homePath, herdr);
    const workspace = await first.runtime.ensureWorkspace({});
    const [alive, exited, lost] = await Promise.all(["alive", "exited", "lost"].map((name) => first.runtime.createTab(workspace.id, { name, cwd: "" })));
    const names = (await first.store.getRuntimeWorkspace(workspace.id))!.tabs;
    expect(first.runtime.lostTerminals()).toBe(0);
    await first.runtime.shutdown();

    // While the runtime was down: one program exited with 3, one terminal disappeared.
    herdr.live.delete(names[exited!.id]!.zellijTabName);
    herdr.finished.set(names[exited!.id]!.zellijTabName, 3);
    herdr.live.delete(names[lost!.id]!.zellijTabName);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const second = await start(homePath, herdr);
    try {
      await second.runtime.restoreAll();
    } finally { errors.mockRestore(); }

    const tabs = new Map((await second.runtime.listWorkspaces())[0]!.tabs.map((tab) => [tab.id, tab]));
    expect(tabs.get(alive!.id)).toMatchObject({ status: "running" });
    expect(tabs.get(exited!.id)).toMatchObject({ status: "exited", exitCode: 3 });
    expect(tabs.get(lost!.id)).toMatchObject({ status: "exited", exitCode: null });
    expect(second.runtime.lostTerminals()).toBe(1);
  });

  it("restores finished and lost migrated tabs through their own engine", async () => {
    const homePath = await home();
    const store = new TerminalWorkspaceStore({ homePath });
    const workspace = await store.ensureWorkspace({});
    const herdr = new FakeHerdr();
    const zellij = new FakeHerdr();
    zellij.endedTabExit = async () => ({ exitCode: null });
    for (const name of ["finished", "lost"]) {
      await store.setZellijTabDefaults();
      const tab = await store.createTab(workspace.id, { name, cwd: "" });
      const ref = { workspaceId: workspace.id, tabId: tab.id };
      await store.activateTab(ref, { tabId: 7, paneId: "terminal_7" });
      const saved = (await store.getRuntimeWorkspace(workspace.id))!.tabs[tab.id]!;
      await store.commitEngineMove(ref, saved, { engine: "herdr", tabId: 1, paneId: "terminal_1", cwd: "" }, () => undefined);
      // This is a completed move. Pending moves recover the surviving source first.
      await store.clearPreviousEngine(ref, saved.zellijTabName, "zellij");
      if (name === "finished") herdr.finished.set(saved.zellijTabName, 23);
    }
    const runtime = new TerminalRuntime({ store: new TerminalWorkspaceStore({ homePath }), zellij: createEngineRoutingAdapter({ zellij, herdr }) });
    runtimes.push(runtime);
    await runtime.restoreAll();
    const [restored] = await runtime.listWorkspaces();
    expect(restored!.tabs).toMatchObject([
      { name: "finished", status: "exited", exitCode: 23 }, { name: "lost", status: "exited", exitCode: null },
    ]);
    expect(runtime.lostTerminals()).toBe(1);
  });

  it("names the tab when it closes or deletes it, and keeps the record when removal fails", async () => {
    const herdr = new FakeHerdr();
    const { runtime, store } = await start(await home(), herdr);
    const workspace = await runtime.ensureWorkspace({});
    const tab = await runtime.createTab(workspace.id, { name: "a", cwd: "" });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const internalName = (await store.getRuntimeWorkspace(workspace.id))!.tabs[tab.id]!.zellijTabName;

    herdr.failClose = true;
    await expect(runtime.deleteTab(ref)).rejects.toMatchObject({ code: "failed" });
    expect(herdr.closed).toEqual([[1, internalName]]);
    expect((await runtime.listWorkspaces())[0]!.tabs.map((entry) => entry.id)).toEqual([tab.id]);

    herdr.failClose = false;
    await runtime.deleteTab(ref);
    expect((await runtime.listWorkspaces())[0]!.tabs).toEqual([]);
  });
});
