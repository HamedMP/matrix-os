// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createActions, setActiveContext } from "@matrix-os/ui/studio";

/** Electron Desktop: New… › New folder opens the native Files tab (not a Studio tab for `__file-browser__`). */
const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
const { registerDesktopFilesNewFolder } = await import("../../desktop/src/renderer/src/features/files/studio-new-folder");

let undo: () => void = () => undefined;
afterEach(() => { undo(); cleanup(); });

describe("Electron New folder", () => {
  it("opens the native Files tab", () => {
    undo = registerDesktopFilesNewFolder();
    act(() => setActiveContext({ computerId: "computer:primary", projectId: null, tabId: null, project: null }));
    act(() => createActions.get("files.new-folder")!.run());
    expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.kind).toBe("files");
  });
});
