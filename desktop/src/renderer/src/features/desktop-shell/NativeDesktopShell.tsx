import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useDesktopSurfaces,
  type DesktopSurfaceBounds,
  type DesktopViewport,
} from "../../stores/desktop-surfaces";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../stores/tabs";
import { EDITOR_WORKSPACE_TAB_SPEC } from "../editor/desktop-editor-store";
import { openChatIndex, openTerminalIndex } from "../mission-control/navigation-roots";
import DesktopIconGrid, { type DesktopDestination } from "./DesktopIconGrid";
import { FIXED_DESKTOP_APPS, type DesktopAppId } from "./desktop-apps";
import { withMatrixStoreApp } from "../store/store-desktop-app";
import { openMatrixStore } from "@matrix-os/ui/store";
import { studioHost } from "@matrix-os/ui/studio";
import { useElectronStoreEnabled } from "../store/use-electron-store-enabled";
import { bundledDesktopIconForPath, desktopTabsWithLiveAppArtwork } from "./bundled-app-icons";
import DesktopSurfaceFrame from "./DesktopSurfaceFrame";
import DesktopTaskbar from "./DesktopTaskbar";
import StudioDock from "./StudioDock";
import { studioDockPinsFrom } from "./studio-dock-pins";
import { useDesktopStudioFlag } from "../../lib/matrix-client";
import { useActiveComputerLabel } from "../files/use-active-computer-label";
import { NATIVE_DESKTOP_LAYOUT } from "../../design/layering";
import DesktopBackground from "./DesktopBackground";
import DesktopLaunchpad from "./DesktopLaunchpad";
import { useUi } from "../../stores/ui";
import { useNativeDesktopMode } from "../../stores/native-desktop-mode";
import DesktopWorkspacePlane from "./DesktopWorkspacePlane";
import DesktopBackgroundMenu from "./DesktopBackgroundMenu";
import { useDesktopIconActions } from "./use-desktop-icon-actions";
import DesktopAppDrawer from "./DesktopAppDrawer";
import { useDesktopAppDrawer } from "../../stores/desktop-app-drawer";
import { useConnection } from "../../stores/connection";
import { useDesktopIcons } from "../../stores/desktop-icons";
import {
  createDefaultOsViewDesktopIcons,
  fitOsViewDesktopIconsToViewport,
  osViewUsesBundledArtworkForLegacyIcon,
  type OsViewDesktopBounds,
} from "@matrix-os/contracts";
import { trackDesktopEvent } from "../../lib/desktop-analytics";
import { appIconUrl, useAppsQuery } from "../apps/apps.api";
import { LayoutGrid } from "@renderer/lib/hugeicons";
import { useCreateAppRequest } from "../../stores/create-app-request";
import {
  createNativeOsViewLayoutMemory,
  transitionNativeOsViewLayout,
} from "./native-os-view-layout-memory";
import { useNativeChatStartup, useNativeStartupNavigation } from "./use-native-chat-startup";
import { useNativeOsViewPersistence } from "./use-native-os-view-persistence";
import { FIXED_APP_ANALYTICS_KINDS } from "./desktop-app-analytics";
import { reconcileNativeProductSurfaces } from "./browser-product-surfaces";
import {
  closeApp,
  focusApp,
  maximizeApp,
  minimizeApp,
  openFilesApp,
  registerDesktopShellEffects,
  toggleAppLauncher,
  toggleShowDesktop,
} from "./app-switching";
import { moveAppWindow } from "./window-tiling";
import {
  buildAppMenuItems,
  moveAppReferencesPatch,
  renamedAppPath,
  DesktopFoldersLayer,
  GetInfoDialog,
  NewAppToast,
  moveToFolderMenuItems,
  useNewAppArrivals,
  RenameDialog,
  useDesktopFolders,
  type DesktopFolderAppRenderer,
  type DesktopItemInfo,
} from "@matrix-os/ui/desktop";
import { desktopIconsOutsideFolders } from "@matrix-os/contracts";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useRendererOverlayLease } from "../../lib/use-renderer-overlay-lease";
import { useNativeDesktopExtras } from "./use-native-desktop-extras";

function currentViewport(): DesktopViewport {
  if (typeof window === "undefined") return { width: 1280, height: 720 };
  return {
    width: Math.max(1, window.innerWidth),
    height: Math.max(
      1,
      window.innerHeight
        - NATIVE_DESKTOP_LAYOUT.taskbarReservedHeight
        - NATIVE_DESKTOP_LAYOUT.tabStripHeight,
    ),
  };
}

