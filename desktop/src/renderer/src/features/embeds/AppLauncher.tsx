import { bundledDesktopIconForPath } from "../desktop-shell/bundled-app-icons";
import { SharedAppBadge, SharedAppDirectoryNotice, sharedAppIconUrl, sharedAppTargetName } from "@matrix-os/ui/collaborative-app-sharing";
import { useSharedLauncherApps } from "../collaboration/useSharedLauncherApps";
import { useDesktopOrganizations } from "../collaboration/useDesktopOrganizations";
import {
  LauncherFilterChips, NewAppDot, useOpenCount, effectiveLauncherFilter, launcherFilterChips, launcherFilterHint, matchesLauncherFilter, sharedTileLabel, useSeenSharedApps,
  type LauncherFilter, type ShareOrganization,
} from "@matrix-os/ui/share";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { LayoutGrid, Monitor, Plus, Search } from "@renderer/lib/hugeicons";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, EmptyState } from "../../design/primitives";
import { appIconUrl, useAppsQuery, type MatrixApp } from "../apps/apps.api";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useDesktopStudioGate } from "../studio/use-desktop-studio-flags";
import { StudioLauncherIcon } from "../studio/StudioLauncherIcon";
import { trackDesktopEvent } from "../../lib/desktop-analytics";
import { FIXED_DESKTOP_APPS, type DesktopAppConfig } from "../desktop-shell/desktop-apps";
import { MATRIX_STORE_DESKTOP_APP, openMatrixStoreFromLauncher, withMatrixStoreApp, withoutLegacyGallery } from "../store/store-desktop-app";
import { useElectronStoreEnabled } from "../store/use-electron-store-enabled";
import { useInstallAppFlow } from "../installed-apps/use-install-app-flow";
import { countGridColumns, isLauncherGridKey, launcherGridKeyNavigates, nextLauncherGridIndex } from "./launcher-grid-navigation";
import {
  OS_VIEW_DESTINATION_PATHS,
  OS_VIEW_CREATE_APP_APPEARANCE,
  OS_VIEW_LABELS,
  clampOsViewContextMenuPoint,
  osViewFixedAppAppearanceForPath,
  osViewUsesBundledArtworkForLegacyIcon,
  OS_VIEW_MODES,
  type OsViewMode,
  type OsViewDesktopAddResult,
  type OsViewDesktopBounds,
  isOsViewFixedAppPath,
} from "@matrix-os/contracts";
type LauncherEntry =
  | { type: "create"; key: "__create-app__"; name: "Create app" }
  | { type: "os-view"; key: string; name: string; mode: OsViewMode }
  | { type: "studio-view"; key: "__studio__"; name: "Studio" }
  | { type: "fixed"; key: string; name: string; app: DesktopAppConfig }
  | { type: "shared"; key: string; name: string; target: CollaborativeAppDirectoryItem }
  | { type: "installed"; key: string; name: string; app: MatrixApp };

function AppIcon({ url, name, large = false }: { url: string | null; name: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  const prev = useRef<string | null>(null);
  if (prev.current !== url) {
    prev.current = url;
    if (failed) setFailed(false);
  }
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        className={`${large ? "h-16 w-16" : "h-11 w-11"} object-contain drop-shadow-[0_5px_8px_rgba(0,0,0,0.15)]`}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div
      className={`flex items-center justify-center font-semibold shadow-[var(--shadow-1)] ${large ? "h-16 w-16 rounded-[18px] text-xl" : "h-11 w-11 rounded-xl text-lg"}`}
      style={{ background: "var(--accent-muted)", color: "var(--accent-text)" }}
    >
      {name.charAt(0).toUpperCase()}
    </div>
  );
}

function BundledIcon({ url, fallback }: { url?: string; fallback: ReactNode }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return url && failedUrl !== url
    ? <img src={url} alt="" className="size-full object-contain" draggable={false} onError={() => setFailedUrl(url)} />
    : <>{fallback}</>;
}

