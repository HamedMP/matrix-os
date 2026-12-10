import { beforeEach, describe, expect, it } from "vitest";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { recentOpenAppSlugs, trackAppRecency, useAppRecency } from "@desktop/renderer/src/features/store/electron-app-recency";

// Codex r10 P3-1. Outcome: the Apps pane's Recently used on Electron Desktop lists the apps the owner
// used last. Fault: focusing an older app changed only the active tab, so after switching to Chat the
// list fell back to tab creation order and the app used a moment ago could drop out of the three shown.
beforeEach(() => {
  useTabs.setState(useTabs.getInitialState(), true);
  useAppRecency.setState(useAppRecency.getInitialState(), true);
});

const open = (slug: string) => useTabs.getState().openTab({ kind: "app", slug, title: slug });
const appTabs = () => useTabs.getState().tabs.filter(tab => tab.kind === "app");

describe("Electron app recency", () => {
  it("keeps the last-focused order after focus moves away from apps", () => {
    trackAppRecency();
    const notes = open("notes");
    const todo = open("todo");
    open("chess");
    open("weather");
    useTabs.getState().focusTab(notes);
    useTabs.getState().focusTab(todo);
    useTabs.getState().openTab({ kind: "home", title: "Home" });
    expect(recentOpenAppSlugs(useAppRecency.getState().slugs, appTabs(), useTabs.getState().activeTabId).slice(0, 3)).toEqual(["todo", "notes", "weather"]);
  });

  it("lists only apps that are still open, and is bounded", () => {
    trackAppRecency();
    for (let i = 0; i < 40; i += 1) useTabs.getState().focusTab(open(`app-${i}`));
    expect(useAppRecency.getState().slugs.length).toBeLessThanOrEqual(20);
    expect(recentOpenAppSlugs(["gone", "app-39"], appTabs(), null)[0]).toBe("app-39");
    expect(recentOpenAppSlugs(["gone"], [], null)).toEqual([]);
  });
});
