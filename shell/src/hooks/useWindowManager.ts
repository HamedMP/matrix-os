import {
  remoteBrowserSurfaceForPath,
  remoteBrowserWindowSize,
  type CollaborativeAppDirectoryItem,
} from "@matrix-os/contracts";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { constrainFloatingWindow } from "@matrix-os/ui";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import {
  TERMINAL_DEFAULT_WINDOW_HEIGHT,
  TERMINAL_DEFAULT_WINDOW_WIDTH,
  TERMINAL_MIN_WINDOW_HEIGHT,
  TERMINAL_MIN_WINDOW_WIDTH,
} from "@/lib/builtin-apps";
import { getGatewayUrl } from "@/lib/gateway";
import { isPreVpsBillingSetupRoute } from "@/lib/pre-vps-shell";
import { SHELL_WINDOW_Z_INDEX_MAX, SHELL_WINDOW_Z_INDEX_START } from "@/lib/shell-layering";
import {
  createTerminalLayoutId,
  type TerminalPersistence,
} from "@/lib/terminal-window-metadata";
import { useDesktopMode } from "@/stores/desktop-mode";
import { desktopWorkArea } from "@/lib/desktop-work-area";
import { fitPreviewToDesktopWorkArea } from "@/lib/os-view-layout-memory";
import { patchWebOsViewState, resetWebOsViewStateClientForTests } from "@/lib/os-view-state-client";

export interface AppWindow {
  id: string;
  title: string;
  path: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  zIndex: number;
  terminalLayoutId?: string;
  terminalPersistence?: TerminalPersistence;
  sharedTerminalScopeId?: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
  /** The current Studio launch target. Persisted layout remains path-based. */
  studioBuiltinRef?: Extract<StudioTabRef, { kind: "builtin" }>;
}

export interface LayoutWindow {
  path: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  state: "open" | "minimized" | "closed";
  terminalLayoutId?: string;
}

export interface AppEntry {
  name: string;
  path: string;
  iconUrl?: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
}

const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const DESKTOP_WINDOW_MARGIN = 20;
const MAX_CLOSED_ENTRIES = 50;
const LAYOUT_SAVE_DEBOUNCE_MS = 500;
const LAYOUT_SAVE_RETRY_MS = 2_000;

function isTerminalWindowPath(path: string): boolean {
  return path === "__terminal__" || path.startsWith("__terminal__:");
}

function getMinimumWindowSize(path: string): { width: number; height: number } {
  return isTerminalWindowPath(path)
    ? { width: TERMINAL_MIN_WINDOW_WIDTH, height: TERMINAL_MIN_WINDOW_HEIGHT }
    : { width: MIN_WIDTH, height: MIN_HEIGHT };
}

export function getEffectiveMinimumWindowSize(path: string): { width: number; height: number } {
  const preferred = getMinimumWindowSize(path);
  const mode = useDesktopMode.getState().mode;
  if (mode === "canvas") return preferred;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const { width: availableWidth, height: availableHeight } = desktopWorkArea(
    { width: vw, height: vh }, mode === "desktop",
  );
  return {
    width: Math.min(preferred.width, availableWidth),
    height: Math.min(preferred.height, availableHeight),
  };
}

interface ClosedLayout {
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  terminalLayoutId?: string;
}

const TERMINAL_LAYOUT_ID_PATTERN = /^term-layout_[0-9a-f]{32}$/;

function terminalLayoutIdForPath(
  path: string,
  persistence: TerminalPersistence | undefined,
  existing?: string,
): string | undefined {
  if (!isTerminalWindowPath(path) || persistence === "ephemeral") return undefined;
  return existing && TERMINAL_LAYOUT_ID_PATTERN.test(existing) ? existing : createTerminalLayoutId();
}

function normalizeRestoredLayout(path: string, layout: ClosedLayout, previous?: ClosedLayout): ClosedLayout {
  const mode = useDesktopMode.getState().mode;
  if (mode === "canvas") return layout;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const workArea = desktopWorkArea({ width: vw, height: vh }, mode === "desktop");
  return {
    ...layout,
    ...constrainFloatingWindow(layout, workArea, getMinimumWindowSize(path), previous, {
      allowBottomOverflow: mode !== "desktop",
    }),
  };
}

