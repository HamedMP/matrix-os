"use client";

import { createCatalogAppPathResolver } from "@/lib/app-catalog-launch";

import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { AppEntry, AppWindow } from "@/hooks/useWindowManager";
import { useWebDesktopTidy } from "./use-web-desktop-tidy";
import { useDesktopConfigStore, type DesktopIconPlacement } from "@/stores/desktop-config";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { buildWebDesktopIconApps, webGalleryLauncherIconUrl } from "@/lib/web-desktop-app-launch";
import {
  DEFAULT_OS_VIEW_DESKTOP_APP_PATHS,
  createDefaultOsViewDesktopIcons,
  desktopIconsOutsideFolders,
  fitOsViewDesktopIconsToViewport,
  snapOsViewDesktopIcon,
  normalizeOsViewDesktopAppPath,
  osViewIconUrlForApp,
  osViewFixedAppAppearanceForPath,
} from "@matrix-os/contracts";
import {
  Blocks,
  BrushIcon,
  Code2,
  FilePenLine,
  FileText,
  FolderTree,
  Globe2,
  LayoutGrid,
  MessageCircle,
  Settings as SettingsGlyph,
  SquareTerminal,
  type LucideIcon,
} from "@/lib/hugeicons";
import { useIconWithFallback } from "@/hooks/useIconWithFallback";
import { getGatewayUrl } from "@/lib/gateway";
import { WebDesktopHeader } from "./WebDesktopHeader";
import {
  DESKTOP_ICON_TILE_PX,
  DesktopBackgroundContextMenu,
  DesktopContextMenu,
  DesktopFoldersLayer,
  GetInfoDialog,
  NewAppBadge,
  NewAppToast,
  moveToFolderMenuItems,
  useNewAppArrivals,
  useDesktopFolders,
  type DesktopFolderAppRenderer,
  RenameDialog,
  buildAppMenuItems,
  moveAppReferencesPatch,
  openContextMenuFromKeyboard,
  renamedAppPath,
  type DesktopItemInfo,
  type DesktopMenuItem,
} from "@matrix-os/ui/desktop";
import { useWebDesktopExtras } from "./use-web-desktop-extras";
import type { WebDesktopSettingsSection } from "./WebDesktopControls";

interface WebDesktopSurfaceProps {
  apps: AppEntry[];
  windows: AppWindow[];
  fullscreenWindowId: string | null;
  desktopMaximizedWindowIds?: readonly string[];
  launcherOpen: boolean;
  onOpenApp: (path: string, name?: string) => void;
  onOpenLauncher: () => void;
  onOpenSettings: (section: WebDesktopSettingsSection) => void;
  headerActions?: ReactNode;
  headerLeadingAction?: ReactNode;
  onActivateWindow: (id: string) => void;
  onCloseWindow: (id: string) => void;
  onShowDesktop: () => void;
  onToggleFullscreen: (id: string) => void;
  children?: ReactNode;
  desktopIcons?: DesktopIconPlacement[];
  onMoveDesktopIcon?: (path: string, x: number, y: number) => void;
  onRemoveDesktopIcon?: (path: string) => void;
  /** Renames a user app; resolves with its (possibly new) slug once the server confirmed, else null. */
  onRenameDesktopApp?: (app: AppEntry, name: string) => Promise<{ newSlug: string } | null>;
  /** D-10 New app: opens the agent with a "build me an app" prompt. */
  onCreateApp?: () => void;
}

/** Only apps under `apps/` have a manifest the gateway can rename. */
function isRenamableApp(app: AppEntry): boolean {
  return app.path.startsWith("apps/") && !app.sharedAppTarget;
}

function appKind(app: AppEntry): string {
  if (app.sharedAppTarget) return "Shared app";
  return app.path.startsWith("__") ? "Built-in app" : "App";
}

interface DesktopIconAppearance {
  color: string;
  iconColor: string;
  icon: LucideIcon;
}

const DEFAULT_APPEARANCE: DesktopIconAppearance = {
  color: "#FFFEFC",
  iconColor: "var(--primary, #434E3F)",
  icon: LayoutGrid,
};

