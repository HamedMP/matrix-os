import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalRuntime, type ZellijRuntimeAdapter } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

// Spec 2772 tab-sizing T1-T5: a Studio split pane is a tab in the same workspace, so a
// workspace-wide grid gives a half-height pane the full-height pane's rows and the client
// shrinks its font. A herdr terminal owns its PTY and is sized by its own viewers.
async function harness(engine: "herdr" | "zellij") {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-tab-sizing-"));
  let nextTab = 0;
  const ptyResizes = new Map<string, Array<[number, number]>>();
  const opened = vi.fn();
  const adapter: ZellijRuntimeAdapter = {
    ensureSession: async () => {},
    createTab: async () => ({ tabId: ++nextTab, paneId: `terminal_${nextTab}` }),
    subscribeWorkspace: async () => ({ close: async () => {} }),
    openAttachment: async (_session, options) => {
      opened(options.paneId, options.size);
      const calls: Array<[number, number]> = [];
      ptyResizes.set(options.paneId, calls);
      return { write: async () => {}, resize: async (cols: number, rows: number) => { calls.push([cols, rows]); }, close: async () => {} };
    },
    resizeSession: async () => {},
  };
  const store = new TerminalWorkspaceStore({ homePath, ...(engine === "herdr" ? { newWorkspaceEngine: "herdr" as const } : {}) });
  const runtime = new TerminalRuntime({ store, zellij: adapter });
  const workspace = await runtime.ensureWorkspace({ projectId: "proj_sizing" });
  const tall = await runtime.createTab(workspace.id, { name: "tall", cwd: "" });
  const half = await runtime.createTab(workspace.id, { name: "half", cwd: "" });
  return {
    runtime,
    store,
    socketPath: join(homePath, "sizing.sock"),
    refTall: { workspaceId: workspace.id, tabId: tall.id },
    refHalf: { workspaceId: workspace.id, tabId: half.id },
    // The adapter numbers panes in creation order.
    paneTall: "terminal_1",
    paneHalf: "terminal_2",
    ptyResizes,
    opened,
    dispose: async () => { await runtime.shutdown(); await rm(homePath, { recursive: true, force: true }); },
  };
}

afterEach(() => { vi.unstubAllEnvs(); });

async function observerHandshake(h: Awaited<ReturnType<typeof harness>>, ref: typeof h.refTall) {
  const server = new TerminalRuntimeSocketServer({ socketPath: h.socketPath, runtime: h.runtime });
  const client = new TerminalRuntimeSocketClient({ socketPath: h.socketPath });
  const frames: Array<{ type: string; canonicalSize?: { cols: number; rows: number } }> = [];
  const errors = vi.fn();
  let stream: { close(): void } | undefined;
  try {
    await server.start();
    stream = client.attach({
      ref, viewerId: "socket-observer", mode: "soft", size: { cols: 80, rows: 24 }, fromSeq: 0,
      onFrame(frame) { frames.push(frame); }, onClose() {}, onError: errors,
    });
    await vi.waitFor(() => expect(frames.some((frame) => frame.type === "replay-end")).toBe(true));
    expect(errors).not.toHaveBeenCalled();
    return frames.filter((frame) => frame.type === "attached" || frame.type === "snapshot")
      .map((frame) => ({ type: frame.type, size: frame.canonicalSize }));
  } finally {
    stream?.close();
    await server.close();
  }
}

