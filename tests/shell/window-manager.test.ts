// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  useWindowManager,
  resetWindowManagerLayoutPersistenceForTests,
  type AppWindow,
  type LayoutWindow,
} from "../../shell/src/hooks/useWindowManager.js";
import {
  SHELL_WINDOW_Z_INDEX_MAX,
  SHELL_Z_INDEX,
} from "../../shell/src/lib/shell-layering.js";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode.js";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { createOsViewLayoutMemory, transitionOsViewLayout } from "../../shell/src/lib/os-view-layout-memory.js";

const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
vi.stubGlobal("fetch", fetchSpy);
const defaultInnerWidth = window.innerWidth;
const defaultInnerHeight = window.innerHeight;

function resetStore() {
  resetWindowManagerLayoutPersistenceForTests();
  useDesktopMode.setState({ mode: "desktop", previousMode: null, _hydrated: true });
  useWindowManager.setState({
    windows: [],
    nextZ: 1,
    closedPaths: new Set(),
    closedLayouts: new Map(),
    focusedWindowId: null,
    fullscreenWindowId: null,
    canvasFullscreenWindowId: null,
    desktopMaximizedWindowIds: [],
    desktopHiddenWindowIds: [],
    desktopRestoreTabId: null,
    workspaceScope: null,
  });
}