interface WindowManagerState {
  windows: AppWindow[];
  nextZ: number;
  closedPaths: Set<string>;
  closedLayouts: Map<string, ClosedLayout>;
  focusedWindowId: string | null;
  /** Per-app last-launched timestamp (ms since epoch). Drives the dock's
      default sort when the user hasn't manually reordered. In-memory only
      for now -- survives navigation but not full reload. */
  appLaunchTimes: Record<string, number>;
  /** Active Web Desktop tab. Other maximized windows stay in the tab strip. */
  fullscreenWindowId: string | null;
  canvasFullscreenWindowId: string | null;
  desktopMaximizedWindowIds: string[];
  desktopHiddenWindowIds: string[];
  desktopRestoreTabId: string | null;
  workspaceScope: string | null;
}

interface WindowOpenOptions {
  terminalPersistence?: TerminalPersistence;
  sharedTerminalScopeId?: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
  studioBuiltinRef?: AppWindow["studioBuiltinRef"];
}

interface WindowManagerActions {
  openWindow: (
    name: string,
    path: string,
    dockXOffset: number,
    options?: WindowOpenOptions,
  ) => void;
  openWindowExclusive: (name: string, path: string, dockXOffset: number, basePath?: string) => void;
  closeWindow: (id: string) => void;
  minimizeWindow: (id: string) => void;
  restoreWindow: (id: string) => void;
  restoreAndFocusWindow: (id: string) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  resizeWindow: (id: string, width: number, height: number, position?: { x: number; y: number }) => void;
  reconcileWindowsToViewport: () => void;
  focusWindow: (id: string) => void;
  clearFocus: () => void;
  getWindow: (id: string) => AppWindow | undefined;
  getFocusedWindow: () => AppWindow | undefined;
  loadLayout: (saved: LayoutWindow[]) => void;
  setWindows: (updater: AppWindow[] | ((prev: AppWindow[]) => AppWindow[])) => void;
  cascadeWindows: (startX: number, startY: number, gap: number) => void;
  toggleFullscreen: (id: string) => void;
  exitFullscreen: () => void;
  toggleShowDesktop: (options?: { revealOnly?: boolean }) => void;
  bindWorkspaceScope: (scope: string) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let layoutPersistenceArmed = false;

function markUserLayoutMutation(): void {
  layoutPersistenceArmed = true;
}

export function resetWindowManagerLayoutPersistenceForTests(): void {
  resetWebOsViewStateClientForTests();
  layoutPersistenceArmed = false;
  clearTimeout(saveTimer);
  saveTimer = undefined;
}

function debouncedSave(
  state: Pick<WindowManagerState, "windows" | "closedPaths" | "closedLayouts">,
  delayMs = LAYOUT_SAVE_DEBOUNCE_MS,
) {
  if (!layoutPersistenceArmed) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (isPreVpsBillingSetupRoute()) return;
    const gatewayUrl = getGatewayUrl();
    const layoutWindows: LayoutWindow[] = state.windows.flatMap((w) => (
      w.terminalPersistence === "ephemeral" || w.sharedAppTarget
        ? []
        : [{
            path: w.path,
            title: w.title,
            x: w.x,
            y: w.y,
            width: w.width,
            height: w.height,
            state: w.minimized ? ("minimized" as const) : ("open" as const),
            ...(w.terminalLayoutId ? { terminalLayoutId: w.terminalLayoutId } : {}),
          }]
    ));

    const layoutPaths = new Set(layoutWindows.map((lw) => lw.path));
    for (const path of state.closedPaths) {
      if (!layoutPaths.has(path)) {
        const closedLayout = state.closedLayouts.get(path);
        layoutWindows.push({
          path,
          title: closedLayout?.title ?? path,
          x: closedLayout?.x ?? 0,
          y: closedLayout?.y ?? 0,
          width: closedLayout?.width ?? 640,
          height: closedLayout?.height ?? 480,
          state: "closed",
          ...(closedLayout?.terminalLayoutId ? { terminalLayoutId: closedLayout.terminalLayoutId } : {}),
        });
      }
    }

    const geometry = layoutWindows.map(({ path, x, y, width, height, terminalLayoutId }) => ({
      path,
      x,
      y,
      width,
      height,
      ...(terminalLayoutId ? { terminalLayoutId } : {}),
    }));
    const mode = useDesktopMode.getState().mode;
    patchWebOsViewState(gatewayUrl, {
      apps: layoutWindows.map(({ path, title, state }) => ({ path, title, state })),
      ...(mode === "canvas"
        ? { canvas: { windows: geometry } }
        : { desktop: { windows: geometry } }),
    }).catch((err: unknown) => {
      if (process.env.NODE_ENV !== "production") {
        console.debug("[window-manager] failed to save layout:", err instanceof Error ? err.message : String(err));
      }
      debouncedSave(useWindowManager.getState(), LAYOUT_SAVE_RETRY_MS);
    });
  }, delayMs);
}