describe("per-terminal sizing (MATRIX_TERMINAL_TAB_SIZING)", () => {
  it("T1/T2/T3: each herdr tab keeps the size its own viewers declare", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "1");
    const h = await harness("herdr");
    try {
      const heardTall = vi.fn();
      const heardHalf = vi.fn();
      await h.runtime.attach(h.refTall, { viewerId: "tall", send() {}, onCanonicalSize: heardTall });
      await h.runtime.attach(h.refHalf, { viewerId: "half", send() {}, onCanonicalSize: heardHalf });
      expect((await h.runtime.resize(h.refTall, { mode: "hard", size: { cols: 180, rows: 60 } }, "tall")).canonicalSize)
        .toEqual({ cols: 180, rows: 60 });
      expect((await h.runtime.resize(h.refHalf, { mode: "hard", size: { cols: 180, rows: 30 } }, "half")).canonicalSize)
        .toEqual({ cols: 180, rows: 30 });
      // An attach-time soft read of a tab reports that tab's own size.
      expect((await h.runtime.resize(h.refTall, { mode: "soft", size: { cols: 80, rows: 24 } })).canonicalSize)
        .toEqual({ cols: 180, rows: 60 });
      expect(h.ptyResizes.get(h.paneTall)).toEqual([[180, 60]]);
      expect(h.ptyResizes.get(h.paneHalf)).toEqual([[180, 30]]);
      expect(heardTall.mock.calls.map(([size]) => size)).toEqual([{ cols: 180, rows: 60 }]);
      expect(heardHalf.mock.calls.map(([size]) => size)).toEqual([{ cols: 180, rows: 30 }]);
    } finally { await h.dispose(); }
  });

  it("T1: two viewers of one herdr tab share the larger size until the larger one releases", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "1");
    const h = await harness("herdr");
    try {
      await h.runtime.attach(h.refTall, { viewerId: "desk", send() {} });
      await h.runtime.attach(h.refTall, { viewerId: "phone", send() {} });
      await h.runtime.attach(h.refHalf, { viewerId: "half", send() {} });
      await h.runtime.resize(h.refHalf, { mode: "hard", size: { cols: 100, rows: 10 } }, "half");
      await h.runtime.resize(h.refTall, { mode: "hard", size: { cols: 200, rows: 50 } }, "desk");
      expect((await h.runtime.resize(h.refTall, { mode: "hard", size: { cols: 60, rows: 20 } }, "phone")).canonicalSize)
        .toEqual({ cols: 200, rows: 50 });
      expect((await h.runtime.resize(h.refTall, { mode: "soft", size: { cols: 200, rows: 50 } }, "desk")).canonicalSize)
        .toEqual({ cols: 60, rows: 20 });
      // The other tab of the workspace only ever took its own size.
      expect(h.ptyResizes.get(h.paneHalf)).toEqual([[100, 10]]);
    } finally { await h.dispose(); }
  });

  it("T4: zellij tabs keep the workspace-wide size with the flag on", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "1");
    const h = await harness("zellij");
    try {
      await h.runtime.attach(h.refTall, { viewerId: "tall", send() {} });
      await h.runtime.attach(h.refHalf, { viewerId: "half", send() {} });
      await h.runtime.resize(h.refTall, { mode: "hard", size: { cols: 180, rows: 60 } }, "tall");
      expect((await h.runtime.resize(h.refHalf, { mode: "hard", size: { cols: 180, rows: 30 } }, "half")).canonicalSize)
        .toEqual({ cols: 180, rows: 60 });
    } finally { await h.dispose(); }
  });

  it("keeps a legacy session and a migrated Herdr pane independent in both resize directions", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "1");
    const h = await harness("zellij");
    try {
      const state = (await h.store.getRuntimeWorkspace(h.refTall.workspaceId))!;
      const half = state.tabs[h.refHalf.tabId]!;
      await h.store.commitEngineMove(h.refHalf, half, {
        engine: "herdr", tabId: 7, paneId: "terminal_7", cwd: "",
      }, () => {});
      const heardHalf = vi.fn();
      const heardTall = vi.fn();
      await h.runtime.attach(h.refTall, { viewerId: "legacy", send() {}, onCanonicalSize: heardTall });
      await h.runtime.attach(h.refHalf, { viewerId: "split", send() {}, onCanonicalSize: heardHalf });
      const legacy = { cols: 120, rows: 60 };
      const split = { cols: 160, rows: 30 };
      await h.runtime.resize(h.refTall, { mode: "hard", size: legacy }, "legacy");
      await h.runtime.resize(h.refHalf, { mode: "hard", size: split }, "split");
      await h.store.importSnapshot(h.refTall, { ansi: "legacy", viewport: ["legacy"], scrollback: [], seq: 1 });
      expect.soft(await observerHandshake(h, h.refTall)).toEqual([
        { type: "attached", size: legacy }, { type: "snapshot", size: legacy },
      ]);
      expect.soft((await h.runtime.resize(h.refTall, { mode: "hard", size: legacy }, "legacy")).canonicalSize).toEqual(legacy);
      expect.soft(h.ptyResizes.get("terminal_7")).toEqual([[split.cols, split.rows]]);
      expect.soft(heardHalf.mock.calls.map(([size]) => size)).toEqual([split]);
      expect(heardTall.mock.calls.map(([size]) => size)).toEqual([legacy, legacy]);
    } finally { await h.dispose(); }
  });

  it("reports the open PTY grid to a second observer before either viewer proposes a size", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "1");
    const h = await harness("herdr");
    try {
      await h.runtime.attach(h.refTall, { viewerId: "observer", send() {} });
      const initial = (await h.runtime.listWorkspaces())[0]!.canonicalSize;
      await h.runtime.attach(h.refHalf, { viewerId: "split", send() {} });
      const split = { cols: 155, rows: 30 };
      await h.runtime.resize(h.refHalf, { mode: "hard", size: split }, "split");
      expect(await observerHandshake(h, h.refTall)).toEqual([{ type: "attached", size: initial }]);
    } finally { await h.dispose(); }
  });

  it("uses the current workspace default when a Herdr pane reopens after its last viewer leaves", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "1");
    const h = await harness("herdr");
    try {
      const tall = await h.runtime.attach(h.refTall, { viewerId: "old", send() {} });
      await h.runtime.resize(h.refTall, { mode: "hard", size: { cols: 140, rows: 60 } }, "old");
      await tall.detach();
      await h.runtime.attach(h.refHalf, { viewerId: "half", send() {} });
      const split = { cols: 100, rows: 30 };
      await h.runtime.resize(h.refHalf, { mode: "hard", size: split }, "half");
      expect((await h.runtime.resize(h.refTall, { mode: "soft", size: split })).canonicalSize).toEqual(split);
      await h.runtime.attach(h.refTall, { viewerId: "new", send() {} });
      expect(h.opened).toHaveBeenLastCalledWith(h.paneTall, split);
    } finally { await h.dispose(); }
  });

  it("T5: with the flag off herdr tabs keep the workspace-wide size", async () => {
    vi.stubEnv("MATRIX_TERMINAL_TAB_SIZING", "0");
    const h = await harness("herdr");
    try {
      await h.runtime.attach(h.refTall, { viewerId: "tall", send() {} });
      await h.runtime.attach(h.refHalf, { viewerId: "half", send() {} });
      await h.runtime.resize(h.refTall, { mode: "hard", size: { cols: 180, rows: 60 } }, "tall");
      expect((await h.runtime.resize(h.refHalf, { mode: "hard", size: { cols: 180, rows: 30 } }, "half")).canonicalSize)
        .toEqual({ cols: 180, rows: 60 });
      expect(h.ptyResizes.get(h.paneHalf)).toContainEqual([180, 60]);
    } finally { await h.dispose(); }
  });
});
