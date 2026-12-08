import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewStateSync, MatrixClientError, VIEW_STATE_DEBOUNCE_MS, type ViewStateApi } from "@matrix-os/client";

/** A server slot with revision checks, like the real repository. */
function server() {
  const state = { revision: 0, document: {} as Record<string, unknown>, patches: 0 };
  const api: ViewStateApi = {
    get: async () => ({ revision: state.revision, document: state.document }),
    patch: async ({ baseRevision, document }) => {
      state.patches += 1;
      if (baseRevision !== state.revision) throw new MatrixClientError("conflict");
      state.revision += 1;
      state.document = document;
      return { revision: state.revision };
    },
  };
  return { state, api };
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

  // Fault: an edit made on this device is silently replaced by another device's save.
  it("keeps the local edit on a conflict and reports theirs", async () => {
    const { state, api } = server();
    const onConflict = vi.fn();
    const sync = createViewStateSync({ api, view: "studio", initial: { revision: 0, document: {} }, onConflict });
    await api.patch({ view: "studio", baseRevision: 0, document: { other: "device" } });
    sync.set({ mine: true });
    await sync.flush();
    expect(onConflict).toHaveBeenCalledWith({ other: "device" });
    expect(state.document).toEqual({ mine: true });
    expect(sync.current()).toEqual({ mine: true });
    await sync.useTheirs();
    expect(sync.current()).toEqual({ mine: true });
  });
});
