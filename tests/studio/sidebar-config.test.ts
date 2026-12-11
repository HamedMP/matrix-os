// @vitest-environment jsdom
// Sidebar slice 1b: the sidebar renders from the owner-global `sidebar` ui-config (useUiConfig over a source built per
// signed-in account), not the slice 1 localStorage stand-in. Faults detected: a host without a client (signed out,
// gallery) crashing instead of rendering the defaults; a Group by change not written through the source; a rejected
// write ({ok:false}) moving the UI off the current config or throwing; slice 1 section ids hiding zones; pins of scopes
// and items mixed up; the old localStorage key still read.
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { applyUiConfigPatch, defaultUiConfig, type UiConfig } from "../../packages/contracts/src/studio/ui-config";
import {
  DEFAULT_SIDEBAR_CONFIG, sidebarPinnedItemKeys, sidebarPinnedScopes, sidebarZones,
} from "../../packages/ui/src/studio/model/sidebar-config";
import { buildSidebarModel } from "../../packages/ui/src/studio/model/sidebar-model";
import { useAccountUiConfigSource, useUiConfig, type UiConfigSdkClient } from "../../packages/ui/src/studio/shell/ui-config";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const SOURCES = {
  computers: [{ id: "computer:main", label: "Main", kind: "matrix" as const, connection: "connected" as const, projects: [{ id: "factory", name: "factory" }], terminals: [
    { id: "w:t1", title: "factory", status: "working" as const, projectId: "factory" },
  ] }],
  now: NOW,
};

/** A fake platform: `studio.ui.*` over one stored sidebar config; `reject` makes every write fail. */
function fakeClient() {
  let config: UiConfig<"sidebar"> = defaultUiConfig("sidebar");
  let reject: string | null = null;
  const client: UiConfigSdkClient = {
    studio: {
      ui: {
        get: vi.fn(async () => structuredClone(config)),
        patch: vi.fn(async (input) => {
          if (reject) throw Object.assign(new Error(reject), { code: reject });
          const result = applyUiConfigPatch("sidebar", config, { baseRevision: input.baseRevision, patch: input.patch });
          if (!result.ok) throw Object.assign(new Error(result.reason), { code: result.reason === "conflict" ? "conflict" : "invalid_request" });
          config = result.config;
          return config;
        }),
        undo: vi.fn(async () => config),
        reset: vi.fn(async () => config),
      },
    },
  };
  return { client, reject: (code: string | null) => { reject = code; } };
}

function useSidebar(accountId: string | null, getClient: () => UiConfigSdkClient | null) {
  const source = useAccountUiConfigSource(accountId, getClient);
  const ui = useUiConfig(source, "sidebar");
  return { ui, rows: buildSidebarModel(ui.config, SOURCES).rows };
}

describe("sidebar config through the ui-config source", () => {
  // fid-shell retired the Idle zone (t14m): the contract default still lists an `idle` section, which shows nothing.
  it("defaults are the contract's: Workspace, no status shelves by default, zones Pinned/Live (no Idle zone), settle after 7 idle days", () => {
    expect(DEFAULT_SIDEBAR_CONFIG).toMatchObject({ groupBy: "workspace", thenBy: "none", idleShelfDays: 7, pins: [] });
    expect(sidebarZones(DEFAULT_SIDEBAR_CONFIG)).toEqual([{ zone: "pinned", collapsed: false }, { zone: "live", collapsed: false }]);
  });

  it("no account (signed-out Electron, dev doors) renders the defaults; a change lasts for the session and never reaches the account", async () => {
    const getClient = vi.fn(() => null);
    const { result, unmount } = renderHook(() => useSidebar(null, getClient));
    expect(result.current.ui.config).toEqual(defaultUiConfig("sidebar"));
    expect(result.current.rows.find((row) => row.type === "computer")).toMatchObject({ key: "c:computer:main" });
    await act(async () => { await expect(result.current.ui.patch({ groupBy: "project" })).resolves.toEqual({ ok: true }); });
    expect(result.current.ui.config.groupBy).toBe("project");
    await act(async () => { await expect(result.current.ui.patch({ groupBy: "bogus" })).resolves.toEqual({ ok: false, reason: "invalid" }); });
    expect(result.current.ui.config.groupBy).toBe("project");
    expect(getClient).not.toHaveBeenCalled();
    unmount();
    expect(renderHook(() => useSidebar(null, getClient)).result.current.ui.config.groupBy).toBe("workspace");
  });

  it("a gallery with no source at all renders the defaults", () => {
    const { result } = renderHook(() => useUiConfig(null, "sidebar"));
    expect(result.current.config).toEqual(defaultUiConfig("sidebar"));
  });

  it("loads the owner's config and writes a Group by change through studio.ui.patch", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useSidebar("owner_a", () => fake.client));
    await waitFor(() => expect(result.current.ui.ready).toBe(true));
    await act(async () => { await result.current.ui.patch({ groupBy: "computer" }); });
    expect(fake.client.studio.ui.patch).toHaveBeenCalledWith({ surface: "sidebar", baseRevision: 0, patch: { groupBy: "computer" } });
    expect(result.current.ui.config.groupBy).toBe("computer");
    expect(result.current.rows.find((row) => row.type === "computer")).toMatchObject({ key: "c:computer:main" });
  });

  it("a rejected write keeps the UI on the current config", async () => {
    const fake = fakeClient();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result } = renderHook(() => useSidebar("owner_b", () => fake.client));
    await waitFor(() => expect(result.current.ui.ready).toBe(true));
    fake.reject("internal");
    let outcome: unknown;
    await act(async () => { outcome = await result.current.ui.patch({ groupBy: "status" }); });
    expect(outcome).toEqual({ ok: false, reason: "failed" });
    expect(result.current.ui.config.groupBy).toBe("workspace");
    warn.mockRestore();
  });

  it("the slice 1 localStorage key is no longer read", () => {
    localStorage.setItem("matrix.studio.sidebar.config.v1:owner_c", JSON.stringify({ groupBy: "folder" }));
    const { result } = renderHook(() => useSidebar(null, () => null));
    expect(result.current.ui.config.groupBy).toBe("workspace");
  });

  it("splits pins into item keys and scopes; slice 1 section ids map to Live", () => {
    const config = { ...DEFAULT_SIDEBAR_CONFIG, pins: [{ kind: "terminal" as const, id: "t:c:w:t1" }, { kind: "project" as const, id: "factory" }, { kind: "terminal" as const, id: "chat:c1" }] };
    expect(sidebarPinnedItemKeys(config)).toEqual(["t:c:w:t1", "chat:c1"]);
    expect(sidebarPinnedScopes(config)).toEqual([{ kind: "project", id: "factory" }]);
    expect(sidebarZones({ sections: [{ kind: "pinned" }, { kind: "chats" }, { kind: "scoped-list" }] })).toEqual([{ zone: "pinned", collapsed: false }, { zone: "live", collapsed: false }]);
    // Two zones since the Idle zone was retired (t14m).
    expect(sidebarZones({ sections: [] })).toHaveLength(2);
  });
});