export function desktopAppearanceForApp(app: AppEntry): DesktopIconAppearance {
  const name = app.name.toLowerCase();
  if (name === "browser") {
    return { color: "var(--surface-info-emphasis, #3B85BA)", iconColor: "white", icon: Globe2 };
  }
  if (app.path === "__chat__" || name === "chat" || name === "hermes") {
    return { color: "var(--surface-success-emphasis, #288A5B)", iconColor: "white", icon: MessageCircle };
  }
  if (app.path.startsWith("__terminal__")) {
    return { color: "var(--surface-warning-emphasis, #E0AA52)", iconColor: "white", icon: SquareTerminal };
  }
  if (app.path === "__file-browser__") {
    return { color: "var(--surface-brand-emphasis, #748E59)", iconColor: "white", icon: FolderTree };
  }
  if (app.path === "__editor__") {
    return { color: "#4D7FA8", iconColor: "white", icon: FilePenLine };
  }
  if (app.path === "__vscode__") {
    return { color: "#FFFEFC", iconColor: "#007ACC", icon: Code2 };
  }
  if (app.path === "__plugins__" || name === "plugins") {
    return { color: "#7C6DB4", iconColor: "white", icon: Blocks };
  }
  if (app.path === "__settings__") {
    return { color: "var(--surface-neutral-emphasis, #6B7280)", iconColor: "white", icon: SettingsGlyph };
  }
  if (name === "notes") {
    return { color: "#E3B341", iconColor: "white", icon: FileText };
  }
  if (name === "whiteboard") {
    return { color: "#D46A92", iconColor: "white", icon: BrushIcon };
  }
  return DEFAULT_APPEARANCE;
}

/** An app's Desktop artwork; window headers use it too, so a window shows the icon its Desktop tile has. */
export function DesktopAppIcon({ app, className = "", unframed = false, style }: { app: AppEntry; className?: string; unframed?: boolean; style?: CSSProperties }) {
  const appearance = desktopAppearanceForApp(app);
  const Glyph = appearance.icon;
  const iconUrl = osViewIconUrlForApp(app, getGatewayUrl());
  const { showImage, onError } = useIconWithFallback(iconUrl);
  return (
    <span
      data-desktop-app-icon
      className={`flex items-center justify-center overflow-hidden ${showImage || unframed ? "border-0 shadow-none" : "border border-black/5 shadow-[0_5px_16px_rgba(0,0,0,0.16)]"} ${className}`}
      style={{ background: showImage || unframed ? "transparent" : appearance.color, color: unframed ? "inherit" : appearance.iconColor, ...style }}
    >
      {showImage && iconUrl ? (
        // Gateway-owned app icons can change at runtime and are already
        // versioned by ETag, so Next/Image cannot statically optimize them.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={iconUrl} alt="" className="size-full object-contain" draggable={false} onError={onError} />
      ) : (
        <Glyph className={unframed ? "size-full" : "size-[48%]"} aria-hidden="true" />
      )}
    </span>
  );
}

