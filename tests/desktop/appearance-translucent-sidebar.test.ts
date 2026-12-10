// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppearance } from "../../desktop/src/renderer/src/stores/appearance";

// 3g.13 Material (t14m, WS-3): 'Rex material' is a per-device macOS app setting, kept in Electron's local appearance
// state with zoom (not the account theme), default on. WS-3 reads it for window vibrancy.
// Faults: the choice lost on restart; it riding into the account theme; a write that drops zoom.
const invoke = vi.fn();
beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("operator", { invoke, on: () => () => undefined });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => { window.dispatchEvent(new Event("pagehide")); vi.unstubAllGlobals(); });

it("defaults translucent sidebar on and remembers a change with zoom", async () => {
  invoke.mockImplementation(async (channel: string) => channel === "state:get" ? { value: { theme: "light", themeId: "matrix", zoom: 1.2 } } : { ok: true });
  await useAppearance.getState().load();
  expect(useAppearance.getState().translucentSidebar).toBe(true);
  useAppearance.getState().setTranslucentSidebar(false);
  expect(useAppearance.getState().translucentSidebar).toBe(false);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("state:set", expect.objectContaining({
    key: "appearance", value: expect.objectContaining({ translucentSidebar: false, zoom: 1.2 }) })));
});

it("restores a saved choice", async () => {
  invoke.mockImplementation(async (channel: string) => channel === "state:get" ? { value: { theme: "dark", themeId: "matrix", translucentSidebar: false } } : { ok: true });
  await useAppearance.getState().load();
  expect(useAppearance.getState().translucentSidebar).toBe(false);
});