describe("Window Manager Store", () => {
  beforeEach(() => {
    resetStore();
    window.history.pushState(null, "", "/");
    fetchSpy.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: defaultInnerWidth });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: defaultInnerHeight });
  });

  describe("Web Desktop workspace", () => {
    function openWorkspace() {
      const manager = useWindowManager.getState();
      manager.openWindow("Chat", "__chat__", 0);
      manager.openWindow("Files", "__file-browser__", 0);
      manager.openWindow("Terminal", "__terminal__", 0);
      const [chat, files, terminal] = useWindowManager.getState().windows;
      manager.minimizeWindow(terminal.id);
      return { manager, chat, files, terminal };
    }

    it("keeps maximized apps directly switchable and restores a background tab at its original bounds", () => {
      const { manager, chat, files } = openWorkspace();
      manager.toggleFullscreen(chat.id);
      manager.restoreAndFocusWindow(files.id);
      expect(useWindowManager.getState().fullscreenWindowId).toBeNull();
      manager.toggleFullscreen(files.id);
      manager.restoreAndFocusWindow(chat.id);
      expect(useWindowManager.getState().fullscreenWindowId).toBe(chat.id);
      manager.toggleFullscreen(files.id);
      expect(useWindowManager.getState()).toMatchObject({ focusedWindowId: files.id, fullscreenWindowId: null });
      expect(manager.getWindow(files.id)).toMatchObject({
        id: files.id, path: files.path, x: files.x, y: files.y, width: files.width, height: files.height, minimized: false,
      });
      manager.restoreAndFocusWindow(chat.id);
      expect(useWindowManager.getState().fullscreenWindowId).toBe(chat.id);
    });

    it("uses a reversible floating-window snapshot while preserving true minimization and layout writes", () => {
      const { manager, chat, files, terminal } = openWorkspace();
      vi.advanceTimersByTime(600);
      fetchSpy.mockClear();
      const before = useWindowManager.getState().windows;
      manager.toggleShowDesktop();
      expect(useWindowManager.getState().desktopHiddenWindowIds).toEqual([chat.id, files.id]);
      expect(manager.getFocusedWindow()).toBeUndefined();
      expect(useWindowManager.getState().windows).toBe(before);
      manager.toggleShowDesktop();
      expect(useWindowManager.getState().desktopHiddenWindowIds).toEqual([]);
      expect(useWindowManager.getState().windows).toBe(before);
      expect(manager.getWindow(terminal.id)?.minimized).toBe(true);
      vi.advanceTimersByTime(600);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("reveals a floating destination when an app link focuses it from the maximized workspace", () => {
      const { manager, chat, files } = openWorkspace();
      manager.toggleFullscreen(chat.id);
      manager.toggleShowDesktop();
      manager.restoreAndFocusWindow(chat.id);
      expect(useWindowManager.getState().desktopHiddenWindowIds).toContain(files.id);

      manager.restoreWindow(files.id);
      manager.focusWindow(files.id);
      expect(useWindowManager.getState()).toMatchObject({
        fullscreenWindowId: null, desktopHiddenWindowIds: [],
      });
      expect(manager.getFocusedWindow()?.id).toBe(files.id);
    });

    it("targets and raises the visible Canvas window when restoring from fullscreen", () => {
      const { manager, chat, files } = openWorkspace();
      manager.moveWindow(files.id, chat.x, chat.y);
      useDesktopMode.getState().setMode("canvas");
      manager.toggleFullscreen(chat.id);
      useDesktopMode.getState().setMode("desktop");
      manager.restoreAndFocusWindow(files.id);
      expect(manager.getFocusedWindow()?.id).toBe(files.id);

      useDesktopMode.getState().setMode("canvas");
      expect(manager.getFocusedWindow()?.id).toBe(chat.id);
      manager.exitFullscreen();
      expect(manager.getFocusedWindow()?.id).toBe(chat.id);
      expect(manager.getWindow(chat.id)!.zIndex).toBeGreaterThan(manager.getWindow(files.id)!.zIndex);
    });

    it("keeps the Web Canvas fullscreen selection separate and clears presentation state on a new runtime", () => {
      const { manager, chat, files } = openWorkspace();
      manager.bindWorkspaceScope("runtime-one");
      manager.toggleFullscreen(chat.id);

      useDesktopMode.getState().setMode("canvas");
      manager.toggleFullscreen(files.id);
      expect(useWindowManager.getState()).toMatchObject({
        canvasFullscreenWindowId: files.id, fullscreenWindowId: chat.id,
      });
      manager.exitFullscreen();
      expect(useWindowManager.getState().fullscreenWindowId).toBe(chat.id);
      useDesktopMode.getState().setMode("desktop");
      manager.toggleShowDesktop();

      manager.bindWorkspaceScope("runtime-two");
      expect(useWindowManager.getState()).toMatchObject({
        fullscreenWindowId: null, canvasFullscreenWindowId: null, desktopHiddenWindowIds: [], desktopRestoreTabId: null,
      });
      manager.restoreAndFocusWindow(chat.id);
      expect(useWindowManager.getState().fullscreenWindowId).toBeNull();
    });

    it("restores the selected tab and keeps a closed window out of the snapshot", () => {
      const { manager, chat, files, terminal } = openWorkspace();
      manager.restoreAndFocusWindow(terminal.id);
      manager.toggleFullscreen(terminal.id);
      manager.minimizeWindow(terminal.id);
      manager.toggleFullscreen(chat.id);
      manager.toggleShowDesktop();
      expect(useWindowManager.getState()).toMatchObject({
        desktopHiddenWindowIds: [files.id], fullscreenWindowId: null,
      });
      manager.closeWindow(files.id);
      manager.toggleShowDesktop();
      expect(useWindowManager.getState()).toMatchObject({
        desktopHiddenWindowIds: [], fullscreenWindowId: chat.id,
      });
      expect(manager.getWindow(files.id)).toBeUndefined();
      expect(manager.getWindow(terminal.id)?.minimized).toBe(true);
      manager.restoreAndFocusWindow(terminal.id);
      expect(useWindowManager.getState().fullscreenWindowId).toBe(terminal.id);
    });
  });

  describe("openWindow", () => {
    it("deduplicates a shared app by scope while retaining the newest exact launch target", () => {
      const target: CollaborativeAppDirectoryItem = {
        scopeId: "10000000-0000-4000-8000-000000000001",
        runtimeId: "vps:20000000-0000-4000-8000-000000000001",
        organizationId: "org_matrix_team",
        authorityGeneration: 1,
        appId: "tracker",
        catalogId: "30000000-0000-4000-8000-000000000001",
        readinessId: "40000000-0000-4000-8000-000000000001",
        registrationIncarnation: "a".repeat(64),
        buildId: "b".repeat(64),
        shareRevision: "1",
        owner: { actorId: "user_owner", displayName: "Nima" },
      };
      const path = `__shared-app__:${target.scopeId}`;

      useWindowManager.getState().openWindow("Tracker shared by Nima", path, 80, { sharedAppTarget: target });
      useWindowManager.getState().minimizeWindow(useWindowManager.getState().windows[0].id);
      useWindowManager.getState().openWindow("Tracker shared by Nima", path, 80, {
        sharedAppTarget: { ...target, authorityGeneration: 2, shareRevision: "2" },
      });

      expect(useWindowManager.getState().windows).toHaveLength(1);
      expect(useWindowManager.getState().windows[0]).toMatchObject({
        minimized: false,
        sharedAppTarget: { scopeId: target.scopeId, authorityGeneration: 2, shareRevision: "2" },
      });
    });

    it("creates a new window with default dimensions", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const { windows } = useWindowManager.getState();
      expect(windows).toHaveLength(1);
      expect(windows[0].title).toBe("Notes");
      expect(windows[0].path).toBe("apps/notes.html");
      // Default size is viewport-relative: min(1200, max(320, vw*0.6)) x min(900, max(200, vh*0.7))
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      expect(windows[0].width).toBe(Math.round(Math.min(1200, Math.max(320, vw * 0.6))));
      expect(windows[0].height).toBe(Math.round(Math.min(900, Math.max(200, vh * 0.7))));
      expect(windows[0].minimized).toBe(false);
    });

    it("restores and focuses existing window instead of creating duplicate", () => {
      const { openWindow } = useWindowManager.getState();
      openWindow("Notes", "apps/notes.html", 80);
      useWindowManager.getState().minimizeWindow(useWindowManager.getState().windows[0].id);
      expect(useWindowManager.getState().windows[0].minimized).toBe(true);

      openWindow("Notes", "apps/notes.html", 80);
      const { windows } = useWindowManager.getState();
      expect(windows).toHaveLength(1);
      expect(windows[0].minimized).toBe(false);
    });

    it("centers every Desktop window without asymmetric cascade margins", () => {
      const { openWindow } = useWindowManager.getState();
      openWindow("App1", "apps/app1.html", 80);
      openWindow("App2", "apps/app2.html", 80);
      const [w1, w2] = useWindowManager.getState().windows;
      expect(w2.x).toBe(w1.x);
      expect(w2.y).toBe(w1.y);
      expect(w1.x).toBe(Math.round((window.innerWidth - w1.width) / 2));
      expect(w1.y).toBe(Math.max(20, Math.round((window.innerHeight - 38 - 86 - w1.height) / 2)));
    });

    it("places second canvas window to the right of the first", () => {
      useDesktopMode.getState().setMode("canvas");
      const { openWindow } = useWindowManager.getState();
      openWindow("App1", "apps/app1.html", 80);
      openWindow("App2", "apps/app2.html", 80);
      const [w1, w2] = useWindowManager.getState().windows;
      expect(w2.x).toBe(w1.x + w1.width + 24);
      expect(w2.y).toBe(w1.y);
    });

    it("centers a Preview first opened in Canvas on Desktop and preserves Desktop placement on the next switch", () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1500 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
      const manager = useWindowManager.getState();
      const viewport = { width: 1500, height: 900 };
      manager.openWindow("Chat", "__chat__", 0);
      const toCanvas = transitionOsViewLayout(createOsViewLayoutMemory(), "desktop", "canvas",
        useWindowManager.getState().windows, viewport);
      useDesktopMode.getState().setMode("canvas");
      manager.setWindows(toCanvas.windows);
      manager.openWindow("Preview", "__preview-window__", 0);
      const [chat, canvasPreview] = useWindowManager.getState().windows;
      expect(canvasPreview.x).toBeGreaterThan(chat.x + chat.width);

      const toDesktop = transitionOsViewLayout(toCanvas.memory, "canvas", "desktop",
        useWindowManager.getState().windows, viewport);
      const [, desktopPreview] = toDesktop.windows;
      expect(desktopPreview).toMatchObject({ id: canvasPreview.id, x: 300, width: 900, zIndex: canvasPreview.zIndex });

      const movedPreview = { ...desktopPreview, x: 125, y: 75 };
      const backToCanvas = transitionOsViewLayout(toDesktop.memory, "desktop", "canvas", [chat, movedPreview], viewport);
      expect(backToCanvas.windows[1]).toEqual(canvasPreview);
      const restoredDesktop = transitionOsViewLayout(backToCanvas.memory, "canvas", "desktop", backToCanvas.windows, viewport);
      expect(restoredDesktop.windows[1]).toEqual(movedPreview);
    });

    it("fits a previously clipped Preview when restoring it in Desktop", () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1500 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
      const manager = useWindowManager.getState();
      manager.loadLayout([{ title: "Preview", path: "__preview-window__", x: 632, y: 80, width: 900, height: 600, state: "minimized" }]);
      const [preview] = useWindowManager.getState().windows;
      const viewport = { width: 1500, height: 900 };
      const toCanvas = transitionOsViewLayout(createOsViewLayoutMemory(), "desktop", "canvas", [preview], viewport);
      const toDesktop = transitionOsViewLayout(toCanvas.memory, "canvas", "desktop", toCanvas.windows, viewport);
      expect.soft(toDesktop.windows[0]).toMatchObject({ x: 600, y: 80, width: 900, height: 600 });

      manager.restoreAndFocusWindow(preview.id);
      expect.soft(manager.getFocusedWindow()).toMatchObject({ x: 600, y: 80, width: 900, height: 600, minimized: false });

      manager.closeWindow(preview.id);
      manager.loadLayout([{ title: "Preview", path: "__preview-window__", x: 632, y: 80, width: 900, height: 600, state: "closed" }]);
      manager.openWindow("Preview", "__preview-window__", 0);
      expect(manager.getFocusedWindow()).toMatchObject({ x: 600, y: 80, width: 900, height: 600, minimized: false });
    });

    it("fits a fresh terminal inside a narrow desktop work area", () => {
      useDesktopMode.setState({ mode: "desktop" });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });

      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80);

      expect(useWindowManager.getState().windows[0]).toMatchObject({
        x: 20,
        y: 20,
        width: 860,
        height: 436,
      });
    });

    it("assigns incrementing zIndex", () => {
      const { openWindow } = useWindowManager.getState();
      openWindow("App1", "apps/app1.html", 80);
      openWindow("App2", "apps/app2.html", 80);
      const [w1, w2] = useWindowManager.getState().windows;
      expect(w2.zIndex).toBeGreaterThan(w1.zIndex);
    });
  });

  describe("closeWindow", () => {
    it("removes the window and tracks path as closed", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().closeWindow(winId);
      expect(useWindowManager.getState().windows).toHaveLength(0);
      expect(useWindowManager.getState().closedPaths.has("apps/notes.html")).toBe(true);
    });
  });

  describe("minimizeWindow / restoreWindow", () => {
    it("minimizes a window", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().minimizeWindow(winId);
      expect(useWindowManager.getState().windows[0].minimized).toBe(true);
    });

    it("restores a minimized window", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().minimizeWindow(winId);
      useWindowManager.getState().restoreWindow(winId);
      expect(useWindowManager.getState().windows[0].minimized).toBe(false);
    });
  });

  describe("moveWindow", () => {
    it("updates window position", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().moveWindow(winId, 200, 100);
      const win = useWindowManager.getState().windows[0];
      expect(win.x).toBe(200);
      expect(win.y).toBe(100);
    });
  });

  it("keeps a partly offscreen placement when restoring a desktop layout", () => {
    const bounds = { x: -12, y: -8, width: 640, height: 480 };
    useWindowManager.getState().loadLayout([{ path: "apps/notes.html", title: "Notes", state: "open", ...bounds }]);
    expect(useWindowManager.getState().windows[0]).toMatchObject(bounds);
    useWindowManager.getState().reconcileWindowsToViewport();
    expect(useWindowManager.getState().windows[0]).toMatchObject(bounds);
  });

  describe("resizeWindow", () => {
    it("allows a terminal to shrink below its launch size and restores that size", () => {
      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().resizeWindow(winId, 640, 400, { x: 100, y: 80 });
      expect(useWindowManager.getState().windows[0]).toMatchObject({ x: 100, y: 80, width: 640, height: 400 });
      useWindowManager.getState().closeWindow(winId);
      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80);
      expect(useWindowManager.getState().windows[0]).toMatchObject({ width: 640, height: 400 });
    });
    it("updates position and dimensions in one store notification", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const changed = vi.fn();
      const unsubscribe = useWindowManager.subscribe(changed);
      const id = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().resizeWindow(id, 500, 300, { x: 60, y: 40 });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(useWindowManager.getState().windows[0]).toMatchObject({ x: 60, y: 40, width: 500, height: 300 });
      unsubscribe();
    });
    it("updates window dimensions respecting minimums", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().resizeWindow(winId, 100, 50);
      const win = useWindowManager.getState().windows[0];
      expect(win.width).toBe(320); // MIN_WIDTH
      expect(win.height).toBe(200); // MIN_HEIGHT
    });

    it("accepts valid sizes above minimum", () => {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 1000 });
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().resizeWindow(winId, 800, 600);
      const win = useWindowManager.getState().windows[0];
      expect(win.width).toBe(800);
      expect(win.height).toBe(600);
    });
  });

  describe("reconcileWindowsToViewport", () => {
    it("fits open desktop windows after the viewport shrinks", () => {
      useDesktopMode.setState({ mode: "desktop" });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
      useWindowManager.getState().loadLayout([{
        path: "__file-browser__",
        title: "Files",
        x: 500,
        y: 192,
        width: 900,
        height: 650,
        state: "open",
      }]);

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
      useWindowManager.getState().reconcileWindowsToViewport();

      expect(useWindowManager.getState().windows[0]).toMatchObject({
        x: -32,
        y: -16,
        width: 864,
        height: 392,
      });
    });

    it("shrinks below the preferred minimum when the desktop is extremely short", () => {
      useDesktopMode.setState({ mode: "desktop" });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 640 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 250 });
      useWindowManager.getState().loadLayout([{
        path: "__file-browser__",
        title: "Files",
        x: 40,
        y: 40,
        width: 600,
        height: 480,
        state: "open",
      }]);

      useWindowManager.getState().reconcileWindowsToViewport();

      const windowRecord = useWindowManager.getState().windows[0];
      expect(windowRecord).toMatchObject({
        x: 40,
        y: -16,
        width: 600,
        height: 142,
      });
      expect(windowRecord.y + 38 + windowRecord.height).toBeLessThanOrEqual(window.innerHeight - 86);
    });

    it("leaves spatial Canvas windows unchanged", () => {
      useDesktopMode.setState({ mode: "canvas" });
      useWindowManager.setState({
        windows: [{
          id: "canvas-window",
          path: "apps/notes.html",
          title: "Notes",
          x: 1400,
          y: 900,
          width: 800,
          height: 600,
          minimized: false,
          zIndex: 1,
        }],
      });

      useWindowManager.getState().reconcileWindowsToViewport();

      expect(useWindowManager.getState().windows[0]).toMatchObject({
        x: 1400,
        y: 900,
        width: 800,
        height: 600,
      });
    });
  });

  describe("focusWindow", () => {
    it("brings a window to the front with highest zIndex", () => {
      const { openWindow } = useWindowManager.getState();
      openWindow("App1", "apps/app1.html", 80);
      openWindow("App2", "apps/app2.html", 80);
      const w1Id = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().focusWindow(w1Id);
      const [w1, w2] = useWindowManager.getState().windows;
      expect(w1.zIndex).toBeGreaterThan(w2.zIndex);
      expect(useWindowManager.getState().getFocusedWindow()?.id).toBe(w1Id);
    });

    it("compacts focused window z-indexes below the settings layer", () => {
      const terminal: AppWindow = {
        id: "win-terminal",
        title: "Terminal",
        path: "__terminal__",
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        minimized: false,
        zIndex: SHELL_WINDOW_Z_INDEX_MAX,
      };
      const notes: AppWindow = {
        id: "win-notes",
        title: "Notes",
        path: "apps/notes.html",
        x: 40,
        y: 40,
        width: 640,
        height: 480,
        minimized: false,
        zIndex: SHELL_WINDOW_Z_INDEX_MAX - 1,
      };
      useWindowManager.setState({
        windows: [terminal, notes],
        nextZ: SHELL_WINDOW_Z_INDEX_MAX + 1,
      });

      useWindowManager.getState().focusWindow("win-terminal");

      const { windows } = useWindowManager.getState();
      const focused = windows.find((w) => w.id === "win-terminal");
      const highestWindowZ = Math.max(...windows.map((w) => w.zIndex));
      expect(focused?.zIndex).toBe(highestWindowZ);
      expect(highestWindowZ).toBeLessThan(SHELL_Z_INDEX.settings);
    });

    it("clears focused window when clicking the canvas background", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      expect(useWindowManager.getState().getFocusedWindow()).toBeDefined();

      useWindowManager.getState().clearFocus();

      expect(useWindowManager.getState().getFocusedWindow()).toBeUndefined();
    });
  });

  describe("getWindow", () => {
    it("returns window by id", () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      const win = useWindowManager.getState().getWindow(winId);
      expect(win?.title).toBe("Notes");
    });

    it("returns undefined for unknown id", () => {
      expect(useWindowManager.getState().getWindow("nonexistent")).toBeUndefined();
    });
  });

  describe("layout persistence", () => {
    it("saves layout through the revisioned OS-view state after 500ms debounce", async () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      expect(fetchSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/api/os-view-state"),
        expect.objectContaining({ method: "PATCH" }),
      );
    });

    it("persists a stable layout id for an ordinary Terminal window", async () => {
      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80);
      const opened = useWindowManager.getState().windows[0];
      expect(opened.terminalLayoutId).toMatch(/^term-layout_[0-9a-f]{32}$/);

      vi.advanceTimersByTime(500);
      await Promise.resolve();
      const body = JSON.parse(fetchSpy.mock.calls[0][1].body) as {
        patch: { desktop: { windows: LayoutWindow[] } };
      };
      expect(body.patch.desktop.windows[0]?.terminalLayoutId).toBe(opened.terminalLayoutId);
    });

    it("keeps setup terminals separate, ephemeral, and out of desktop persistence", async () => {
      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80);
      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80, {
        terminalPersistence: "ephemeral",
      });

      const ordinary = useWindowManager.getState().windows.find((win) => win.terminalPersistence !== "ephemeral");
      const setup = useWindowManager.getState().windows.find((win) => win.terminalPersistence === "ephemeral");
      expect(ordinary?.path).toBe("__terminal__");
      expect(setup?.path).toBe("__terminal__");
      expect(ordinary?.terminalLayoutId).toMatch(/^term-layout_[0-9a-f]{32}$/);
      expect(setup?.terminalLayoutId).toBeUndefined();

      vi.advanceTimersByTime(500);
      await Promise.resolve();
      const body = JSON.parse(fetchSpy.mock.calls[0][1].body) as {
        patch: { desktop: { windows: LayoutWindow[] } };
      };
      expect(body.patch.desktop.windows.map((win) => win.path)).toEqual(["__terminal__"]);
    });

    it("does not save layout on the pre-VPS billing setup route", () => {
      window.history.pushState(null, "", "/?billing=setup");
      useWindowManager.getState().openWindow("Settings", "__settings__", 80);
      vi.advanceTimersByTime(500);

      expect(fetchSpy).not.toHaveBeenCalled();

      window.history.pushState(null, "", "/");
    });

    it("includes closed paths in layout save", async () => {
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const winId = useWindowManager.getState().windows[0].id;
      useWindowManager.getState().closeWindow(winId);
      fetchSpy.mockClear();
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
      expect(body.patch.apps.some((app: LayoutWindow) => app.path === "apps/notes.html" && app.state === "closed")).toBe(true);
    });

    it("debounces rapid changes into a single save", async () => {
      const { openWindow } = useWindowManager.getState();
      openWindow("App1", "apps/app1.html", 80);
      vi.advanceTimersByTime(200);
      openWindow("App2", "apps/app2.html", 80);
      vi.advanceTimersByTime(200);
      openWindow("App3", "apps/app3.html", 80);
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      // Only the final debounced call should fire
      const putCalls = fetchSpy.mock.calls.filter(
        (c: [string, RequestInit]) => c[1]?.method === "PATCH",
      );
      expect(putCalls).toHaveLength(1);
    });

    it("retries the latest layout after a bounded persistence failure", async () => {
      fetchSpy
        .mockResolvedValueOnce({ ok: false, status: 503 })
        .mockResolvedValueOnce({ ok: true, status: 200 });
      useWindowManager.getState().openWindow("Notes", "apps/notes.html", 80);
      const initial = useWindowManager.getState().windows[0];

      await vi.advanceTimersByTimeAsync(500);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(2_000);

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const retried = JSON.parse(fetchSpy.mock.calls[1][1].body);
      expect(retried.patch.desktop.windows[0]).toMatchObject({ x: initial.x, y: initial.y });
    });
  });

  describe("loadLayout", () => {
    it("preserves a mounted Chat identity when server layout arrives after a recipe launch", () => {
      useWindowManager.getState().openWindow("Chat", "__chat__");
      const launched = useWindowManager.getState().windows[0];
      useWindowManager.getState().loadLayout([{ path: "__chat__", title: "Chat", state: "open", x: 80, y: 60, width: 800, height: 600 }]);
      expect(useWindowManager.getState().windows).toHaveLength(1);
      expect(useWindowManager.getState().windows[0].id).toBe(launched.id);
    });
    it("restores the same Terminal layout id across shell reloads", () => {
      const terminalLayoutId = "term-layout_0123456789abcdef0123456789abcdef";
      useWindowManager.getState().loadLayout([{
        path: "__terminal__",
        title: "Terminal",
        x: 100,
        y: 100,
        width: 1040,
        height: 680,
        state: "open",
        terminalLayoutId,
      }]);

      expect(useWindowManager.getState().windows[0]?.terminalLayoutId).toBe(terminalLayoutId);
    });

    it("restores windows from saved layout", () => {
      const saved: LayoutWindow[] = [
        {
          path: "apps/notes.html",
          title: "Notes",
          x: 100, y: 100, width: 800, height: 600,
          state: "open",
        },
        {
          path: "apps/todo.html",
          title: "Todo",
          x: 200, y: 200, width: 640, height: 480,
          state: "minimized",
        },
        {
          path: "apps/closed.html",
          title: "Closed",
          x: 0, y: 0, width: 640, height: 480,
          state: "closed",
        },
      ];

      useWindowManager.getState().loadLayout(saved);
      const { windows, closedPaths } = useWindowManager.getState();
      expect(windows).toHaveLength(2);
      expect(windows.find((w) => w.path === "apps/notes.html")?.minimized).toBe(false);
      expect(windows.find((w) => w.path === "apps/todo.html")?.minimized).toBe(true);
      expect(closedPaths.has("apps/closed.html")).toBe(true);
    });

    it("preserves user placement of restored wide windows without forcing symmetric margins", () => {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 1000 });
      const width = Math.round(window.innerWidth * 0.9);
      const saved: LayoutWindow[] = [
        {
          path: "__file-browser__",
          title: "Files",
          x: 85,
          y: 80,
          width,
          height: 600,
          state: "open",
        },
      ];

      useWindowManager.getState().loadLayout(saved);

      const [restored] = useWindowManager.getState().windows;
      expect(restored.x).toBe(85);
      expect(restored.width).toBe(width);
      expect(restored.y).toBe(80);
    });

    it("fits restored desktop windows inside the current viewport", () => {
      useDesktopMode.setState({ mode: "desktop" });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
      const saved: LayoutWindow[] = [
        {
          path: "__file-browser__",
          title: "Files",
          x: 1_400,
          y: 900,
          width: 1_200,
          height: 900,
          state: "open",
        },
      ];

      useWindowManager.getState().loadLayout(saved);

      const [restored] = useWindowManager.getState().windows;
      expect(restored).toMatchObject({
        x: -32,
        y: -16,
        width: 964,
        height: 492,
      });
      expect(restored.x + restored.width).toBeLessThanOrEqual(window.innerWidth + 32);
      expect(restored.y + 38 + restored.height).toBeLessThanOrEqual(window.innerHeight - 86);
    });

    it("shrinks a restored terminal below its preferred minimum on narrow desktops", () => {
      useDesktopMode.setState({ mode: "desktop" });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });

      useWindowManager.getState().loadLayout([{
        path: "__terminal__",
        title: "Terminal",
        x: 200,
        y: 160,
        width: 1_040,
        height: 680,
        state: "open",
      }]);

      expect(useWindowManager.getState().windows[0]).toMatchObject({
        x: -32,
        y: -16,
        width: 964,
        height: 492,
      });
    });

    it("keeps a reopened terminal fitted to a narrow desktop", () => {
      useDesktopMode.setState({ mode: "desktop" });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });

      useWindowManager.getState().loadLayout([{
        path: "__terminal__",
        title: "Terminal",
        x: 200,
        y: 160,
        width: 1_040,
        height: 680,
        state: "closed",
      }]);
      useWindowManager.getState().openWindow("Terminal", "__terminal__", 80);

      expect(useWindowManager.getState().windows[0]).toMatchObject({
        x: -32,
        y: -16,
        width: 964,
        height: 492,
      });
    });

    it("does not save immediately while hydrating server layout", () => {
      const saved: LayoutWindow[] = [
        {
          path: "apps/notes.html",
          title: "Notes",
          x: 100, y: 100, width: 800, height: 600,
          state: "open",
        },
      ];

      useWindowManager.getState().loadLayout(saved);
      vi.advanceTimersByTime(500);

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