function DesktopDestination({
  app,
  selected,
  onSelect,
  onOpen,
  placement,
  onMove,
  menuItems,
  tilePx,
  onDragAt,
  badge = false,
}: {
  app: AppEntry;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  placement: DesktopIconPlacement;
  onMove?: (path: string, x: number, y: number) => void;
  menuItems: DesktopMenuItem[];
  tilePx: number;
  /** Where the dragged icon is now (grid coordinates), or null when the drag ends. */
  onDragAt?: (point: { x: number; y: number } | null) => void;
  badge?: boolean;
}) {
  return (
    <DesktopContextMenu items={menuItems} zIndex={SHELL_Z_INDEX.launchpad} label={app.name}>
      <button
        type="button"
        aria-label={app.name}
        title={app.name}
        data-selected={selected || undefined}
        className="group absolute flex w-[76px] touch-none flex-col items-center gap-1.5 rounded-xl px-1 py-1.5 outline-none transition-colors hover:bg-white/10 focus-visible:bg-white/10 data-[selected]:bg-white/15"
        style={{ left: placement.x, top: placement.y + 38 }}
        onClick={onSelect}
        onDoubleClick={onOpen}
        onPointerDown={(event) => {
          if (event.button !== 0 || !onMove) return;
          const target = event.currentTarget;
          // Without capture, a pointer that outruns the icon never delivers its drop.
          target.setPointerCapture?.(event.pointerId);
          const startX = event.clientX;
          const startY = event.clientY;
          const move = (moveEvent: PointerEvent) => {
            target.style.left = `${Math.max(0, placement.x + moveEvent.clientX - startX)}px`;
            target.style.top = `${38 + Math.max(0, placement.y + moveEvent.clientY - startY)}px`;
            onDragAt?.({ x: placement.x + moveEvent.clientX - startX, y: placement.y + moveEvent.clientY - startY });
          };
          const end = () => {
            target.removeEventListener("pointermove", move);
            target.removeEventListener("pointerup", up);
            target.removeEventListener("pointercancel", end);
            // React writes the new position; a drop that changes nothing must not leave the dragged one.
            target.style.left = `${placement.x}px`;
            target.style.top = `${placement.y + 38}px`;
            onDragAt?.(null);
          };
          const up = (upEvent: PointerEvent) => {
            end();
            const dx = upEvent.clientX - startX;
            const dy = upEvent.clientY - startY;
            if (Math.abs(dx) + Math.abs(dy) > 3) onMove(placement.path, Math.max(0, placement.x + dx), Math.max(0, placement.y + dy));
          };
          target.addEventListener("pointermove", move);
          target.addEventListener("pointerup", up);
          target.addEventListener("pointercancel", end);
        }}
        onKeyDown={(event) => {
          if (openContextMenuFromKeyboard(event)) return;
          if (event.key !== "Enter") return;
          event.preventDefault();
          onOpen();
        }}
      >
      <DesktopAppIcon
        app={app}
        className="relative rounded-[14px] transition-transform duration-150 group-hover:-translate-y-0.5"
        style={{ width: tilePx, height: tilePx }}
      />
      {badge ? <NewAppBadge /> : null}
      <span
        className="line-clamp-2 max-w-full break-words text-center text-[12px] leading-4 font-medium text-white"
        style={{ textShadow: "0 1px 2px rgba(0,0,0,.95), 0 0 3px rgba(0,0,0,.8)" }}
      >
        {app.name}
      </span>
      </button>
    </DesktopContextMenu>
  );
}

function TaskbarButton({
  label,
  title,
  children,
  running = false,
  pressed,
  onClick,
}: {
  label: string;
  title: string;
  children: ReactNode;
  running?: boolean;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-0.5">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        title={title}
        onClick={onClick}
        className="group relative flex size-11 items-center justify-center rounded-[13px] text-muted-foreground transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-primary"
      >
        {children}
      </button>
      <span aria-hidden="true" className="flex h-1 items-center justify-center">
        {running ? <span className="size-1 rounded-full bg-primary" /> : null}
      </span>
    </div>
  );
}

/**
 * Browser adapter for the native Desktop composition. The app content and
 * window state remain web-owned; this component owns only the canonical OS
 * presentation: wallpaper plane, desktop icon grid, and centered taskbar.
 */