function computeDefaultWindowSize(path: string): { width: number; height: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const mode = useDesktopMode.getState().mode;
  if (remoteBrowserSurfaceForPath(path)) {
    return remoteBrowserWindowSize(desktopWorkArea({ width: vw, height: vh }, mode === "desktop"));
  }
  const preferred = isTerminalWindowPath(path)
    ? { width: TERMINAL_DEFAULT_WINDOW_WIDTH, height: TERMINAL_DEFAULT_WINDOW_HEIGHT }
    : getEffectiveMinimumWindowSize(path);
  const width = Math.round(Math.min(1200, Math.max(preferred.width, vw * 0.6)));
  const height = Math.round(Math.min(900, Math.max(preferred.height, vh * 0.7)));
  if (mode === "canvas") return { width, height };
  const workArea = desktopWorkArea({ width: vw, height: vh }, mode === "desktop");
  return {
    width: Math.min(width, Math.max(1, vw - DESKTOP_WINDOW_MARGIN * 2)),
    height: Math.min(height, Math.max(1, workArea.height - DESKTOP_WINDOW_MARGIN * 2)),
  };
}

// Float every fresh window at the exact center in Desktop mode. The dock
// already exposes every running app, so offsetting later windows only produces
// visibly asymmetric outer margins. Canvas keeps its separate spatial cascade.
function centeredWindowPosition(path: string): { x: number; y: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const workArea = desktopWorkArea({ width: vw, height: vh }, useDesktopMode.getState().mode === "desktop");
  const { width, height } = computeDefaultWindowSize(path);
  return {
    x: Math.max(DESKTOP_WINDOW_MARGIN, Math.round((vw - width) / 2)),
    y: Math.max(
      DESKTOP_WINDOW_MARGIN,
      Math.round((workArea.height - height) / 2),
    ),
  };
}

function fitOpenedPreviewWindow(record: AppWindow): AppWindow {
  if (record.path !== "__preview-window__" || useDesktopMode.getState().mode !== "desktop" || typeof window === "undefined") {
    return record;
  }
  return fitPreviewToDesktopWorkArea(record, { width: window.innerWidth, height: window.innerHeight });
}