function OsViewDestinationIcon({ path }: { path: string }) {
  const artwork = bundledDesktopIconForPath(path);
  const appearance = osViewFixedAppAppearanceForPath(path);
  const Icon = appearance?.icon === "monitor" ? Monitor : LayoutGrid;
  return (
    <span
      data-launchpad-built-in-icon
      className="flex size-16 items-center justify-center rounded-[18px] shadow-[var(--shadow-1)]"
      style={{
        background: artwork ? "transparent" : appearance?.background ?? "#0E3422",
        color: appearance?.foreground ?? "#BED77B",
      }}
    >
      <BundledIcon url={artwork} fallback={<Icon size={32} aria-hidden="true" />} />
    </span>
  );
}

// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- The pre-existing launcher coordinates search, keyboard selection, placement and OS-view destinations; this change only removes a share row. Splitting it belongs in a focused refactor.
export default function AppLauncher({
  presentation = "surface",
  launcherActive = true,
  onLaunch,
  onCreateApp,
  onOpenDesktopApp,
  onAddToDesktop,
  onCloseLauncher,
  osViewMode,
  onSwitchOsView,
}: {
  presentation?: "surface" | "launchpad";
  launcherActive?: boolean;
  onLaunch?: (tabId: string) => void;
  onCreateApp?: () => void;
  onOpenDesktopApp?: (app: DesktopAppConfig) => void;
  onAddToDesktop?: (path: string, bounds?: OsViewDesktopBounds) => Promise<OsViewDesktopAddResult>;
  onCloseLauncher?: () => void;
  osViewMode?: OsViewMode;
  onSwitchOsView?: (mode: OsViewMode) => void;
} = {}) {
  const api = useConnection((s) => s.api);
  const platformHost = useConnection((s) => s.platformHost);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const openTab = useTabs((s) => s.openTab);
  const storeEnabled = useElectronStoreEnabled();
  // The shared gate (one subscription for the renderer), not a new PostHog subscription per launcher.
  const studioAvailable = useDesktopStudioGate((s) => s.shell) === true && presentation === "launchpad";
  const shared = useSharedLauncherApps(launcherActive);
  // Re-read memberships each time the launcher opens so a newly joined org gets its badge and chip.
  const organizationListing = useDesktopOrganizations(useOpenCount(launcherActive));
  const organizations = useMemo<ShareOrganization[]>(() => organizationListing.state === "loaded"
    ? organizationListing.organizations.map(({ organizationId, name, memberCount }) => ({ organizationId, name, memberCount }))
    : [], [organizationListing]);
  const sharedScopeIds = useMemo(() => shared.items.map((item) => item.scopeId), [shared.items]);
  const runtimeApi = useMemo(() => api?.forRuntime(runtimeSlot) ?? null, [api, runtimeSlot]);
  const seen = useSeenSharedApps({ api: runtimeApi, scopeIds: sharedScopeIds, ready: launcherActive && shared.loaded });
  const [chosenFilter, setChosenFilter] = useState<LauncherFilter>("all");
  const {
    data: apps = [],
    isPending,
    isFetching,
    error,
    refetch,
  } = useAppsQuery();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ entry: LauncherEntry; x: number; y: number } | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [placementPending, setPlacementPending] = useState(false);
  const installFlow = useInstallAppFlow();
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const gridId = useId();
  const tileId = (index: number) => `${gridId}-tile-${index}`;

  // Launcher behavior: focus the search immediately like a desktop launcher.
  useEffect(() => {
    if (launcherActive) inputRef.current?.focus();
    else {
      setContextMenu(null);
      setContextError(null);
      setPlacementPending(false);
    }
  }, [launcherActive]);

  useEffect(() => {
    if (presentation !== "launchpad" || !launcherActive) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (contextMenu) {
        setContextMenu(null);
        setContextError(null);
      } else {
        onCloseLauncher?.();
      }
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [contextMenu, launcherActive, onCloseLauncher, presentation]);

  const entries = useMemo<LauncherEntry[]>(() => {
    const shownApps = withoutLegacyGallery(apps, storeEnabled);
    if (presentation !== "launchpad") {
      const installed = shownApps.map((app) => ({ type: "installed" as const, key: `installed:${app.slug}`, name: app.name, app }));
      return storeEnabled ? [{ type: "fixed", key: MATRIX_STORE_DESKTOP_APP.path, name: MATRIX_STORE_DESKTOP_APP.name, app: MATRIX_STORE_DESKTOP_APP }, ...installed] : installed;
    }
    const fixedNames = new Set(FIXED_DESKTOP_APPS.map((app) => app.name.toLowerCase()));
    const destinationMode = osViewMode ? OS_VIEW_MODES.find((mode) => mode !== osViewMode) ?? null : null;
    return [
      { type: "create", key: "__create-app__", name: "Create app" },
      ...(destinationMode ? [{
        type: "os-view" as const,
        key: OS_VIEW_DESTINATION_PATHS[destinationMode],
        name: OS_VIEW_LABELS[destinationMode],
        mode: destinationMode,
      }] : []),
      ...(studioAvailable ? [{ type: "studio-view" as const, key: "__studio__" as const, name: "Studio" as const }] : []),
      ...withMatrixStoreApp(FIXED_DESKTOP_APPS, storeEnabled).map((app) => {
        const installed = apps.find((candidate) => candidate.name.toLowerCase() === app.name.toLowerCase());
        const appearance = osViewFixedAppAppearanceForPath(app.path);
        return {
          type: "fixed" as const,
          key: app.path,
          name: app.name,
          app: installed?.iconUrl && appearance?.iconSource === "app" && !osViewUsesBundledArtworkForLegacyIcon({ path: app.path, iconUrl: installed.iconUrl })
            ? { ...app, iconUrl: appIconUrl(platformHost, installed, runtimeSlot) ?? app.iconUrl }
            : app,
        };
      }),
      ...shownApps
        .filter((app) => !fixedNames.has(app.name.toLowerCase()))
        .map((app) => ({ type: "installed" as const, key: `installed:${app.slug}`, name: app.name, app })),
    ];
  }, [apps, osViewMode, platformHost, presentation, runtimeSlot, storeEnabled, studioAvailable]);

  const allEntries = useMemo<LauncherEntry[]>(() => [...entries, ...shared.items.map((target) => ({
    type: "shared" as const, key: `shared:${target.scopeId}`, name: sharedAppTargetName(target), target,
  }))], [entries, shared.items]);
  const filterEntry = (entry: LauncherEntry) => ({
    organizationId: entry.type === "shared" ? entry.target.organizationId : null,
    mine: entry.type === "installed" && !isOsViewFixedAppPath(entry.app.path ?? ""),
  });
  const chips = launcherFilterChips(allEntries.map(filterEntry), organizations);
  const filter = effectiveLauncherFilter(chosenFilter, chips);
  const organizationFor = (entry: LauncherEntry) => entry.type === "shared" ? organizations.find((item) => item.organizationId === entry.target.organizationId) ?? null : null;
  const q = query.trim().toLowerCase();
  const filtered = allEntries.filter((entry) => matchesLauncherFilter(filterEntry(entry), filter)
    && (!q || entry.name.toLowerCase().includes(q) || (entry.type === "installed" && entry.app.slug.toLowerCase().includes(q))));

  const activeIndex = filtered.length === 0 ? 0 : Math.min(active, filtered.length - 1);
  const contextEntry = contextMenu?.entry;
  // Notes and Whiteboard are fixed launchpad entries backed by a catalog app.
  const contextApp = contextEntry?.type === "installed" ? contextEntry.app
    : contextEntry?.type === "fixed" ? apps.find((app) => contextEntry.app.path.startsWith(`apps/${app.slug}/`)) : null;
  const installAction = contextApp ? installFlow.actionFor({
    slug: contextApp.slug,
    name: contextApp.name,
    ...(contextApp.path ? { path: contextApp.path } : {}),
    iconUrl: appIconUrl(platformHost, contextApp, runtimeSlot),
  }) : null;

  const openInstalled = (app: MatrixApp) => {
    trackDesktopEvent({ name: "desktop_app_opened", appKind: "installed_app" });
    const tabId = openTab({
      kind: "app",
      slug: app.slug,
      title: app.name,
      ...(app.appIdentity ? { appIdentity: app.appIdentity } : {}),
      ...(appIconUrl(platformHost, app, runtimeSlot) ? { icon: appIconUrl(platformHost, app, runtimeSlot)! } : {}),
    });
    onLaunch?.(tabId);
  };

  const open = (entry: LauncherEntry) => {
    if (entry.type === "shared") {
      const tabId = openTab({ kind: "app", slug: entry.target.appId, title: entry.name, sharedAppTarget: entry.target });
      onLaunch?.(tabId);
      seen.markSeen(entry.target.scopeId);
      return;
    }
    if (entry.type === "create") {
      onCreateApp?.();
      return;
    }
    if (entry.type === "os-view") {
      onSwitchOsView?.(entry.mode);
      return;
    }
    if (entry.type === "studio-view") {
      onCloseLauncher?.();
      useStudioShell.getState().setView("studio");
      return;
    }
    if (entry.type === "fixed") {
      if (presentation === "surface" && entry.app === MATRIX_STORE_DESKTOP_APP) return openMatrixStoreFromLauncher();
      onOpenDesktopApp?.(entry.app);
      return;
    }
    openInstalled(entry.app);
  };

  const moveActive = (next: number) => {
    setActive(next);
    gridRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (filtered.length === 0) return;
    if (presentation === "launchpad" && isLauncherGridKey(e.key)) {
      if (!launcherGridKeyNavigates(e.key, e.currentTarget)) return;
      e.preventDefault();
      const offsetTops = Array.from(gridRef.current?.children ?? [], (tile) => (tile as HTMLElement).offsetTop);
      moveActive(nextLauncherGridIndex({ index: activeIndex, count: filtered.length, columns: countGridColumns(offsetTops), key: e.key }));
    } else if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
      e.preventDefault();
      moveActive((activeIndex + 1) % filtered.length);
    } else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) {
      e.preventDefault();
      moveActive((activeIndex - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const entry = filtered[activeIndex];
      if (entry) open(entry);
    }
  };

  const installedNotice = presentation === "launchpad" ? null : error ? (
      <EmptyState
        icon={<LayoutGrid size={26} />}
        headline="Apps unavailable"
        description="Your installed apps could not be loaded. Try again once your computer is reachable."
        action={
          api ? (
            <Button variant="primary" disabled={isFetching} onClick={() => void refetch()}>
              {isFetching ? "Loading..." : "Retry"}
            </Button>
          ) : null
        }
      />
    ) : !isPending && !isFetching && apps.length === 0 ? (
      <EmptyState
        icon={<LayoutGrid size={26} />}
        headline="No apps installed"
        description="Web apps in your Matrix workspace appear here. Ask Chat to create an app to get started."
      />
    ) : isPending && apps.length === 0 ? (
      <EmptyState
        icon={<LayoutGrid size={26} />}
        headline="Loading apps"
        description="Your installed apps will appear here once your computer responds."
      />
    ) : null;

  return (
    <div
      data-app-launcher-presentation={presentation}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onPointerDownCapture={(event) => {
        if (!contextMenu) return;
        const target = event.target;
        if (target instanceof Element && target.closest("[data-launchpad-context-menu]")) return;
        event.stopPropagation();
        setContextMenu(null);
        setContextError(null);
      }}
    >
      <div className={`shrink-0 px-6 pb-3 ${presentation === "launchpad" ? "mx-auto w-full max-w-2xl pt-10" : "pt-6"}`}>
        <div
          data-launchpad-interactive={presentation === "launchpad" || undefined}
          className="prompt-card flex items-center gap-2 rounded-xl border px-3 backdrop-blur-2xl"
          style={{
            background: presentation === "launchpad"
              ? "color-mix(in srgb, var(--bg-surface) 72%, transparent)"
              : "var(--bg-surface)",
          }}
        >
          <Search size={15} style={{ color: "var(--text-tertiary)" }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search apps…"
            aria-label="Search apps"
            aria-controls={filtered.length > 0 ? gridId : undefined}
            aria-activedescendant={filtered.length > 0 ? tileId(activeIndex) : undefined}
            className="h-11 w-full bg-transparent text-md outline-none"
            style={{ color: "var(--text-primary)", boxShadow: "none", borderRadius: 0 }}
          />
        </div>
        {presentation === "launchpad" ? <>
          <div data-launchpad-interactive={presentation === "launchpad" || undefined}>
            <LauncherFilterChips chips={chips} value={filter} className="mt-3" onChange={(next) => { setChosenFilter(next); setActive(0); }} />
          </div>
          <p className="mt-3 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
            {launcherFilterHint(filter, filtered.length, chips, "Open an installed app, or choose Create app to start in Chat.")}
          </p>
        </> : null}
      </div>
      <div className={`flex flex-1 flex-col gap-4 overflow-y-auto px-6 pb-24 ${presentation === "launchpad" ? "mx-auto w-full max-w-6xl" : ""}`}>
        <SharedAppDirectoryNotice directory={shared} />
        {installedNotice}
        {filtered.length === 0 && !installedNotice && !shared.loading ? (
          <p className="px-1 text-sm" style={{ color: "var(--text-tertiary)" }}>No apps match “{query}”.</p>
        ) : (
          <div ref={gridRef} id={gridId} data-testid="desktop-launcher-grid" className={`grid ${presentation === "launchpad" ? "grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-5 gap-y-6" : "grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-3"}`}>
            {filtered.map((entry, i) => {
              const highlighted = i === activeIndex;
              return (
                <button
                  key={entry.key}
                  id={tileId(i)}
                  type="button"
                  aria-label={sharedTileLabel(entry.name, organizationFor(entry), entry.type === "shared" && seen.isNew(entry.target.scopeId))}
                  data-launchpad-interactive={presentation === "launchpad" || undefined}
                  className={`flex flex-col items-center gap-2 rounded-xl transition-colors duration-100 ${presentation === "launchpad" ? "border border-transparent p-3" : "border p-4"}`}
                  style={{
                    background: highlighted
                      ? "color-mix(in srgb, var(--bg-selected) 78%, transparent)"
                      : presentation === "launchpad" ? "transparent" : "var(--bg-surface)",
                    borderColor: highlighted ? "var(--accent)" : presentation === "launchpad" ? "transparent" : "var(--border-subtle)",
                  }}
                  onMouseEnter={() => setActive(i)}
                  onContextMenu={(event) => {
                    if (entry.type === "create" || entry.type === "os-view" || entry.type === "studio-view" || entry.type === "shared") return;
                    if (placementPending) return;
                    event.preventDefault();
                    const point = clampOsViewContextMenuPoint(
                      { x: event.clientX, y: event.clientY },
                      { width: window.innerWidth, height: window.innerHeight },
                    );
                    setContextMenu({ entry, ...point });
                    setContextError(null);
                  }}
                  onClick={() => open(entry)}
                >
                  {entry.type === "shared" ? <span className="relative inline-flex">
                    {/* Platform origin: the trusted core attaches the member's bearer to this request. */}
                    <AppIcon url={sharedAppIconUrl(entry.target, platformHost) ?? null} name={entry.name} large={presentation === "launchpad"} /><SharedAppBadge appName={entry.name} organization={organizationFor(entry)} />
                  </span> : entry.type === "create" ? (
                    <span
                      className="flex size-16 items-center justify-center rounded-[18px] shadow-[var(--shadow-1)]"
                      style={{
                        background: bundledDesktopIconForPath("__create-app__") ? "transparent" : OS_VIEW_CREATE_APP_APPEARANCE.background,
                        color: OS_VIEW_CREATE_APP_APPEARANCE.foreground,
                      }}
                    >
                      <BundledIcon url={bundledDesktopIconForPath("__create-app__")} fallback={<Plus size={40} aria-hidden="true" />} />
                    </span>
                  ) : entry.type === "os-view" ? (
                    <OsViewDestinationIcon path={entry.key} />
                  ) : entry.type === "studio-view" ? (
                    <StudioLauncherIcon />
                  ) : entry.type === "fixed" ? (
                    <span className="flex size-16 items-center justify-center rounded-[18px]" style={{ background: entry.app.iconUrl ? "transparent" : entry.app.color, color: entry.app.iconColor }}>
                      <BundledIcon url={entry.app.iconUrl} fallback={<entry.app.icon size={32} aria-hidden="true" />} />
                    </span>
                  ) : (
                    <AppIcon url={appIconUrl(platformHost, entry.app, runtimeSlot)} name={entry.name} large={presentation === "launchpad"} />
                  )}
                  <span
                    title={entry.name}
                    className="w-full line-clamp-2 break-words text-center text-sm font-medium leading-tight"
                    style={{ color: "var(--text-primary)", textShadow: presentation === "launchpad" ? "0 1px 2px var(--bg-app)" : undefined }}
                  >
                    {entry.type === "shared" && seen.isNew(entry.target.scopeId) ? <NewAppDot /> : null}{entry.name}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {contextMenu && contextMenu.entry.type !== "os-view" && contextMenu.entry.type !== "studio-view" && contextMenu.entry.type !== "shared" && (onAddToDesktop || installAction) ? (
          <div
            role="menu"
            data-launchpad-interactive
            data-launchpad-context-menu
            className="fixed z-50 min-w-48 max-w-64 rounded-xl border bg-[var(--bg-surface)] p-1 shadow-[var(--shadow-3)]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {onAddToDesktop ? <button
              type="button"
              role="menuitem"
              disabled={placementPending}
              aria-busy={placementPending}
              className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--bg-hover)]"
              onClick={async () => {
                if (placementPending) return;
                const entry = contextMenu.entry;
                if (entry.type === "create" || entry.type === "os-view" || entry.type === "studio-view" || entry.type === "shared") return;
                const path = entry.app.path;
                if (!path) {
                  setContextError("Could not add the app. Please try again.");
                  return;
                }
                let result: OsViewDesktopAddResult = "failed";
                setPlacementPending(true);
                try {
                  result = await onAddToDesktop(path, {
                    width: Math.max(1, window.innerWidth),
                    height: Math.max(1, window.innerHeight - 126),
                  });
                } catch (error: unknown) {
                  console.warn("[app-launcher] Desktop placement failed:", error instanceof Error ? error.name : "UnknownError");
                }
                setPlacementPending(false);
                if (result === "added" || result === "already-present") {
                  setContextMenu(null);
                  setContextError(null);
                  onCloseLauncher?.();
                  return;
                }
                setContextError(result === "desktop-full"
                  ? "Desktop is full. Remove an icon and try again."
                  : "Could not add the app. Please try again.");
              }}
            >
              Add {contextMenu.entry.name} to Desktop
            </button> : null}
            {installAction ? (
              <button
                type="button"
                role="menuitem"
                disabled={placementPending}
                className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--bg-hover)]"
                style={installAction.danger ? { color: "var(--danger-text)" } : undefined}
                onClick={() => {
                  setContextMenu(null);
                  setContextError(null);
                  // The sheet outlives the launcher, which stays mounted while hidden.
                  onCloseLauncher?.();
                  installAction.onSelect();
                }}
              >
                {installAction.label}
              </button>
            ) : null}
            {contextError ? <p role="alert" className="max-w-60 px-3 pb-2 text-xs">{contextError}</p> : null}
          </div>
        ) : null}
      </div>
      {installFlow.dialog}
    </div>
  );
}