export function WebDesktopSurface({
  apps,
  windows,
  fullscreenWindowId,
  desktopMaximizedWindowIds = [],
  launcherOpen,
  onOpenApp,
  onOpenLauncher,
  onOpenSettings,
  headerActions,
  headerLeadingAction,
  onActivateWindow,
  onCloseWindow,
  onShowDesktop,
  onToggleFullscreen,
  children,
  desktopIcons,
  onMoveDesktopIcon,
  onRemoveDesktopIcon,
  onRenameDesktopApp,
  onCreateApp,
}: WebDesktopSurfaceProps) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const extras = useWebDesktopExtras();
  const preferencesOn = extras.status === "ready" && extras.state !== null;
  const [info, setInfo] = useState<DesktopItemInfo | null>(null);
  const [renaming, setRenaming] = useState<AppEntry | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window === "undefined" ? 1280 : window.innerWidth,
    height: typeof window === "undefined" ? 594 : Math.max(1, window.innerHeight - 126),
  }));
  const primeDesktopIcons = useDesktopConfigStore((state) => state.primeDesktopIcons);
  const desktopApps = useMemo(
    () => buildWebDesktopIconApps(apps).slice(0, DEFAULT_OS_VIEW_DESKTOP_APP_PATHS.length),
    [apps],
  );
  const defaultPlacements = useMemo<DesktopIconPlacement[]>(createDefaultOsViewDesktopIcons, []);
  useLayoutEffect(() => {
    if (desktopIcons === undefined) primeDesktopIcons(defaultPlacements);
  }, [defaultPlacements, desktopIcons, primeDesktopIcons]);
  useEffect(() => {
    const updateViewport = () => setViewport({
      width: window.innerWidth,
      height: Math.max(1, window.innerHeight - 126),
    });
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);
  const canonicalPlacements = desktopIcons ?? defaultPlacements;
  const folders = useDesktopFolders(extras);
  const arrivals = useNewAppArrivals(extras);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const appForPath = useMemo(() => {
    const resolvePath = createCatalogAppPathResolver(apps);
    return (storedPath: string): AppEntry | null => {
      const path = normalizeOsViewDesktopAppPath(resolvePath(storedPath));
      const app = desktopApps.find((candidate) => (
        normalizeOsViewDesktopAppPath(candidate.path) === path
      )) ?? apps.find((candidate) => normalizeOsViewDesktopAppPath(candidate.path) === path);
      return app ? { ...app, path } : null;
    };
  }, [apps, desktopApps]);
  const placedApps = useMemo(() => {
    // An icon whose app is missing is not drawn, so it takes no slot from a visible one;
    // an app inside a folder is drawn once, in the folder.
    const known = desktopIconsOutsideFolders(canonicalPlacements, folders.folders)
      .filter((placement) => appForPath(placement.path) !== null);
    return fitOsViewDesktopIconsToViewport(known, viewport).flatMap((placement) => {
      const app = appForPath(placement.path);
      return app ? [{ app, placement }] : [];
    });
  }, [appForPath, canonicalPlacements, folders.folders, viewport]);
  const placements = useMemo(() => placedApps.map(({ placement }) => placement), [placedApps]);
  const sortEntries = useMemo(
    () => placedApps.map(({ app, placement }) => ({ path: placement.path, name: app.name, kind: appKind(app) })),
    [placedApps],
  );
  const showIcons = !preferencesOn || extras.state!.desktopExtras.preferences.showIcons;
  const tilePx = DESKTOP_ICON_TILE_PX[preferencesOn ? extras.state!.desktopExtras.preferences.iconSize : "m"];
  // Every launch path (tile, menu Open, folder) goes through here, so opening clears the New badge.
  const openDestination = (app: AppEntry) => {
    // Every open records openedAt (Sort by Date opened, Get info) and clears a New badge.
    if (preferencesOn) arrivals.markOpened(app.path);
    if (app.path === "__settings__") onOpenSettings("agents-providers");
    else if (app.path === "__plugins__") onOpenSettings("integrations");
    else onOpenApp(app.path, app.name);
  };
  const appMenuItems = (app: AppEntry, placement: DesktopIconPlacement) => buildAppMenuItems(app.name, {
    open: () => openDestination(app),
    ...(preferencesOn && onRenameDesktopApp && isRenamableApp(app) ? { rename: () => setRenaming(app) } : {}),
    ...(preferencesOn ? {
      getInfo: () => {
        const meta = extras.state?.desktopExtras.iconMeta[placement.path];
        setInfo({ name: app.name, kind: appKind(app), computer: "This computer", path: app.path, addedAt: meta?.addedAt, openedAt: meta?.openedAt });
      },
    } : {}),
    ...(folders.available ? { moveToFolder: moveToFolderMenuItems(folders, placement.path) } : {}),
    ...(onRemoveDesktopIcon ? { remove: () => onRemoveDesktopIcon(placement.path) } : {}),
  });
  const folderApps: DesktopFolderAppRenderer = {
    name: (path) => appForPath(path)?.name ?? null,
    icon: (path, size) => {
      const app = appForPath(path);
      return app ? <DesktopAppIcon app={app} className="rounded-[22%]" style={{ width: size, height: size }} /> : null;
    },
    open: (path) => {
      const app = appForPath(path);
      if (app) openDestination(app);
    },
  };
  const iconCenter = (point: { x: number; y: number }) => ({ x: point.x + 32, y: point.y + 32 });
  const trackIconDrag = (point: { x: number; y: number } | null) => {
    setDragOverFolderId(point ? folders.folderAt(iconCenter(point))?.folderId ?? null : null);
  };
  const { tidy, notice: tidyNotice } = useWebDesktopTidy(viewport, placements);
  // A full desktop has no free slot: the icon stays where it was dropped.
  const dropIcon = (path: string, x: number, y: number) => {
    const folder = folders.folderAt(iconCenter({ x, y }));
    if (folder) {
      void folders.moveIntoFolder(folder.folderId, path);
      return;
    }
    const folderSlots = folders.folders.map((entry) => ({ path: entry.folderId, x: entry.x, y: entry.y }));
    const slot = snapOsViewDesktopIcon([...placements, ...folderSlots], path, { x, y }, viewport) ?? { x, y };
    const now = placements.find((icon) => icon.path === path);
    if (now && now.x === slot.x && now.y === slot.y) return;
    onMoveDesktopIcon?.(path, slot.x, slot.y);
  };
  const filesApp = apps.find((app) => app.path === "__file-browser__");
  const filesWindow = windows.find((windowRecord) => windowRecord.path === "__file-browser__");
  const otherRunningWindows = windows.filter((windowRecord) => windowRecord.path !== "__file-browser__");
  const renderWindowIcon = (windowRecord: AppWindow, large = false) => {
    const app = apps.find((candidate) => (
      windowRecord.path === candidate.path || windowRecord.path.startsWith(`${candidate.path}:`)
    )) ?? { name: windowRecord.title, path: windowRecord.path };
    return (
      <DesktopAppIcon
        app={app}
        className={large
          ? "size-16 rounded-[20px]"
          : "size-4 rounded-[4px] border-0 shadow-none"}
      />
    );
  };

  // Electron Desktop hides its taskbar and desktop icons while an app is maximized.
  const appMaximized = fullscreenWindowId !== null && windows.some((windowRecord) => windowRecord.id === fullscreenWindowId);
  const surfaceStyle = {
    "--web-desktop-taskbar-bg": "color-mix(in srgb, var(--card) 72%, transparent)",
  } as CSSProperties;

  return (
    <section
      data-web-desktop-shell
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={surfaceStyle}
    >
      {tidyNotice}
      <WebDesktopHeader
        windows={windows}
        fullscreenWindowId={fullscreenWindowId}
        desktopMaximizedWindowIds={desktopMaximizedWindowIds}
        renderWindowIcon={renderWindowIcon}
        onActivateWindow={onActivateWindow}
        onCloseWindow={onCloseWindow}
        onShowDesktop={onShowDesktop}
        onToggleFullscreen={onToggleFullscreen}
        leadingAction={headerLeadingAction}
        rightActions={headerActions}
      />

      {appMaximized ? null : <DesktopBackgroundContextMenu
        extras={extras}
        entries={sortEntries}
        bounds={viewport}
        zIndex={SHELL_Z_INDEX.launchpad}
        handlers={{
          ...(folders.available ? { newFolder: () => folders.createFolderInFreeSlot(viewport) } : {}),
          ...(preferencesOn && onCreateApp ? { newApp: onCreateApp } : {}),
          tidy: () => void tidy(),
          changeBackground: () => onOpenSettings("appearance"),
          ...(preferencesOn ? {
            openInFiles: () => onOpenApp("__file-browser__", "Files"),
            displaySettings: () => onOpenSettings("appearance"),
          } : {}),
        }}
      >
        <nav
          aria-label="Desktop apps"
          className="pointer-events-auto absolute inset-0 overflow-auto"
          style={{ zIndex: SHELL_Z_INDEX.desktopIcons }}
        >
          {showIcons ? placedApps.map(({ app, placement }) => (
            <DesktopDestination
              key={app.path}
              app={app}
              placement={placement}
              onMove={onMoveDesktopIcon ? dropIcon : undefined}
              menuItems={appMenuItems(app, placement)}
              tilePx={tilePx}
              onDragAt={folders.available ? trackIconDrag : undefined}
              badge={arrivals.hasBadge(placement.path)}
              selected={selectedPath === app.path}
              onSelect={() => setSelectedPath(app.path)}
              onOpen={() => openDestination(app)}
            />
          )) : null}
          {showIcons ? (
            <DesktopFoldersLayer
              controller={folders}
              apps={folderApps}
              offsetY={38}
              dragOverFolderId={dragOverFolderId}
              tilePx={tilePx + 4}
              labelStyle={{ color: "#fff", textShadow: "0 1px 2px rgba(0,0,0,.95), 0 0 3px rgba(0,0,0,.8)" }}
              popoverZIndex={SHELL_Z_INDEX.launchpad}
            />
          ) : null}
        </nav>
      </DesktopBackgroundContextMenu>}
      <GetInfoDialog info={info} onClose={() => setInfo(null)} />
      <NewAppToast arrival={arrivals.arrival} onUndo={arrivals.undo} onDismiss={arrivals.dismiss} zIndex={SHELL_Z_INDEX.launchpad} />
      <RenameDialog
        open={renaming !== null}
        currentName={renaming?.name ?? ""}
        onClose={() => setRenaming(null)}
        onRename={async (name) => {
          if (!renaming || !onRenameDesktopApp) return false;
          const renamed = await onRenameDesktopApp(renaming, name);
          if (!renamed) return false;
          // The app's folder moved: its icon, pin and icon record follow, or the icon would vanish.
          const to = renamedAppPath(renaming.path, renamed.newSlug);
          if (to && to !== renaming.path) await extras.update((latest) => moveAppReferencesPatch(latest, renaming.path, to));
          return true;
        }}
      />

      {children ? <div className="pointer-events-auto absolute inset-0">{children}</div> : null}

      {appMaximized ? null : <nav
        aria-label="Running apps"
        className="pointer-events-auto absolute bottom-3 left-1/2 inline-flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-2xl border border-white/15 bg-[var(--web-desktop-taskbar-bg)] px-1.5 pt-1.5 shadow-[0_0_2px_rgba(0,0,0,.05),0_0_40px_rgba(0,0,0,.08)] backdrop-blur-[68px]"
        style={{ zIndex: SHELL_Z_INDEX.taskbar }}
      >
        <TaskbarButton
          label={launcherOpen ? "Close App Launcher" : "Open App Launcher"}
          title="App Launcher"
          pressed={launcherOpen}
          onClick={onOpenLauncher}
        >
          <img src={webGalleryLauncherIconUrl(apps)} alt="" width={44} height={44} className="size-11 object-contain drop-shadow-[0_2px_3px_rgba(0,0,0,0.18)]" draggable={false} />
        </TaskbarButton>

        <TaskbarButton
          label={filesWindow
            ? filesWindow.minimized ? "Restore Files" : "Focus Files"
            : "Open Files"}
          title="Files"
          running={Boolean(filesWindow)}
          onClick={() => {
            if (filesWindow) onActivateWindow(filesWindow.id);
            else if (filesApp) onOpenApp(filesApp.path, filesApp.name);
          }}
        >
          <DesktopAppIcon
            app={filesApp ?? { name: "Files", path: "__file-browser__" }}
            unframed
            className="relative size-11 drop-shadow-[0_2px_3px_rgba(0,0,0,0.18)]"
          />
        </TaskbarButton>

        {otherRunningWindows.length > 0 ? (
          <>
            <span aria-hidden="true" className="mx-0.5 h-12.5 w-px shrink-0 bg-border" />
            <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto px-0.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {otherRunningWindows.map((windowRecord) => {
                const app = apps.find((candidate) => (
                  windowRecord.path === candidate.path || windowRecord.path.startsWith(`${candidate.path}:`)
                )) ?? { name: windowRecord.title, path: windowRecord.path };
                return (
                  <TaskbarButton
                    key={windowRecord.id}
                    label={`${windowRecord.minimized ? "Restore" : "Focus"} ${windowRecord.title}`}
                    title={windowRecord.title}
                    running
                    onClick={() => onActivateWindow(windowRecord.id)}
                  >
                    <DesktopAppIcon
                      app={app}
                      unframed
                      className="relative size-11 drop-shadow-[0_2px_3px_rgba(0,0,0,0.18)]"
                    />
                  </TaskbarButton>
                );
              })}
            </div>
          </>
        ) : null}
      </nav>}
    </section>
  );
}