function createWindowRecord(
  state: WindowManagerState,
  name: string,
  path: string,
  fallbackX: number,
  fallbackY: number,
  options: WindowOpenOptions = {},
): AppWindow {
  const storedLayout = state.closedLayouts.get(path);
  const saved = storedLayout ? normalizeRestoredLayout(path, storedLayout) : undefined;
  const minSize = getEffectiveMinimumWindowSize(path);
  const { width: defaultWidth, height: defaultHeight } = computeDefaultWindowSize(path);

  const terminalPersistence = isTerminalWindowPath(path)
    ? options.terminalPersistence ?? "durable"
    : undefined;
  return fitOpenedPreviewWindow({
    id: `win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: name,
    path,
    ...normalizeRestoredLayout(path, {
      x: saved?.x ?? fallbackX,
      y: saved?.y ?? fallbackY,
      width: Math.max(saved?.width ?? defaultWidth, minSize.width),
      height: Math.max(saved?.height ?? defaultHeight, minSize.height),
    }),
    minimized: false,
    zIndex: state.nextZ,
    terminalLayoutId: terminalLayoutIdForPath(path, terminalPersistence, saved?.terminalLayoutId),
    ...(terminalPersistence ? { terminalPersistence } : {}),
    ...(options.sharedTerminalScopeId ? { sharedTerminalScopeId: options.sharedTerminalScopeId } : {}),
    ...(options.sharedAppTarget ? { sharedAppTarget: options.sharedAppTarget } : {}),
    ...(options.studioBuiltinRef ? { studioBuiltinRef: options.studioBuiltinRef } : {}),
  });
}

function normalizeWindowZOrder(
  windows: AppWindow[],
  nextZ: number,
): { windows: AppWindow[]; nextZ: number } {
  if (nextZ <= SHELL_WINDOW_Z_INDEX_MAX) {
    return { windows, nextZ };
  }

  const ordered = [...windows].sort((left, right) => left.zIndex - right.zIndex);
  const zById = new Map<string, number>();
  ordered.forEach((windowRecord, index) => {
    zById.set(
      windowRecord.id,
      Math.min(SHELL_WINDOW_Z_INDEX_START + index, SHELL_WINDOW_Z_INDEX_MAX),
    );
  });

  return {
    windows: windows.map((windowRecord) => ({
      ...windowRecord,
      zIndex: zById.get(windowRecord.id) ?? SHELL_WINDOW_Z_INDEX_START,
    })),
    nextZ: Math.min(SHELL_WINDOW_Z_INDEX_START + ordered.length, SHELL_WINDOW_Z_INDEX_MAX),
  };
}

function raiseWindow(state: WindowManagerState, id: string) {
  const { windows, nextZ } = normalizeWindowZOrder(state.windows, state.nextZ);
  return {
    windows: windows.map((w) => w.id === id ? { ...w, zIndex: nextZ } : w),
    nextZ: nextZ + 1,
    focusedWindowId: id,
  };
}

function desktopActivation(state: WindowManagerState, id: string, maximized = state.desktopMaximizedWindowIds.includes(id)) {
  return {
    fullscreenWindowId: maximized ? id : null,
    desktopRestoreTabId: null,
    desktopHiddenWindowIds: state.desktopHiddenWindowIds.filter((hiddenId) => hiddenId !== id),
  };
}

function windowActivation(state: WindowManagerState, windowRecord: AppWindow) {
  if (useDesktopMode.getState().mode === "desktop") return desktopActivation(state, windowRecord.id);
  return { canvasFullscreenWindowId: state.canvasFullscreenWindowId === windowRecord.id ? windowRecord.id : null };
}

function focusedAfterRemoval(state: WindowManagerState, desktopFallbackId: string | null, id: string): string | null {
  if (state.focusedWindowId !== id) return state.focusedWindowId;
  return useDesktopMode.getState().mode === "desktop" ? desktopFallbackId : null;
}

function reconcilePresentation(state: WindowManagerState, windows: AppWindow[]) {
  // These lookups contain at most one entry per live window and are discarded after reconciliation.
  const windowIds = new Set(windows.map((windowRecord) => windowRecord.id));
  const visibleIds = new Set(windows.filter((windowRecord) => !windowRecord.minimized).map((windowRecord) => windowRecord.id));
  const available = (id: string | null) => id !== null && visibleIds.has(id);
  let fullscreenWindowId = state.fullscreenWindowId;
  if (fullscreenWindowId !== null && !available(fullscreenWindowId)) {
    const maximizedIds = new Set(state.desktopMaximizedWindowIds);
    fullscreenWindowId = windows.reduce<AppWindow | undefined>((topmost, windowRecord) => (
      maximizedIds.has(windowRecord.id) && !windowRecord.minimized && (!topmost || windowRecord.zIndex > topmost.zIndex)
        ? windowRecord : topmost
    ), undefined)?.id ?? null;
  }
  return {
    fullscreenWindowId,
    canvasFullscreenWindowId: available(state.canvasFullscreenWindowId) ? state.canvasFullscreenWindowId : null,
    desktopMaximizedWindowIds: state.desktopMaximizedWindowIds.filter((id) => windowIds.has(id)),
    desktopRestoreTabId: available(state.desktopRestoreTabId) ? state.desktopRestoreTabId : null,
    desktopHiddenWindowIds: state.desktopHiddenWindowIds.filter(available),
  };
}

export const useWindowManager = create<WindowManagerState & WindowManagerActions>()(
  subscribeWithSelector((set, get) => ({
    windows: [],
    nextZ: 1,
    closedPaths: new Set<string>(),
    closedLayouts: new Map<string, ClosedLayout>(),
    focusedWindowId: null,
    appLaunchTimes: {},
    fullscreenWindowId: null,
    canvasFullscreenWindowId: null,
    desktopMaximizedWindowIds: [],
    desktopHiddenWindowIds: [],
    desktopRestoreTabId: null,
    workspaceScope: null,

    openWindow: (name, path, dockXOffset, options = {}) => {
      markUserLayoutMutation();
      set((state) => {
        const zState = normalizeWindowZOrder(state.windows, state.nextZ);
        const launchTimes = { ...state.appLaunchTimes, [path]: Date.now() };
        const desiredPersistence = isTerminalWindowPath(path)
          ? options.terminalPersistence ?? "durable"
          : undefined;
        const existing = zState.windows.find((w) => (
          w.path === path
          && (!desiredPersistence || (w.terminalPersistence ?? "durable") === desiredPersistence)
          && w.sharedTerminalScopeId === options.sharedTerminalScopeId
        ));
        if (existing) {
          return {
            windows: zState.windows.map((w) =>
              w.id === existing.id
                ? fitOpenedPreviewWindow({
                    ...w,
                    minimized: false,
                    zIndex: zState.nextZ,
                    ...(options.sharedAppTarget ? { sharedAppTarget: options.sharedAppTarget } : {}),
                    ...(options.studioBuiltinRef ? { studioBuiltinRef: options.studioBuiltinRef } : {}),
                  })
                : w,
            ),
            nextZ: zState.nextZ + 1,
            focusedWindowId: existing.id,
            ...windowActivation(state, existing),
            appLaunchTimes: launchTimes,
          };
        }

        // Position the new window. Canvas pans to the window after it opens, so
        // a spatial cascade to the right of the rightmost window is fine there.
        // Desktop windows float in place, so center them on the viewport
        // instead of marching off to the right of the last one.
        const visible = zState.windows.filter((w) => !w.minimized);
        let fallbackX: number;
        let fallbackY: number;
        if (useDesktopMode.getState().mode === "canvas") {
          fallbackX = dockXOffset + 20;
          fallbackY = 20;
          if (visible.length > 0) {
            const rightmost = visible.reduce((best, w) =>
              (w.x + w.width) > (best.x + best.width) ? w : best,
            );
            fallbackX = rightmost.x + rightmost.width + 24;
            fallbackY = rightmost.y;
          }
        } else {
          const pos = centeredWindowPosition(path);
          fallbackX = pos.x;
          fallbackY = pos.y;
        }

        const nextWindow = createWindowRecord(
          { ...state, windows: zState.windows, nextZ: zState.nextZ },
          name,
          path,
          fallbackX,
          fallbackY,
          options,
        );
        return {
          windows: [...zState.windows, nextWindow],
          nextZ: zState.nextZ + 1,
          focusedWindowId: nextWindow.id,
          ...windowActivation(state, nextWindow),
          appLaunchTimes: launchTimes,
        };
      });
    },

    openWindowExclusive: (name, path, dockXOffset, basePath) => {
      markUserLayoutMutation();
      set((state) => {
        const zState = normalizeWindowZOrder(state.windows, state.nextZ);
        const keepPath = basePath ?? path;
        const isSameApp = (w: AppWindow) =>
          w.path === keepPath || w.path.startsWith(keepPath + ":");
        const withMinimized = zState.windows.map((w) =>
          !isSameApp(w) && !w.minimized ? { ...w, minimized: true } : w,
        );

        const existing = withMinimized.find((w) => w.path === path);
        if (existing) {
          const windows = withMinimized.map((w) =>
            w.path === path ? { ...w, minimized: false, zIndex: zState.nextZ } : w,
          );
          const presentation = reconcilePresentation(state, windows);
          return {
            windows,
            ...presentation,
            ...windowActivation({ ...state, ...presentation }, existing),
            nextZ: zState.nextZ + 1,
            focusedWindowId: existing.id,
          };
        }

        const exclusivePos = useDesktopMode.getState().mode === "canvas"
          ? { x: dockXOffset + 20, y: 48 }
          : centeredWindowPosition(path);
        const nextWindow = createWindowRecord(
          { ...state, windows: zState.windows, nextZ: zState.nextZ },
          name,
          path,
          exclusivePos.x,
          exclusivePos.y,
        );
        const windows = [...withMinimized, nextWindow];
        const presentation = reconcilePresentation(state, windows);
        return {
          windows,
          ...presentation,
          ...windowActivation({ ...state, ...presentation }, nextWindow),
          nextZ: zState.nextZ + 1,
          focusedWindowId: nextWindow.id,
        };
      });
    },

    closeWindow: (id) => {
      markUserLayoutMutation();
      set((state) => {
        const win = state.windows.find((w) => w.id === id);
        const newClosed = new Set(state.closedPaths);
        const newLayouts = new Map(state.closedLayouts);
        if (win && win.terminalPersistence !== "ephemeral" && !win.sharedAppTarget) {
          newClosed.add(win.path);
          newLayouts.set(win.path, {
            title: win.title,
            x: win.x,
            y: win.y,
            width: win.width,
            height: win.height,
            ...(win.terminalLayoutId ? { terminalLayoutId: win.terminalLayoutId } : {}),
          });
        }
        // Evict oldest entries if over cap
        while (newClosed.size > MAX_CLOSED_ENTRIES) {
          const oldest = newClosed.values().next().value!;
          newClosed.delete(oldest);
          newLayouts.delete(oldest);
        }
        const windows = state.windows.filter((w) => w.id !== id);
        const presentation = reconcilePresentation(state, windows);
        return {
          windows,
          ...presentation,
          closedPaths: newClosed,
          closedLayouts: newLayouts,
          focusedWindowId: focusedAfterRemoval(state, presentation.fullscreenWindowId, id),
        };
      });
    },

    minimizeWindow: (id) => {
      markUserLayoutMutation();
      set((state) => {
        const windows = state.windows.map((w) => w.id === id ? { ...w, minimized: true } : w);
        const presentation = reconcilePresentation(state, windows);
        return {
          windows,
          ...presentation,
          focusedWindowId: focusedAfterRemoval(state, presentation.fullscreenWindowId, id),
        };
      });
    },

    restoreWindow: (id) => {
      markUserLayoutMutation();
      set((state) => ({
        windows: state.windows.map((w) =>
          w.id === id ? { ...w, minimized: false } : w,
        ),
      }));
    },

    restoreAndFocusWindow: (id) => {
      markUserLayoutMutation();
      set((state) => {
        const windowRecord = state.windows.find((w) => w.id === id);
        if (!windowRecord) return state;
        const zState = normalizeWindowZOrder(state.windows, state.nextZ);
        return {
          windows: zState.windows.map((w) =>
            w.id === id ? fitOpenedPreviewWindow({ ...w, minimized: false, zIndex: zState.nextZ }) : w,
          ),
          nextZ: zState.nextZ + 1,
          focusedWindowId: id,
          ...windowActivation(state, windowRecord),
        };
      });
    },

    moveWindow: (id, x, y) => {
      markUserLayoutMutation();
      set((state) => ({
        windows: state.windows.map((w) =>
          w.id === id ? { ...w, ...normalizeRestoredLayout(w.path, { ...w, x, y }) } : w,
        ),
      }));
    },

    resizeWindow: (id, width, height, position) => {
      markUserLayoutMutation();
      set((state) => ({
        windows: state.windows.map((w) => {
          if (w.id !== id) return w;
          const minSize = getEffectiveMinimumWindowSize(w.path);
          return {
            ...w,
            ...normalizeRestoredLayout(w.path, {
              ...w,
              ...(position ? { x: position.x, y: position.y } : {}),
              width: Math.max(minSize.width, width),
              height: Math.max(minSize.height, height),
            }, w),
          };
        }),
      }));
    },

    reconcileWindowsToViewport: () => {
      if (useDesktopMode.getState().mode === "canvas") return;
      const currentWindows = get().windows;
      let changed = false;
      const windows = currentWindows.map((windowRecord) => {
        const normalized = normalizeRestoredLayout(windowRecord.path, windowRecord);
        if (
          normalized.x === windowRecord.x
          && normalized.y === windowRecord.y
          && normalized.width === windowRecord.width
          && normalized.height === windowRecord.height
        ) {
          return windowRecord;
        }
        changed = true;
        return { ...windowRecord, ...normalized };
      });
      if (!changed) return;
      markUserLayoutMutation();
      set({ windows });
    },

    focusWindow: (id) => {
      markUserLayoutMutation();
      set((state) => {
        const windowRecord = state.windows.find((w) => w.id === id);
        if (!windowRecord) return state;
        return {
          ...raiseWindow(state, id),
          ...(useDesktopMode.getState().mode === "desktop" && !windowRecord.minimized
            ? desktopActivation(state, id)
            : {}),
        };
      });
    },

    clearFocus: () => {
      markUserLayoutMutation();
      set({ focusedWindowId: null });
    },

    getWindow: (id) => {
      return get().windows.find((w) => w.id === id);
    },

    getFocusedWindow: () => {
      const state = get();
      const desktop = useDesktopMode.getState().mode === "desktop";
      const fullscreenId = desktop ? state.fullscreenWindowId : state.canvasFullscreenWindowId;
      const id = fullscreenId ?? state.focusedWindowId;
      if (desktop && id !== null && (state.desktopHiddenWindowIds.includes(id)
        || (state.desktopMaximizedWindowIds.includes(id) && fullscreenId !== id))) return undefined;
      return state.windows.find((w) => w.id === id && !w.minimized);
    },

    loadLayout: (saved) => {
      set((state) => {
        const newWindows: AppWindow[] = [];
        const newClosed = new Set(state.closedPaths);
        const newLayouts = new Map(state.closedLayouts);
        let z = state.nextZ;

        for (const s of saved) {
          const restored = normalizeRestoredLayout(s.path, s);
          if (s.state === "closed") {
            newClosed.add(s.path);
            newLayouts.set(s.path, {
              title: s.title,
              x: restored.x,
              y: restored.y,
              width: restored.width,
              height: restored.height,
              ...(s.terminalLayoutId ? { terminalLayoutId: s.terminalLayoutId } : {}),
            });
            continue;
          }
          newWindows.push({
            // Bootstrap may settle after a launch link has already mounted Chat.
            // Keep mounted state (including a consumed recipe draft) across hydration.
            id: state.windows.find((window) => (
              window.path === s.path && window.terminalPersistence !== "ephemeral"
            ))?.id
              ?? `win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            title: s.title,
            path: s.path,
            x: restored.x,
            y: restored.y,
            width: restored.width,
            height: restored.height,
            minimized: s.state === "minimized",
            zIndex: z++,
            terminalLayoutId: terminalLayoutIdForPath(s.path, "durable", s.terminalLayoutId),
            ...(isTerminalWindowPath(s.path) ? { terminalPersistence: "durable" as const } : {}),
          });
        }

        const windows = [
          ...state.windows.filter((w) => (
            w.terminalPersistence === "ephemeral" || !saved.some((s) => s.path === w.path)
          )),
          ...newWindows,
        ];
        const visibleFocused = windows
          .filter((w) => !w.minimized)
          .reduce<AppWindow | null>((best, w) => !best || w.zIndex > best.zIndex ? w : best, null);

        return {
          windows,
          ...reconcilePresentation(state, windows),
          nextZ: z,
          closedPaths: newClosed,
          closedLayouts: newLayouts,
          focusedWindowId: visibleFocused?.id ?? null,
        };
      });
    },

    setWindows: (updater) => {
      markUserLayoutMutation();
      set((state) => {
        const windows = typeof updater === "function" ? updater(state.windows) : updater;
        const focusedWindow = state.focusedWindowId
          ? windows.find((w) => w.id === state.focusedWindowId && !w.minimized)
          : null;
        return {
          windows,
          ...reconcilePresentation(state, windows),
          focusedWindowId: focusedWindow ? state.focusedWindowId : null,
        };
      });
    },

    cascadeWindows: (startX, startY, gap) => {
      markUserLayoutMutation();
      set((state) => ({
        windows: state.windows.map((w, i) => ({
          ...w,
          x: startX + i * gap,
          y: startY + i * gap,
        })),
      }));
    },

    toggleFullscreen: (id) => {
      set((state) => {
        if (!state.windows.some((w) => w.id === id && !w.minimized)) return state;
        if (useDesktopMode.getState().mode === "canvas") {
          if (state.canvasFullscreenWindowId === id) {
            return { ...raiseWindow(state, id), canvasFullscreenWindowId: null };
          }
          return { canvasFullscreenWindowId: id, focusedWindowId: id };
        }
        const desktopMaximized = !(state.desktopMaximizedWindowIds.includes(id) || state.fullscreenWindowId === id);
        return {
          ...raiseWindow(state, id),
          ...desktopActivation(state, id, desktopMaximized),
          desktopMaximizedWindowIds: desktopMaximized
            ? [...state.desktopMaximizedWindowIds, id]
            : state.desktopMaximizedWindowIds.filter((tabId) => tabId !== id),
        };
      });
    },

    exitFullscreen: () => {
      const state = get();
      const id = useDesktopMode.getState().mode === "canvas" ? state.canvasFullscreenWindowId : state.fullscreenWindowId;
      if (id) state.toggleFullscreen(id);
    },

    toggleShowDesktop: ({ revealOnly = false } = {}) => set((state) => {
      if (!revealOnly && (state.desktopHiddenWindowIds.length > 0 || state.desktopRestoreTabId !== null)) {
        return {
          fullscreenWindowId: state.desktopRestoreTabId,
          ...(state.desktopRestoreTabId ? { focusedWindowId: state.desktopRestoreTabId } : {}),
          desktopHiddenWindowIds: [],
          desktopRestoreTabId: null,
        };
      }
      const maximizedIds = new Set(state.desktopMaximizedWindowIds);
      return {
        fullscreenWindowId: null,
        desktopRestoreTabId: state.fullscreenWindowId ?? state.desktopRestoreTabId,
        desktopHiddenWindowIds: state.windows
          .filter((w) => !w.minimized && !maximizedIds.has(w.id) && w.id !== state.fullscreenWindowId)
          .map((w) => w.id),
      };
    }),

    bindWorkspaceScope: (scope) => set((state) => {
      if (state.workspaceScope === scope) return state;
      if (state.workspaceScope === null) return { workspaceScope: scope };
      return {
        workspaceScope: scope,
        fullscreenWindowId: null,
        canvasFullscreenWindowId: null,
        desktopMaximizedWindowIds: [],
        desktopHiddenWindowIds: [],
        desktopRestoreTabId: null,
      };
    }),
  })),
);

// Auto-save layout on window/closedPaths changes
useWindowManager.subscribe(
  (state) => ({
    windows: state.windows,
    closedPaths: state.closedPaths,
    closedLayouts: state.closedLayouts,
  }),
  (current) => {
    debouncedSave(current);
  },
  {
    equalityFn: (a, b) => (
      a.windows === b.windows
      && a.closedPaths === b.closedPaths
      && a.closedLayouts === b.closedLayouts
    ),
  },
);
