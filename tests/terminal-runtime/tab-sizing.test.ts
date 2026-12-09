import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalRuntime, type ZellijRuntimeAdapter } from "../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";

// Spec 2772 tab-sizing T1-T5: a Studio split pane is a tab in the same workspace, so a
// workspace-wide grid gives a half-height pane the full-height pane's rows and the client
// shrinks its font. A herdr terminal owns its PTY and is sized by its own viewers.
async function harness(engine: "herdr" | "zellij") {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-tab-sizing-"));
  let nextTab = 0;
  const ptyResizes = new Map<string, Array<[number, number]>>();
  const adapter: ZellijRuntimeAdapter = {
    ensureSession: async () => {},
    createTab: async () => ({ tabId: ++nextTab, paneId: `terminal_${nextTab}` }),
    subscribeWorkspace: async () => ({ close: async () => {} }),
    openAttachment: async (_session, options) => {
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
    refTall: { workspaceId: workspace.id, tabId: tall.id },
    refHalf: { workspaceId: workspace.id, tabId: half.id },
    // The adapter numbers panes in creation order.
    paneTall: "terminal_1",
    paneHalf: "terminal_2",
    ptyResizes,
    dispose: async () => { await runtime.shutdown(); await rm(homePath, { recursive: true, force: true }); },
  };
}

afterEach(() => { vi.unstubAllEnvs(); });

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

  it("T5: with the flag off herdr tabs keep the workspace-wide size", async () => {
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
