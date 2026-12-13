// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { LOCAL_PANE_THEMES_MAX, useLocalPaneThemes } from "../../desktop/src/renderer/src/stores/studio/local-pane-themes";

// Hamed 2026-12-13 (Figma 19.5): the pane Theme submenu was missing for This computer and Herdr panes, which have no
// server revision. Their override is kept on this computer. Faults caught: an unbounded map, a cleared override
// that lingers, and the oldest entry surviving past the cap.
beforeEach(() => { localStorage.clear(); useLocalPaneThemes.setState({ overrides: {} }); });

describe("local pane theme overrides", () => {
  it("keeps one theme per pane and clears it back to the default", () => {
    useLocalPaneThemes.getState().set("local:ci/t1", "paper");
    expect(useLocalPaneThemes.getState().overrides["local:ci/t1"]).toBe("paper");
    useLocalPaneThemes.getState().set("local:ci/t1", null);
    expect(useLocalPaneThemes.getState().overrides).toEqual({});
  });

  it("caps the overrides and drops the least recently set", () => {
    for (let index = 0; index <= LOCAL_PANE_THEMES_MAX; index += 1) useLocalPaneThemes.getState().set(`local:t${index}`, "midnight");
    const keys = Object.keys(useLocalPaneThemes.getState().overrides);
    expect(keys).toHaveLength(LOCAL_PANE_THEMES_MAX);
    expect(keys).not.toContain("local:t0");
    expect(keys).toContain(`local:t${LOCAL_PANE_THEMES_MAX}`);
  });
});
