import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewStateSync, MatrixClientError, VIEW_STATE_DEBOUNCE_MS, type ViewStateApi } from "@matrix-os/client";

/** A server slot with revision checks, like the real repository. */
function server(initial: Record<string, unknown> = {}) {
  const state = { revision: 0, document: initial, patches: 0 };
  let gate: Promise<void> | null = null;
  const api: ViewStateApi = {
    get: async () => ({ revision: state.revision, document: state.document }),
    patch: async ({ baseRevision, document }) => {
      state.patches += 1;
      if (gate) await gate;
      if (baseRevision !== state.revision) throw new MatrixClientError("conflict");
      state.revision += 1;
      state.document = document;
      return { revision: state.revision };
    },
  };
  /** Another device's save. */
  const remote = (document: Record<string, unknown>) => { state.revision += 1; state.document = document; };
  const hold = () => { let release!: () => void; gate = new Promise((resolve) => { release = () => { gate = null; resolve(); }; }); return release; };
  return { state, api, remote, hold };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("view state sync", () => {
  it("debounces edits into one save", async () => {
    const { state, api } = server();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: {} } });
    sync.set({ a: 1 }); sync.set({ a: 2 }); sync.set({ a: 3 });
    expect(sync.current()).toEqual({ a: 3 });
    await vi.advanceTimersByTimeAsync(VIEW_STATE_DEBOUNCE_MS);
    expect(state).toMatchObject({ patches: 1, revision: 1, document: { a: 3 } });
  });

  // Codex P0: an edit made while a save was in flight joined that save and was never written.
  it("saves an edit made while a save is in flight", async () => {
    const { state, api, hold } = server();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: {} } });
    const release = hold();
    sync.set({ a: 1 });
    await vi.advanceTimersByTimeAsync(VIEW_STATE_DEBOUNCE_MS);
    sync.set({ a: 2 });
    await vi.advanceTimersByTimeAsync(VIEW_STATE_DEBOUNCE_MS);
    release();
    // No flush: the debounce alone must get the second edit saved.
    await vi.advanceTimersByTimeAsync(VIEW_STATE_DEBOUNCE_MS * 2);
    expect(state.document).toEqual({ a: 2 });
    expect(sync.current()).toEqual({ a: 2 });
  });

  // Codex P0: on a conflict the stale local document overwrote the other device's changes.
  it("keeps another device's changes and re-applies only this device's edits", async () => {
    const { state, api, remote } = server({ layout: "grid", pane: "left" });
    const onConflict = vi.fn();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { layout: "grid", pane: "left" } }, onConflict });
    remote({ layout: "columns", pane: "left", zoom: 2 });
    sync.set({ layout: "grid", pane: "right" });
    await sync.flush();
    expect(state.document).toEqual({ layout: "columns", pane: "right", zoom: 2 });
    expect(sync.current()).toEqual({ layout: "columns", pane: "right", zoom: 2 });
    expect(onConflict).not.toHaveBeenCalled();
  });

  it("keeps a removed key removed through a merge", async () => {
    const { state, api, remote } = server({ a: 1, b: 2 });
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { a: 1, b: 2 } } });
    remote({ a: 1, b: 2, c: 3 });
    sync.set({ a: 1 });
    await sync.flush();
    expect(state.document).toEqual({ a: 1, c: 3 });
  });

  // Fault: an edit made on this device is silently replaced by another device's save.
  it("keeps the local value where both devices changed the same thing, and reports it", async () => {
    const { state, api, remote } = server({ pane: "left" });
    const onConflict = vi.fn();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { pane: "left" } }, onConflict });
    remote({ pane: "center" });
    sync.set({ pane: "right" });
    await sync.flush();
    expect(state.document).toEqual({ pane: "right" });
    expect(onConflict).toHaveBeenCalledWith({ pane: "center" }, ["pane"]);
    await sync.useTheirs();
    expect(sync.current()).toEqual({ pane: "right" });
  });
});
