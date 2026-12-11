// Detects (composable UI): a host showing stale config after another device or an agent
// changed it, a patch lost to a concurrent write instead of reapplied, a failed read blanking a
// working config back to defaults, and undo/reset going to the wrong revision.
import { describe, expect, it, vi } from "vitest";
import { defaultUiConfig, applyUiConfigPatch, type UiConfig } from "../../packages/contracts/src/studio/ui-config.js";
import { createUiConfigStore, createSdkUiConfigSource } from "../../packages/ui/src/studio/shell/ui-config.js";

function fakeServer() {
  let config: UiConfig<"sidebar"> = defaultUiConfig("sidebar");
  let invalidate: (() => void) | null = null;
  const commit = (input: { baseRevision: number; patch: Record<string, unknown> }) => {
    const result = applyUiConfigPatch("sidebar", config, input);
    if (!result.ok) throw Object.assign(new Error(result.reason), { code: result.reason === "conflict" ? "conflict" : "invalid_request" });
    config = result.config;
    return config;
  };
  const client = {
    studio: {
      ui: {
        get: vi.fn(async () => structuredClone(config)),
        patch: vi.fn(async (input: { surface: string; baseRevision: number; patch: Record<string, unknown> }) => commit({ baseRevision: input.baseRevision, patch: input.patch })),
        undo: vi.fn(async (input: { baseRevision: number }) => commit({ baseRevision: input.baseRevision, patch: { groupBy: "space" } })),
        reset: vi.fn(async (input: { baseRevision: number }) => commit({ baseRevision: input.baseRevision, patch: { groupBy: "space", thenBy: "status" } })),
      },
    },
  };
  return {
    client,
    elsewhere: (patch: Record<string, unknown>) => { commit({ baseRevision: config.revision, patch }); invalidate?.(); },
    events: (onEvent: () => void) => { invalidate = onEvent; return () => { invalidate = null; }; },
    target: { addEventListener: () => undefined, removeEventListener: () => undefined },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ui-config store", () => {
  it("loads, then follows changes made elsewhere", async () => {
    const server = fakeServer();
    const store = createUiConfigStore(createSdkUiConfigSource(server.client, { events: server.events, target: server.target }), "sidebar");
    const stop = store.start();
    await settle();
    expect(store.getSnapshot()).toMatchObject({ ready: true, config: { groupBy: "workspace", revision: 0 } });
    server.elsewhere({ groupBy: "project" });
    await settle();
    expect(store.getSnapshot().config).toMatchObject({ groupBy: "project", revision: 1 });
    stop();
  });

  it("reapplies a patch once after a conflict, and reports an invalid patch without changing config", async () => {
    const server = fakeServer();
    const store = createUiConfigStore(createSdkUiConfigSource(server.client, { events: () => () => undefined, target: server.target }), "sidebar");
    store.start();
    await settle();
    // Another device commits before this host's patch: the host's base is stale.
    server.elsewhere({ idleShelfDays: 9 });
    expect(await store.patch({ groupBy: "status" })).toEqual({ ok: true });
    expect(store.getSnapshot().config).toMatchObject({ groupBy: "status", idleShelfDays: 9, revision: 2 });
    expect(await store.patch({ groupBy: "nonsense" })).toEqual({ ok: false, reason: "invalid" });
    expect(store.getSnapshot().config).toMatchObject({ groupBy: "status" });
  });

  it("keeps the last good config when a read fails, and undo/reset use the current revision", async () => {
    const server = fakeServer();
    const store = createUiConfigStore(createSdkUiConfigSource(server.client, { events: server.events, target: server.target }), "sidebar");
    store.start();
    await settle();
    await store.patch({ groupBy: "project" });
    server.client.studio.ui.get.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "unavailable" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    server.elsewhere({ idleShelfDays: 5 });
    await settle();
    expect(store.getSnapshot().config).toMatchObject({ groupBy: "project" });
    warn.mockRestore();
    await store.undo();
    expect(server.client.studio.ui.undo).toHaveBeenLastCalledWith({ surface: "sidebar", baseRevision: expect.any(Number) });
    expect(store.getSnapshot().config).toMatchObject({ groupBy: "space" });
  });
});

describe("ui-config store: functional patches", () => {
  it("recomputes a functional patch on the fresh config after a conflict, so another device's pin survives", async () => {
    const server = fakeServer();
    const store = createUiConfigStore(createSdkUiConfigSource(server.client, { events: () => () => undefined, target: server.target }), "sidebar");
    store.start();
    await settle();
    // Another device pins a space after this host last read.
    server.elsewhere({ pins: [{ kind: "space", id: "sp:main:other" }] });
    const addMine = (current: { pins: Array<{ kind: string; id: string }> }) => ({ pins: [...current.pins, { kind: "space", id: "sp:main:mine" }] });
    expect(await store.patch(addMine as never)).toEqual({ ok: true });
    expect(store.getSnapshot().config.pins.map((pin) => pin.id)).toEqual(["sp:main:other", "sp:main:mine"]);
  });

  it("a functional patch that returns null changes nothing", async () => {
    const server = fakeServer();
    const store = createUiConfigStore(createSdkUiConfigSource(server.client, { events: () => () => undefined, target: server.target }), "sidebar");
    store.start();
    await settle();
    expect(await store.patch(() => null)).toEqual({ ok: true });
    expect(server.client.studio.ui.patch).not.toHaveBeenCalled();
  });
});
