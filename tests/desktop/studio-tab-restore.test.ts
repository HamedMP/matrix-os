// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { restoreStudioTabs, startStudioTabSaving, STUDIO_RESTORE_MAX_TABS } from "@desktop/renderer/src/features/studio/studio-tab-restore";

// Hamed 2026-12-13: after an app restart Studio came back with no tabs, though the terminals kept running. Faults
// caught: tabs lost, a tab reopened for a terminal that ended, another owner's tabs restored, an empty startup
// overwriting the saved set, and unbounded storage.
const OWNER = "user_1:primary";

beforeEach(() => {
  localStorage.clear();
  useTabs.setState({ tabs: [], activeTabId: null });
});

function openTerminals(names: string[]) {
  for (const name of names) useTabs.getState().openTab({ kind: "terminal", title: name, sessionName: name, closable: true });
}

describe("Studio tab restore", () => {
  it("reopens the saved terminal tabs that are still live, in order, with the saved active tab", () => {
    const stop = startStudioTabSaving(OWNER);
    openTerminals(["local:t1", "local:ci/t2", "tws_a:tt_b"]);
    useTabs.getState().focusTab(useTabs.getState().tabs[1]!.id);
    stop();
    useTabs.setState({ tabs: [], activeTabId: null });
    const activate = vi.fn((id: string) => useTabs.getState().focusTab(id));
    const restored = restoreStudioTabs(OWNER, (name) => name !== "tws_a:tt_b", activate);
    expect(restored).toBe(2);
    expect(useTabs.getState().tabs.map((tab) => tab.sessionName)).toEqual(["local:t1", "local:ci/t2"]);
    expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.sessionName).toBe("local:ci/t2");
  });

  it("restores nothing for another owner or runtime", () => {
    const stop = startStudioTabSaving(OWNER);
    openTerminals(["local:t1"]);
    stop();
    useTabs.setState({ tabs: [], activeTabId: null });
    expect(restoreStudioTabs("user_2:primary", () => true, vi.fn())).toBe(0);
    expect(useTabs.getState().tabs).toEqual([]);
  });

  it("caps what it keeps", () => {
    const stop = startStudioTabSaving(OWNER);
    openTerminals(Array.from({ length: STUDIO_RESTORE_MAX_TABS + 5 }, (_, index) => `local:t${index}`));
    stop();
    const saved = JSON.parse(localStorage.getItem("matrix.studio.open-tabs.v1")!);
    expect(saved.tabs.length).toBe(Math.min(useTabs.getState().tabs.length, STUDIO_RESTORE_MAX_TABS));
    expect(saved.tabs.length).toBeLessThanOrEqual(STUDIO_RESTORE_MAX_TABS);
  });
});
