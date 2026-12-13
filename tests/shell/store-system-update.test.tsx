// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSettingsNavigation } from "../../shell/src/hooks/useSettingsNavigation";
import { createWebStorePort, openWebSystemUpdate } from "../../shell/src/components/store/web-store-port";

// Codex r5 (r4 P1-7 still open). Fault: the Store on Web Desktop and Web Canvas having no way to
// reach this computer's system update from a blocked listing or update row.
describe("Web Store system update (R-ER-4)", () => {
  it("opens Settings at System, where this computer's update is installed", () => {
    const { result, unmount } = renderHook(() => useSettingsNavigation());
    expect(result.current.settingsOpen).toBe(false);
    const port = createWebStorePort(() => undefined, () => undefined, { updateSystem: openWebSystemUpdate });
    act(() => { port.updateSystem?.(); });
    expect(result.current).toMatchObject({ settingsOpen: true, settingsDefaultSection: "system" });
    unmount();
  });

  it("has no action on a host that gives none (Web Mobile keeps the written directions)", () => {
    expect(createWebStorePort(() => undefined).updateSystem).toBeUndefined();
    expect(createWebStorePort(() => undefined, () => undefined, { baseUrl: "https://computer.example" }).updateSystem).toBeUndefined();
  });

  it("does nothing once the shell that owns Settings is gone", () => {
    const { result, unmount } = renderHook(() => useSettingsNavigation());
    unmount();
    expect(() => openWebSystemUpdate()).not.toThrow();
    expect(result.current.settingsOpen).toBe(false);
  });
});
