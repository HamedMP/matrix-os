// @vitest-environment jsdom
// fid-files-office 3h.1 (11cc6d5daa): Source control opens one tab per changed file as the builtin __source-control__
// with title '<file> (diff)'. Web keeps one window per built-in path, so the second file's diff reused the window
// under the first file's title. Studio's openTab asks to retitle; other callers keep today's behaviour (focus, no
// rename). Faults detected: a stale tab title in Studio on Web; an unrelated caller renaming a user's window.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager } from "../../shell/src/hooks/useWindowManager.js";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode.js";

vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));

beforeEach(() => {
  resetWindowManagerLayoutPersistenceForTests();
  useDesktopMode.setState({ mode: "desktop", previousMode: null, _hydrated: true });
  useWindowManager.setState({
    windows: [], nextZ: 1, closedPaths: new Set(), closedLayouts: new Map(), focusedWindowId: null, fullscreenWindowId: null,
    canvasFullscreenWindowId: null, desktopMaximizedWindowIds: [], desktopHiddenWindowIds: [], desktopRestoreTabId: null, workspaceScope: null,
  });
});

describe("openWindow retitle", () => {
  it("retitles the one built-in window when asked, and keeps the title otherwise", () => {
    const { openWindow } = useWindowManager.getState();
    openWindow("app.ts (diff)", "__source-control__", 0, { retitle: true });
    openWindow("routes.ts (diff)", "__source-control__", 0, { retitle: true });
    let windows = useWindowManager.getState().windows;
    expect(windows).toHaveLength(1);
    expect(windows[0]!.title).toBe("routes.ts (diff)");
    openWindow("Source control", "__source-control__", 0);
    windows = useWindowManager.getState().windows;
    expect(windows[0]!.title).toBe("routes.ts (diff)");
  });
});