export default function NativeDesktopShell({ overlayOpen }: { overlayOpen: boolean }) {
  const tabs = useTabs((state) => state.tabs);
  const activeTabId = useTabs((state) => state.activeTabId);
  const openTab = useTabs((state) => state.openTab);
  const normalizeLegacyTabs = useTabs((state) => state.normalizeLegacyTabs);
  const focusTab = useTabs((state) => state.focusTab);
  const closeTab = useTabs((state) => state.closeTab);
  const surfaces = useDesktopSurfaces((state) => state.surfaces);
  const reconcileTabs = reconcileNativeProductSurfaces;
  const activateSurface = useDesktopSurfaces((state) => state.activateSurface);
  const maximizeToTab = useDesktopSurfaces((state) => state.maximizeToTab);
  const setSurfaceBounds = useDesktopSurfaces((state) => state.setSurfaceBounds);
  const workspaceView = useDesktopSurfaces((state) => state.workspaceView);
  const desktopTransition = useDesktopSurfaces((state) => state.desktopTransition);
  const desktopHiddenSurfaceIds = useDesktopSurfaces((state) => state.desktopHiddenSurfaceIds);
  const finishDesktopTransition = useDesktopSurfaces((state) => state.finishDesktopTransition);
  const launcherOpen = useUi((state) => state.appLauncherOpen);
  const setLauncherOpen = useUi((state) => state.setAppLauncherOpen);
  const desktopMode = useNativeDesktopMode((state) => state.mode);
  const desktopModeHydrated = useNativeDesktopMode((state) => state.hydrated);
  const canvasZoom = useNativeDesktopMode((state) => state.zoom);
  const canvasPanX = useNativeDesktopMode((state) => state.panX);
  const canvasPanY = useNativeDesktopMode((state) => state.panY);
  const setDesktopMode = useNativeDesktopMode((state) => state.setMode);
  const drawerOpen = useDesktopAppDrawer((state) => state.open);
  const setDrawerOpen = useDesktopAppDrawer((state) => state.setOpen);
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const { data: installedApps = [], refetch: refetchInstalledApps, isPending: appsLoading } = useAppsQuery();
  const displayTabs = useMemo(
    () => desktopTabsWithLiveAppArtwork(tabs, installedApps, platformHost, runtimeSlot),
    [tabs, installedApps, platformHost, runtimeSlot],
  );
  const desktopIcons = useDesktopIcons((state) => state.icons);
  const primeDesktopIcons = useDesktopIcons((state) => state.prime);
  const removeDesktopIcon = useDesktopIcons((state) => state.remove);
  const addDesktopIcon = useDesktopIcons((state) => state.add);
  // Mount on first use, then retain the image nodes so reopening can reuse the
  // browser's decoded icon resources instead of issuing another request set.
  const [launcherMounted, setLauncherMounted] = useState(launcherOpen);
  const [viewport, setViewport] = useState(currentViewport);
  const previousDesktopModeRef = useRef(desktopMode);
  const osViewLayoutsRef = useRef(createNativeOsViewLayoutMemory());
  const userId = useConnection((state) => state.userId);
  const authGeneration = useConnection((state) => state.authGeneration);
  const entryKey = [userId, platformHost, runtimeSlot, authGeneration].join("|");
  const { navigationChangedRef, restoringRef } = useNativeStartupNavigation(entryKey);
  const tabIds = useMemo(() => tabs.map((tab) => tab.id), [tabs]);
  const defaultIconLayout = useMemo(
    createDefaultOsViewDesktopIcons,
    [],
  );

  useLayoutEffect(() => {
    primeDesktopIcons(defaultIconLayout);
  }, [defaultIconLayout, primeDesktopIcons]);

  const canonicalDesktopIcons = desktopIcons.length > 0 || useDesktopIcons.getState().loaded
    ? desktopIcons
    : defaultIconLayout;
  const {
    durableState,
    loadSettled,
    surfacesRestored,
    recordCanonicalBounds,
    schedulePersist: scheduleDurablePersist,
  } = useNativeOsViewPersistence({
    api,
    entryKey,
    navigationChangedRef,
    tabs,
    surfaces,
    installedApps,
    mode: desktopMode,
    viewport,
    defaultIconLayout,
  });

  useEffect(() => {
    const resize = () => setViewport(currentViewport());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    if (launcherOpen) setLauncherMounted(true);
  }, [launcherOpen]);

  useEffect(() => {
    if (!launcherOpen || !api) return;
    void refetchInstalledApps();
  }, [api, launcherOpen, refetchInstalledApps]);

  useEffect(() => {
    normalizeLegacyTabs();
  }, [normalizeLegacyTabs]);

  useEffect(() => {
    if (!desktopModeHydrated) return;
    const previousMode = previousDesktopModeRef.current;
    if (previousMode !== desktopMode) {
      const transition = transitionNativeOsViewLayout(
        osViewLayoutsRef.current,
        previousMode,
        desktopMode,
        useDesktopSurfaces.getState().surfaces,
      );
      osViewLayoutsRef.current = transition.memory;
      useDesktopSurfaces.setState({ surfaces: transition.surfaces });
      previousDesktopModeRef.current = desktopMode;
    }
    reconcileTabs(tabIds, viewport, desktopMode !== "canvas");
  }, [desktopMode, desktopModeHydrated, reconcileTabs, tabIds, viewport]);

  useEffect(() => {
    if (!desktopTransition) return;
    const timer = window.setTimeout(() => finishDesktopTransition(), 280);
    return () => window.clearTimeout(timer);
  }, [desktopTransition, finishDesktopTransition]);

  const activeSurface = activeTabId ? surfaces[activeTabId] : undefined;
  const activeSurfaceAvailable = activeSurface !== undefined && activeSurface.mode !== "closed" && activeSurface.mode !== "minimized";
  useEffect(() => {
    if (!activeTabId || !activeSurfaceAvailable) return;
    // Persistence effects can apply minimized/closed state earlier in this commit.
    const current = useDesktopSurfaces.getState().surfaces[activeTabId];
    if (!current || current.mode === "minimized" || current.mode === "closed") return;
    activateSurface(activeTabId);
    // Only react to active identity or a surface appearing. Bounds/z-index
    // updates must not recursively focus the same surface while it is dragged.
  }, [activateSurface, activeSurfaceAvailable, activeTabId]);

  const reconcileAndActivateCurrent = useCallback(() => {
    const state = useTabs.getState();
    reconcileTabs(state.tabs.map((tab) => tab.id), viewport, desktopMode !== "canvas");
    if (state.activeTabId) {
      focusTab(state.activeTabId);
      activateSurface(state.activeTabId);
    }
    scheduleDurablePersist();
  }, [activateSurface, desktopMode, focusTab, reconcileTabs, scheduleDurablePersist, viewport]);

  const openRoot = useCallback((open: () => void) => {
    open();
    reconcileAndActivateCurrent();
  }, [reconcileAndActivateCurrent]);
  // The end of a drag and a keyboard tile both save window bounds through here.
  const applyWindowBounds = useCallback((tabId: string, bounds: DesktopSurfaceBounds) => {
    const tab = useTabs.getState().tabs.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    recordCanonicalBounds(tab, desktopMode, bounds);
    setSurfaceBounds(tabId, bounds, viewport, desktopMode !== "canvas");
    scheduleDurablePersist();
  }, [desktopMode, recordCanonicalBounds, scheduleDurablePersist, setSurfaceBounds, viewport]);
  useEffect(() => registerDesktopShellEffects({
    schedulePersist: () => scheduleDurablePersist(),
    openRoot,
    viewport: () => viewport,
    applyWindowBounds,
  }), [applyWindowBounds, openRoot, scheduleDurablePersist, viewport]);

  const closeApps = useCallback(() => setLauncherOpen(false), [setLauncherOpen]);
  const launchApp = useCallback((tabId: string) => {
    const tabbedWorkspaceOpen = desktopMode === "desktop"
      && workspaceView === "tabs"
      && Object.values(useDesktopSurfaces.getState().surfaces)
      .some((surface) => surface.mode === "tab");
    if (tabbedWorkspaceOpen) {
      reconcileTabs(
        useTabs.getState().tabs.map((tab) => tab.id),
        viewport,
        true,
      );
      maximizeToTab(tabId);
      focusTab(tabId);
    }
    setLauncherOpen(false);
  }, [desktopMode, focusTab, maximizeToTab, reconcileTabs, setLauncherOpen, viewport, workspaceView]);

  useEffect(() => {
    for (const tab of tabs) {
      if (tab.kind === "apps") closeTab(tab.id);
    }
  }, [closeTab, tabs]);

  const storeEnabled = useElectronStoreEnabled();
  const destinations = useMemo<DesktopDestination[]>(() => {
    const fixedApps = withMatrixStoreApp(FIXED_DESKTOP_APPS, storeEnabled).map((app) => {
      if (app.id !== "notes" && app.id !== "whiteboard") return app;
      const installed = installedApps.find((candidate) => candidate.path === app.path);
      return installed?.iconUrl && !osViewUsesBundledArtworkForLegacyIcon({ path: app.path, iconUrl: installed.iconUrl })
        ? { ...app, iconUrl: appIconUrl(platformHost, installed, runtimeSlot) ?? app.iconUrl }
        : app;
    });
    const openers: Record<DesktopAppId, () => void> = {
      work: () => openRoot(openChatIndex),
      terminal: () => openRoot(openTerminalIndex),
      files: () => openRoot(() => openTab(FILES_WORKSPACE_TAB_SPEC)),
      editor: () => openRoot(() => openTab(EDITOR_WORKSPACE_TAB_SPEC)),
      vscode: () => openRoot(() => openTab({
        kind: "vscode",
        title: "VS Code",
        closable: false,
        icon: FIXED_DESKTOP_APPS.find((app) => app.id === "vscode")?.iconUrl,
      })),
      settings: () => openRoot(() => {
        useUi.getState().requestSettingsSection("agents-providers");
        openTab({ kind: "settings", title: "Settings" });
      }),
      plugins: () => openRoot(() => {
        useUi.getState().requestSettingsSection("services");
        openTab({ kind: "settings", title: "Connect Apps" });
      }),
      browser: () => openRoot(() => openTab({ kind: "app", slug: "browser-lab", appIdentity: "matrix-browser", title: "Browser", icon: fixedApps.find(app => app.id === "browser")?.iconUrl })),
      "cloud-desktop": () => openRoot(() => openTab({ kind: "app", slug: "browser-lab", appIdentity: "matrix-cloud-desktop", title: "Cloud desktop", icon: fixedApps.find(app => app.id === "cloud-desktop")?.iconUrl })),
      notes: () => openRoot(() => openTab({ kind: "notes", title: "Notes", icon: fixedApps.find((app) => app.id === "notes")?.iconUrl })),
      whiteboard: () => openRoot(() => openTab({ kind: "app", slug: "whiteboard", title: "Whiteboard", icon: fixedApps.find((app) => app.id === "whiteboard")?.iconUrl })),
      "matrix-store": () => openRoot(() => openMatrixStore(studioHost.host)),
    };
    const fixed = fixedApps.map((app) => ({
      ...app,
      open: () => {
        trackDesktopEvent({ name: "desktop_app_opened", appKind: FIXED_APP_ANALYTICS_KINDS[app.id] });
        openers[app.id]();
      },
    }));
    const fixedPaths = new Set(fixed.map((app) => app.path));
    const generated: DesktopDestination[] = installedApps.flatMap((app) => {
      if (!app.path || fixedPaths.has(app.path)) return [];
      return [{
        id: `installed:${app.slug}`,
        path: app.path,
        kind: "app",
        icon: LayoutGrid,
        iconUrl: appIconUrl(platformHost, app, runtimeSlot) ?? undefined,
        name: app.name,
        color: "var(--bg-surface)",
        open: () => {
          trackDesktopEvent({ name: "desktop_app_opened", appKind: "installed_app" });
          openRoot(() => openTab({ kind: "app", slug: app.slug, title: app.name, icon: appIconUrl(platformHost, app, runtimeSlot) ?? undefined, ...(app.appIdentity ? { appIdentity: app.appIdentity } : {}) }));
        },
      }];
    });
    return [...fixed, ...generated];
  }, [installedApps, openRoot, openTab, platformHost, runtimeSlot, storeEnabled]);
  // The flag through the SDK adapter (`system.describe`, D14); off until known.
  const studioWs9 = useDesktopStudioFlag("studio_v2_ws9");
  const computerLabel = useActiveComputerLabel();
  const studioChrome = useMemo(
    () => (studioWs9 ? { subtitle: computerLabel } : undefined),
    [computerLabel, studioWs9],
  );
  const studioDockPins = useMemo(
    () => (studioWs9 ? studioDockPinsFrom(destinations) : null),
    [destinations, studioWs9],
  );
  // An icon whose app is missing is not drawn, so it takes no slot from a visible one.
  const extras = useNativeDesktopExtras(api, { runtimeSlot, authGeneration });
  const folders = useDesktopFolders(extras);
  const arrivals = useNewAppArrivals(extras);
  // Every launch path (tile, menu Open, folder) clears the New badge.
  const { markOpened } = arrivals;
  // Every open records openedAt (Sort by Date opened, Get info) and clears a New badge.
  const clearBadgeOnOpen = useCallback((path: string) => markOpened(path), [markOpened]);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  // An app in a folder is drawn once, in the folder (D-5). Canvas draws no folders yet, so there every app keeps its icon.
  const foldersShown = desktopMode === "desktop";
  const effectiveDesktopIcons = useMemo(() => {
    const paths = new Set(destinations.map((destination) => destination.path));
    const outside = foldersShown ? desktopIconsOutsideFolders(canonicalDesktopIcons, folders.folders) : canonicalDesktopIcons;
    return fitOsViewDesktopIconsToViewport(outside.filter((icon) => paths.has(icon.path)), viewport);
  }, [canonicalDesktopIcons, destinations, folders.folders, foldersShown, viewport]);

  useNativeChatStartup({
    entryKey, loadSettled, surfacesRestored, modeHydrated: desktopModeHydrated, catalogSettled: !appsLoading,
    durableState, installedApps, destinations, navigationChangedRef, restoringRef,
    openChat: () => openRoot(openChatIndex),
  });

  const openDesktopApp = useCallback((app: (typeof FIXED_DESKTOP_APPS)[number]) => {
    destinations.find((destination) => destination.id === app.id)?.open();
    setLauncherOpen(false);
  }, [destinations, setLauncherOpen]);

  const createApp = useCallback(() => {
    trackDesktopEvent({ name: "desktop_app_creation_started" });
    useCreateAppRequest.getState().requestDraft();
    destinations.find((destination) => destination.id === "work")?.open();
    setLauncherOpen(false);
  }, [destinations, setLauncherOpen]);

  const folderSlots = useMemo(
    () => folders.folders.map((folder) => ({ path: folder.folderId, x: folder.x, y: folder.y })),
    [folders.folders],
  );
  const iconsAndFolders = useMemo(() => [...effectiveDesktopIcons, ...folderSlots], [effectiveDesktopIcons, folderSlots]);
  const { moveIcon: moveIconOnGrid, tidyIcons } = useDesktopIconActions({ api, viewport, shown: iconsAndFolders });
  const moveIcon = useCallback((path: string, x: number, y: number) => {
    const folder = folders.folderAt({ x: x + 32, y: y + 32 });
    if (folder) {
      void folders.moveIntoFolder(folder.folderId, path);
      return;
    }
    moveIconOnGrid(path, x, y);
  }, [folders, moveIconOnGrid]);
  const trackIconDrag = useCallback((point: { x: number; y: number } | null) => {
    setDragOverFolderId(point ? folders.folderAt({ x: point.x + 32, y: point.y + 32 })?.folderId ?? null : null);
  }, [folders]);

  const extrasState = extras.status === "ready" ? extras.state : null;
  const [info, setInfo] = useState<DesktopItemInfo | null>(null);
  const [renaming, setRenaming] = useState<{ slug: string; name: string; path: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [folderOverlay, setFolderOverlay] = useState(false);
  useRendererOverlayLease(menuOpen || folderOverlay || info !== null || renaming !== null);
  const sortEntries = useMemo(() => effectiveDesktopIcons.flatMap((icon) => {
    const destination = destinations.find((candidate) => candidate.path === icon.path);
    return destination ? [{ path: icon.path, name: destination.name, kind: destination.id.startsWith("installed:") ? "App" : "Built-in app" }] : [];
  }), [destinations, effectiveDesktopIcons]);
  const openSettingsSection = useCallback((section: string) => {
    openRoot(() => {
      useUi.getState().requestSettingsSection(section);
      openTab({ kind: "settings", title: "Settings" });
    });
  }, [openRoot, openTab]);
  const renameInstalledApp = useCallback(async (slug: string, name: string, path: string): Promise<boolean> => {
    if (!api) return false;
    try {
      const reply = await api.put<{ newSlug?: unknown }>(`/api/apps/${encodeURIComponent(slug)}/rename`, { name });
      const newSlug = typeof reply?.newSlug === "string" ? reply.newSlug : slug;
      // The app's folder moved: its icon, pin and icon record follow, or the icon would vanish.
      const to = renamedAppPath(path, newSlug);
      if (to && to !== path) await extras.update((latest) => moveAppReferencesPatch(latest, path, to));
      await refetchInstalledApps();
      return true;
    } catch (error: unknown) {
      console.warn("[desktop] App rename failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }, [api, extras, refetchInstalledApps]);

  const removeIcon = useCallback((path: string) => {
    if (api) {
      void removeDesktopIcon(path, api);
      trackDesktopEvent({ name: "desktop_icon_removed" });
    }
  }, [api, removeDesktopIcon]);

  const addIcon = useCallback(async (path: string, bounds?: OsViewDesktopBounds) => {
    if (!api) return "failed" as const;
    return await addDesktopIcon(path, api, bounds ?? viewport);
  }, [addDesktopIcon, api, viewport]);

  const activateFromDrawer = useCallback((tabId: string) => {
    focusApp(tabId);
    setDrawerOpen(false);
  }, [setDrawerOpen]);

  const appMenuItemsFor = useCallback((destination: DesktopDestination) => {
    const installedSlug = destination.id.startsWith("installed:") ? destination.id.slice("installed:".length) : null;
    return buildAppMenuItems(destination.name, {
      open: () => { clearBadgeOnOpen(destination.path); destination.open(); },
      ...(extrasState && installedSlug ? { rename: () => setRenaming({ slug: installedSlug, name: destination.name, path: destination.path }) } : {}),
      ...(extrasState ? {
        getInfo: () => {
          const meta = extrasState.desktopExtras.iconMeta[destination.path];
          setInfo({
            name: destination.name,
            kind: installedSlug ? "App" : "Built-in app",
            computer: "This computer",
            path: destination.path,
            addedAt: meta?.addedAt,
            openedAt: meta?.openedAt,
          });
        },
      } : {}),
      ...(folders.available ? { moveToFolder: moveToFolderMenuItems(folders, destination.path) } : {}),
      remove: () => removeIcon(destination.path),
    });
  }, [clearBadgeOnOpen, extrasState, folders, removeIcon]);
  const folderApps = useMemo<DesktopFolderAppRenderer>(() => ({
    name: (path) => destinations.find((destination) => destination.path === path)?.name ?? null,
    icon: (path, size) => {
      const destination = destinations.find((candidate) => candidate.path === path);
      if (!destination) return null;
      return destination.iconUrl
        ? <img src={destination.iconUrl} alt="" className="object-contain" style={{ width: size, height: size }} draggable={false} />
        : <span className="grid place-items-center rounded-[22%]" style={{ width: size, height: size, background: destination.color ?? "var(--bg-surface)", color: destination.iconColor ?? "var(--accent)" }}><destination.icon size={Math.round(size * 0.55)} aria-hidden="true" /></span>;
    },
    open: (path) => {
      clearBadgeOnOpen(path);
      destinations.find((destination) => destination.path === path)?.open();
    },
  }), [clearBadgeOnOpen, destinations]);
  const desktopPreferences = extrasState?.desktopExtras.preferences;

  const tabWorkspaceActive = desktopMode === "desktop"
    && workspaceView === "tabs"
    && activeSurface?.mode === "tab";

  return (
    <div
      data-native-desktop-shell
      className="absolute inset-x-0 bottom-0 overflow-hidden"
      style={{ top: "var(--titlebar-height)", background: "inherit" }}
    >
      <DesktopBackground />
      <DesktopAppDrawer
        open={drawerOpen}
        tabs={displayTabs}
        surfaces={surfaces}
        onClose={() => setDrawerOpen(false)}
        onActivate={activateFromDrawer}
        onCloseTab={closeApp}
      />
      {desktopModeHydrated ? (
        <>
      {desktopMode === "desktop" && !tabWorkspaceActive && desktopPreferences?.showIcons !== false ? (
        <DesktopIconGrid destinations={destinations} placements={effectiveDesktopIcons} onMove={moveIcon} onRemove={removeIcon} menuItemsFor={appMenuItemsFor} iconSize={desktopPreferences?.iconSize} onDragAt={folders.available ? trackIconDrag : undefined} onMenuOpenChange={setMenuOpen}
          badgeFor={arrivals.hasBadge} onOpened={(path) => { if (arrivals.hasBadge(path)) arrivals.markOpened(path); }}>
          <DesktopFoldersLayer
            controller={folders}
            apps={folderApps}
            dragOverFolderId={dragOverFolderId}
            labelStyle={{ color: "#fff", textShadow: "0 1px 2px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.8)" }}
            popoverZIndex={DESKTOP_Z_INDEX.nativeDesktopLaunchpad}
            onOverlayChange={setFolderOverlay}
          />
        </DesktopIconGrid>
      ) : null}
      <GetInfoDialog info={info} onClose={() => setInfo(null)} />
      <NewAppToast arrival={arrivals.arrival} onUndo={arrivals.undo} onDismiss={arrivals.dismiss} zIndex={DESKTOP_Z_INDEX.nativeDesktopLaunchpad} />
      <RenameDialog
        open={renaming !== null}
        currentName={renaming?.name ?? ""}
        onClose={() => setRenaming(null)}
        onRename={(name) => renaming ? renameInstalledApp(renaming.slug, name, renaming.path) : Promise.resolve(false)}
      />
      <DesktopBackgroundMenu
        onTidy={() => void tidyIcons()}
        extras={desktopMode === "desktop" ? extras : undefined}
        entries={sortEntries}
        bounds={viewport}
        onOpenInFiles={() => openFilesApp()}
        onDisplaySettings={() => openSettingsSection("appearance")}
        onNewFolder={folders.available && foldersShown ? () => folders.createFolderInFreeSlot(viewport) : undefined}
        onNewApp={createApp}
        onMenuOpenChange={setMenuOpen}
      >
        <DesktopWorkspacePlane mode={desktopMode} onBackgroundClick={toggleShowDesktop}>
          {desktopMode === "canvas" ? <DesktopIconGrid destinations={destinations} placements={effectiveDesktopIcons} onMove={moveIcon} onRemove={removeIcon} menuItemsFor={appMenuItemsFor} /> : null}
          {displayTabs.map((tab) => {
          const surface = surfaces[tab.id];
          if (!surface) return null;
          return (
            <DesktopSurfaceFrame
              key={tab.id}
              tab={tab}
              surface={surface}
              active={tab.id === activeTabId}
              tabWorkspaceActive={tabWorkspaceActive}
              overlayOpen={overlayOpen}
              presentation={desktopMode}
              interactionScale={desktopMode === "canvas" ? canvasZoom : 1}
              viewport={viewport}
              workspaceRevision={desktopMode === "canvas" ? `${canvasPanX}:${canvasPanY}:${canvasZoom}` : "desktop"}
              desktopTransition={desktopTransition}
              desktopHiddenSurfaceIds={desktopHiddenSurfaceIds}
              onFocus={() => focusApp(tab.id)}
              onClose={() => closeApp(tab)}
              onMinimize={() => minimizeApp(tab.id)}
              onMaximize={() => maximizeApp(tab.id)}
              onBoundsChange={(bounds) => moveAppWindow(tab.id, bounds)}
              studioChrome={studioChrome}
            />
          );
          })}
        </DesktopWorkspacePlane>
      </DesktopBackgroundMenu>
      {launcherMounted ? (
        <DesktopLaunchpad
          open={launcherOpen}
          onClose={closeApps}
          onLaunchTab={launchApp}
          onCreateApp={createApp}
          onOpenDesktopApp={openDesktopApp}
          onAddToDesktop={addIcon}
          osViewMode={desktopMode}
          onSwitchOsView={setDesktopMode}
        />
      ) : null}
      {!tabWorkspaceActive && studioDockPins ? (
        <StudioDock
          tabs={displayTabs}
          surfaces={surfaces}
          activeTabId={activeTabId}
          leading={studioDockPins.leading}
          trailing={studioDockPins.trailing}
          launcherOpen={launcherOpen}
          onOpenApps={toggleAppLauncher}
          onActivate={focusApp}
        />
      ) : !tabWorkspaceActive ? (
        <DesktopTaskbar
          tabs={displayTabs}
          surfaces={surfaces}
          activeTabId={activeTabId}
          onOpenApps={toggleAppLauncher}
          onOpenFiles={openFilesApp}
          launcherOpen={launcherOpen}
          onActivate={focusApp}
        />
      ) : null}
        </>
      ) : null}
    </div>
  );
}
