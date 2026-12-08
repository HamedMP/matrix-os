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

  // Codex re-review P0: on an overlap the SDK reported the conflict and then saved the local value anyway,
  // overwriting the other device's edit before the user chose anything.
  it("keeps an overlapping edit pending: the other device's value stays saved, the rest of this device's edits save", async () => {
    const { state, api, remote } = server({ pane: "left", zoom: 1 });
    const onConflict = vi.fn();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { pane: "left", zoom: 1 } }, onConflict });
    remote({ pane: "center", zoom: 1 });
    sync.set({ pane: "right", zoom: 2 });
    await sync.flush();
    expect(state.document).toEqual({ pane: "center", zoom: 2 });
    expect(sync.current()).toEqual({ pane: "right", zoom: 2 });
    expect(sync.conflicts()).toEqual(["pane"]);
    expect(onConflict).toHaveBeenCalledWith({ pane: "center", zoom: 1 }, ["pane"]);
  });

  it("does not save a pending overlap with later edits", async () => {
    const { state, api, remote } = server({ pane: "left", zoom: 1 });
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { pane: "left", zoom: 1 } } });
    remote({ pane: "center", zoom: 1 });
    sync.set({ pane: "right", zoom: 1 });
    await sync.flush();
    sync.set({ pane: "right", zoom: 3 });
    await sync.flush();
    expect(state.document).toEqual({ pane: "center", zoom: 3 });
    expect(sync.conflicts()).toEqual(["pane"]);
  });

  // Fault: keys that only make sense together (a layout's windows and its taskbar order) were merged one
  // by one, saving this device's windows with the other device's taskbar.
  it("treats linked keys as one unit in merges and conflicts", async () => {
    const { state, api, remote } = server({ windows: ["a"], opened: ["a"], note: "x" });
    const sync = createViewStateSync({ api, view: "studio", linkedKeys: ["windows", "opened"], initial: { revision: 0, document: { windows: ["a"], opened: ["a"], note: "x" } } });
    remote({ windows: ["b"], opened: ["b"], note: "x" });
    sync.set({ windows: ["a", "c"], opened: ["a"], note: "y" });
    await sync.flush();
    expect(sync.conflicts().sort()).toEqual(["opened", "windows"]);
    expect(state.document).toEqual({ windows: ["b"], opened: ["b"], note: "y" });
    await sync.keepMine();
    expect(state.document).toEqual({ windows: ["a", "c"], opened: ["a"], note: "y" });
  });

  it("takes all of the other device's linked keys when this device changed none of them", async () => {
    const { state, api, remote } = server({ windows: ["a"], opened: ["a"], note: "x" });
    const sync = createViewStateSync({ api, view: "studio", linkedKeys: ["windows", "opened"], initial: { revision: 0, document: { windows: ["a"], opened: ["a"], note: "x" } } });
    remote({ windows: ["b"], opened: ["b"], note: "x" });
    sync.set({ windows: ["a"], opened: ["a"], note: "y" });
    await sync.flush();
    expect(sync.conflicts()).toEqual([]);
    expect(state.document).toEqual({ windows: ["b"], opened: ["b"], note: "y" });
  });

  // Codex re-review 2 P0: "Use theirs" for one key re-applied this device's other edits without
  // checking the latest server copy, saving a local `b` over a newer edit to `b` from the other device.
  it("'Use theirs' keeps a new overlap on another key pending instead of saving it", async () => {
    const { state, api, remote } = server({ a: 1, b: 1 });
    const onConflict = vi.fn();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { a: 1, b: 1 } }, onConflict });
    remote({ a: 2, b: 1 });
    sync.set({ a: 3, b: 1 });
    await sync.flush();
    expect(sync.conflicts()).toEqual(["a"]);
    sync.set({ a: 3, b: 5 });
    remote({ a: 2, b: 9 });
    await sync.useTheirs();
    await sync.flush();
    expect(state.document).toEqual({ a: 2, b: 9 });
    expect(sync.current()).toEqual({ a: 2, b: 5 });
    expect(sync.conflicts()).toEqual(["b"]);
    expect(onConflict).toHaveBeenLastCalledWith({ a: 2, b: 9 }, ["b"]);
  });

  it("'Keep mine' saves the pending value over theirs", async () => {
    const { state, api, remote } = server({ pane: "left" });
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { pane: "left" } } });
    remote({ pane: "center" });
    sync.set({ pane: "right" });
    await sync.flush();
    await sync.keepMine();
    expect(state.document).toEqual({ pane: "right" });
    expect(sync.conflicts()).toEqual([]);
  });

  it("'Use theirs' takes the other device's value and keeps this device's other edits", async () => {
    const { state, api, remote } = server({ pane: "left", zoom: 1 });
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: { pane: "left", zoom: 1 } } });
    remote({ pane: "center", zoom: 1 });
    sync.set({ pane: "right", zoom: 2 });
    await sync.flush();
    await sync.useTheirs();
    await sync.flush();
    expect(sync.current()).toEqual({ pane: "center", zoom: 2 });
    expect(state.document).toEqual({ pane: "center", zoom: 2 });
    expect(sync.conflicts()).toEqual([]);
  });
});
