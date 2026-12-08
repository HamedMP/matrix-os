"use client";

import { useWebWindowPresentation } from "@/components/desktop/useWebWindowPresentation";
import { useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { appKeys, appsQueryOptions, hydrateAppIconUrls, type ApiAppEntry } from "@/api/apps";
import { useCatalogAppShortcuts } from "@/hooks/useCatalogAppShortcuts";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useSettingsNavigation } from "@/hooks/useSettingsNavigation";
import { useCommandStore } from "@/stores/commands";
import { useBrainCommand } from "@/components/brain/useBrainCommand";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { useVocalStore } from "@/stores/vocal";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { useDesktopConfigStore } from "@/stores/desktop-config";
import { parseDesktopFirstRunStatus, type DesktopFirstRunStatus } from "@/lib/desktop-first-run";
import { MissionControl } from "./MissionControl";
import { DotGrid } from "./DotGrid";
import { Settings } from "./Settings";
import { CanvasRenderer } from "./canvas/CanvasRenderer";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { SettingsIcon } from "@/lib/hugeicons";
import { UserButton } from "./UserButton";
import { ConnectionIndicator } from "./ConnectionIndicator";
import { WindowsTaskbar } from "./taskbar/WindowsTaskbar";
import { XpDesktopIcons } from "./desktop/XpDesktopIcons";
import { useThemeStyle } from "./window/useThemeStyle";
import { OsSessionHost } from "./os-session/OsSessionHost";
import { CanvasToolbar } from "./canvas/CanvasToolbar";
import { VocalPanel } from "./VocalPanel";
import { gatewayAssetUrl, getGatewayUrl } from "@/lib/gateway";
import { RuntimeIdentityBanner } from "./RuntimeIdentityBanner";
import { ShellNotificationStack } from "./ShellNotificationStack";
import { ShellExternalMcpApprovalsPill } from "./ShellExternalMcpApprovalsPill";
import { DesktopOnboardingWidget } from "./onboarding-widget/DesktopOnboardingWidget";
import { useGettingStartedDestination } from "./onboarding/use-getting-started-destination";
import { ShellGetStartedGate } from "./get-started/ShellGetStartedGate";
import { ShellMatrixAgentHost } from "./matrix-agent/ShellMatrixAgentHost";
import { nameToSlug } from "@/lib/utils";
import { iconUrlForSlug } from "@/lib/app-launch";
import { versionedIconUrl } from "@/lib/icon-url";
import { VOICE_HIDDEN, getCodeEditorUrl } from "@/lib/feature-flags";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import {
  showWebDesktop,
  buildWebDesktopLauncherApps,
  buildWebDesktopIconApps,
  webShellIconUrlForApp,
  webGalleryLauncherIconUrl,
  resolveWebDesktopBuiltInLaunch,
} from "@/lib/web-desktop-app-launch";
import { useWebStoreCommands, useWebStoreEnabled, withMatrixStoreEntry } from "@/components/store/use-web-store-launcher";
import {
  createOsViewLayoutMemory,
  transitionOsViewLayout,
} from "@/lib/os-view-layout-memory";
import { useCanvasTransformPersistence } from "@/hooks/useOsViewStatePersistence";
import { isMainSectionApp, applyOrder } from "@/lib/dock-sections";
import { MatrixLoadingScreen } from "./MatrixLoadingScreen";
import {
  enqueueTerminalLaunch,
  type TerminalLaunchAction,
} from "@/lib/terminal-launch";
import { enqueueExistingProviderTerminal } from "@/lib/provider-terminal-session";
import { TerminalAttentionNotifier } from "./terminal/TerminalAttentionNotifier";
import { AgentNotificationHost } from "./agents/AgentNotificationHost";
import { useOpenTerminalSession } from "./terminal/useOpenTerminalSession";
import {
  OPEN_PROVIDER_SETTINGS_EVENT,
  OPEN_PROVIDER_TERMINAL_EVENT,
  providerTerminalSessionFromEvent,
} from "@/lib/canonical-provider-setup";
import {
  loadShellSnapshot,
  type ShellSnapshotScope,
} from "@/lib/shell-snapshot-cache";
import {
  isRetiredBuiltInAppPath,
  normalizeBuiltInAppPath,
} from "@/lib/builtin-apps";
import {
  DESKTOP_GATEWAY_FETCH_TIMEOUT_MS as GATEWAY_FETCH_TIMEOUT_MS,
  findAppByName,
} from "./desktop/desktop-app-routing";
import { AoedeDockButton, DockIcon } from "./desktop/DesktopDockControls";
import { useDesktopBootstrap } from "./desktop/useDesktopBootstrap";
import { useDesktopChatStartup } from "./desktop/useDesktopChatStartup";
import { DesktopWindow, hasActiveWindowInteraction } from "./desktop/DesktopWindow";
import { WebProjectAgentContextNavigation } from "./chat/WebProjectAgentContext";
import { WebDesktopSurface } from "./desktop/WebDesktopSurface";
import { appSlugFromPath } from "@matrix-os/ui/desktop";
import {
  WebDesktopControls,
  type WebDesktopSettingsSection,
} from "./desktop/WebDesktopControls";
import { openShellSupport } from "@/lib/posthog-client";
import { Reorder } from "framer-motion";

const GATEWAY_URL = getGatewayUrl();

interface DesktopProps {
  launchAppPath?: string | null;
  sharedTerminalScopeId?: string | null;
  onOpenCommandPalette?: () => void;
  chat?: import("@/hooks/useChatState").ChatState;
  cacheScope?: ShellSnapshotScope | null;
  sessionId?: string | null;
}

// react-doctor-disable-next-line react-doctor/no-giant-component, react-doctor/prefer-useReducer -- no-giant-component: cohesive root shell component; extraction tracked separately. prefer-useReducer: the state values here (interacting, settingsOpen, minimizingIds, firstRunStatus, vocalMounted, plus mode flags) are independent shell concerns, not one related state machine; collapsing them into a reducer would couple unrelated transitions and obscure behavior in the core shell component
export function Desktop({ launchAppPath, sharedTerminalScopeId, onOpenCommandPalette, chat, cacheScope, sessionId }: DesktopProps) {
  const {
    fullscreenWindowId, desktopMaximizedWindowIds, isDesktopWindowHidden,
  } = useWebWindowPresentation();
  useCanvasTransformPersistence(GATEWAY_URL);
  const windows = useWindowManager((s) => s.windows);
  const wmCloseWindow = useWindowManager((s) => s.closeWindow);
  const wmMinimizeWindow = useWindowManager((s) => s.minimizeWindow);
  const wmRestoreAndFocusWindow = useWindowManager((s) => s.restoreAndFocusWindow);
  const wmOpenWindow = useWindowManager((s) => s.openWindow);
  const wmFocusWindow = useWindowManager((s) => s.focusWindow);
  const wmMoveWindow = useWindowManager((s) => s.moveWindow);
  const wmReconcileWindowsToViewport = useWindowManager((s) => s.reconcileWindowsToViewport);
  const wmGetWindow = useWindowManager((s) => s.getWindow);
  const wmSetWindows = useWindowManager((s) => s.setWindows);
  const wmToggleFullscreen = useWindowManager((s) => s.toggleFullscreen);
  const queryClient = useQueryClient();
  const cachedApps = useMemo(() => {
    const bootstrap = loadShellSnapshot(cacheScope)?.bootstrap;
    return hydrateAppIconUrls(bootstrap?.apps, bootstrap?.icons, gatewayAssetUrl);
  }, [cacheScope]);
  const { data: apiApps = [], refetch: refetchApps } = useQuery({
    ...appsQueryOptions(),
    initialData: cachedApps,
    initialDataUpdatedAt: 0,
  });
  const installedApps = useMemo(
    () => apiApps.map((app) => ({
      name: app.name,
      slug: app.slug,
      ownerPath: app.ownerPath,
      path: normalizeBuiltInAppPath(app.path.replace(/^\/files\//, "")),
      iconUrl: webShellIconUrlForApp({ ...app, path: normalizeBuiltInAppPath(app.path.replace(/^\/files\//, "")) }),
    })),
    [apiApps],
  );
  const apps = useMemo(() => buildWebDesktopIconApps(installedApps), [installedApps]);

  const [interacting, setInteracting] = useState(false);
  const [taskBoardOpen, setTaskBoardOpen] = useState(false);
  const { settingsOpen, settingsDefaultSection, settingsNavigationRequestId, setSettingsOpen, openSettings, toggleSettings } = useSettingsNavigation();
  const [minimizingIds, setMinimizingIds] = useState<Set<string>>(new Set());
  const [firstRunStatus, setFirstRunStatus] = useState<DesktopFirstRunStatus>("checking");
  // Shell hydration always uses the shared Matrix brand surface. Theme-specific
  // OS boot screens are reserved for actual OS-session transitions so this
  // account → journey → Desktop handoff cannot visually swap designs.

  const dock = useDesktopConfigStore((s) => s.dock);
  const { pinnedApps, togglePin, dockOrder, addDesktopIcon } = useCatalogAppShortcuts(apiApps);
  const reorderDockSection = useDesktopConfigStore((s) => s.reorderDockSection);
  const desktopIcons = useDesktopConfigStore((s) => s.desktopIcons);
  const moveDesktopIcon = useDesktopConfigStore((s) => s.moveDesktopIcon);
  const removeDesktopIcon = useDesktopConfigStore((s) => s.removeDesktopIcon);
  const appLaunchTimes = useWindowManager((s) => s.appLaunchTimes);
  const isHorizontal = dock.position === "bottom";
  const tooltipSide: "left" | "right" | "top" = dock.position === "left" ? "right" : dock.position === "right" ? "left" : "top";
  const dockXOffset = dock.position === "left" ? dock.size + 16 : 20;

  const minimizeTimers = useRef<Map<string, ReturnType<typeof setTimeout>> | null>(null);
  if (minimizeTimers.current === null) minimizeTimers.current = new Map();

  useEffect(() => {
    const timers = minimizeTimers.current!;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- intentional one-shot first-run status load on mount; fully guarded with AbortController, a `cancelled` flag, a timeout, and effect cleanup, so a data-fetching library would add no safety here
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    const timeout = window.setTimeout(() => controller.abort(), GATEWAY_FETCH_TIMEOUT_MS);
    void fetch(`${getGatewayUrl()}/api/settings/onboarding-status`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("onboarding status unavailable");
        const nextStatus = parseDesktopFirstRunStatus(await res.json());
        if (!cancelled) {
          setFirstRunStatus(nextStatus);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("[desktop] first-run status check failed:", err);
        }
        if (!cancelled) {
          setFirstRunStatus("ready");
        }
      })
      .finally(() => {
        window.clearTimeout(timeout);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- identity consumed by the command-registration useEffect dependency array (L~1435); a fresh function each render would re-register every command-palette entry on every render
  const animateMinimize = useCallback((id: string) => {
    if (minimizeTimers.current!.has(id)) return;
    setMinimizingIds((prev) => new Set(prev).add(id));
    const timer = setTimeout(() => {
      wmMinimizeWindow(id);
      minimizeTimers.current!.delete(id);
      setMinimizingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, 500);
    minimizeTimers.current!.set(id, timer);
  }, [wmMinimizeWindow]);

  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const resizeRef = useRef<true | null>(null);
  const viewportReconcilePendingRef = useRef(false);

  useEffect(() => {
    let frame: number | null = null;
    const scheduleReconcile = () => {
      viewportReconcilePendingRef.current = true;
      if (dragRef.current || resizeRef.current) return;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        viewportReconcilePendingRef.current = false;
        wmReconcileWindowsToViewport();
      });
    };

    window.addEventListener("resize", scheduleReconcile);
    if (!interacting && viewportReconcilePendingRef.current) scheduleReconcile();
    return () => {
      window.removeEventListener("resize", scheduleReconcile);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [interacting, wmReconcileWindowsToViewport]);

  const generatingRef = useRef<Set<string> | null>(null);
  if (generatingRef.current === null) generatingRef.current = new Set<string>();

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity feeds app-tile regenerate handlers and avoids re-registering commands that close over app actions
  const regenerateIcon = useCallback((slug: string) => {
    generatingRef.current!.add(slug);
    fetch(`${GATEWAY_URL}/api/apps/${slug}/icon`, {
      method: "POST",
      signal: AbortSignal.timeout(GATEWAY_FETCH_TIMEOUT_MS),
    })
      .then((r) => {
        if (!r.ok) {
          r.json()
            .then((d: { error?: string }) => console.warn(`Icon regen failed for "${slug}":`, d.error))
            .catch((err) => console.warn(`[desktop] Failed to parse icon regeneration error for "${slug}":`, err));
          return;
        }
        return r.json().then((data: { iconUrl: string; etag?: string }) => {
          queryClient.setQueryData<ApiAppEntry[]>(appKeys.list(), (current = []) =>
            current.map((app) =>
              (app.slug ?? nameToSlug(app.name)) === slug
                ? { ...app, iconUrl: versionedIconUrl(`${GATEWAY_URL}${data.iconUrl}`, data.etag) }
                : app,
            ),
          );
        });
      })
      .catch((err) => console.warn(`Icon regen request failed for "${slug}":`, err))
      .finally(() => generatingRef.current!.delete(slug));
  }, [queryClient]);

  const renameAppOnServer = (slug: string, newName: string): Promise<{ newSlug: string } | null> => {
    return fetch(`${GATEWAY_URL}/api/apps/${slug}/rename`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName }),
      signal: AbortSignal.timeout(GATEWAY_FETCH_TIMEOUT_MS),
    })
      .then((r) => {
        if (!r.ok) {
          r.json()
            .then((d: { error?: string }) => console.warn(`Rename failed for "${slug}":`, d.error))
            .catch((err) => console.warn(`[desktop] Failed to parse rename error for "${slug}":`, err));
          return null;
        }
        return r.json().then((data: { newSlug?: string }) => {
          if (data.newSlug) {
            const oldSlug = slug;
            const ns = data.newSlug;
            // Update open windows
            wmSetWindows((prev) =>
              prev.map((w) => {
                const wSlug = w.path.replace("apps/", "").replace(/\/index\.html$/, "").replace(/\.html$/, "");
                if (wSlug === oldSlug) {
                  const newPath = w.path.includes("/")
                    ? `apps/${ns}/index.html`
                    : `apps/${ns}.html`;
                  return { ...w, title: newName, path: newPath };
                }
                return w;
              }),
            );
          }
          void queryClient.invalidateQueries({ queryKey: appKeys.all() });
          return { newSlug: data.newSlug ?? slug };
        });
      })
      .catch((err) => {
        console.warn(`Rename request failed for "${slug}":`, err);
        return null;
      });
  };

  const removeFromCanvas = (appPath: string) => {
    wmSetWindows((prev) => prev.filter((w) => w.path !== appPath && !w.path.startsWith(appPath + ":")));
  };

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- identity consumed by the command-registration useEffect dependency array (L~1435) and feeds loadModules' deps (also a useEffect dependency); a fresh function each render would re-fire both effects every render
  const openWindow = useCallback((name: string, path: string) => {
    if (isRetiredBuiltInAppPath(path)) return;
    // Open without minimizing other windows — allow multiple apps visible.
    // Terminal is a singleton app now; individual shell sessions live inside
    // its Paper drawer rather than separate OS windows.
    wmOpenWindow(name, path, dockXOffset);

    // In canvas mode, pan to center on the window after it opens/focuses
    if (useDesktopMode.getState().mode === "canvas") {
      requestAnimationFrame(() => {
        const win = useWindowManager.getState().windows.find((w) => (
          w.path === path && (path !== "__terminal__" || w.terminalPersistence !== "ephemeral")
        ));
        if (win) {
          const cRect = useCanvasTransform.getState().containerRect;
          useCanvasTransform.getState().focusOnWindow(
            win,
            cRect?.width ?? window.innerWidth,
            cRect?.height ?? window.innerHeight,
          );
        }
      });
    }
  }, [wmOpenWindow, dockXOffset]);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- identity feeds focusOrOpen's deps, and focusOrOpen is a useEffect dependency (L~930); a fresh function each render would re-fire the launch-path effect every render
  const focusCanvasWindow = useCallback((winId: string) => {
    if (useDesktopMode.getState().mode !== "canvas") return;
    requestAnimationFrame(() => {
      const win = useWindowManager.getState().getWindow(winId);
      if (!win || win.minimized) return;
      const cRect = useCanvasTransform.getState().containerRect;
      useCanvasTransform.getState().focusOnWindow(
        win,
        cRect?.width ?? window.innerWidth,
        cRect?.height ?? window.innerHeight,
      );
    });
  }, []);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- identity consumed by the launch-path useEffect dependency array (L~930); a fresh function each render would re-fire that effect every render
  const focusOrOpen = useCallback((name: string, path: string) => {
    const existing = useWindowManager.getState().windows.find(
      (w) => path === "__terminal__"
        ? w.path === path && w.terminalPersistence !== "ephemeral"
        : w.path === path || w.path.startsWith(path + ":"),
    );

    if (existing) {
      wmRestoreAndFocusWindow(existing.id);
      focusCanvasWindow(existing.id);
    } else {
      openWindow(name, path);
    }
  }, [focusCanvasWindow, openWindow, wmRestoreAndFocusWindow]);

  // Keep every app entry point on one routing path. Some installed catalog
  // apps (notably Browser) intentionally map to shell-owned behavior instead
  // of AppViewer, so dock, command-palette, launcher, and deep-link launches
  // must all resolve them before opening a window.
  const openAppOrFocus = useCallback((path: string, name?: string) => {
    const builtInLaunch = resolveWebDesktopBuiltInLaunch(path);
    if (builtInLaunch?.kind === "external") {
      window.open(builtInLaunch.url, "_blank", "noopener,noreferrer");
      return;
    }
    if (builtInLaunch?.kind === "external-code") {
      window.open(getCodeEditorUrl(), "_blank", "noopener,noreferrer");
      return;
    }
    if (builtInLaunch?.kind === "app") {
      focusOrOpen(builtInLaunch.name, builtInLaunch.path);
      return;
    }
    if (builtInLaunch?.kind === "os-view") {
      useDesktopMode.getState().setMode(builtInLaunch.mode);
      return;
    }
    focusOrOpen(name ?? apps.find((app) => app.path === path)?.name ?? "App", path);
  }, [apps, focusOrOpen]);

  const focusTerminalForHandoff = useCallback((handoff: (targetId?: string) => void) => {
    const windows = useWindowManager.getState().windows;
    const setupTerminal = windows.find((w) => (
      w.path === "__terminal__" && w.terminalPersistence === "ephemeral" && !w.sharedTerminalScopeId
    ));
    if (setupTerminal) {
      wmRestoreAndFocusWindow(setupTerminal.id);
    } else {
      wmOpenWindow("Terminal", "__terminal__", dockXOffset, { terminalPersistence: "ephemeral" });
    }
    const resolveTargetTerminal = () => (
      setupTerminal
        ? useWindowManager.getState().getWindow(setupTerminal.id)
        : useWindowManager.getState().windows.find((w) => (
            w.path === "__terminal__" && w.terminalPersistence === "ephemeral" && !w.sharedTerminalScopeId
          ))
    );

    requestAnimationFrame(() => {
      const win = resolveTargetTerminal();
      if (useDesktopMode.getState().mode === "canvas") {
        if (win) {
          const cRect = useCanvasTransform.getState().containerRect;
          useCanvasTransform.getState().focusOnWindow(
            win,
            cRect?.width ?? window.innerWidth,
            cRect?.height ?? window.innerHeight,
          );
        }
      }
      handoff(win?.id);
    });
  }, [dockXOffset, wmOpenWindow, wmRestoreAndFocusWindow]);

  const openSetupTerminal = (action: TerminalLaunchAction) => {
    focusTerminalForHandoff((targetId) => enqueueTerminalLaunch(action, targetId));
  };

  const openExistingProviderTerminal = useCallback((sessionId: string) => {
    focusTerminalForHandoff((targetId) => {
      if (targetId) enqueueExistingProviderTerminal(sessionId, targetId);
    });
  }, [focusTerminalForHandoff]);

  useOpenTerminalSession(dockXOffset);

  const openSettingsTerminal = useCallback((sessionId: string) => {
    setSettingsOpen(false);
    openExistingProviderTerminal(sessionId);
  }, [openExistingProviderTerminal, setSettingsOpen]);

  useEffect(() => {
    const openProviderSettings = () => {
      openSettings();
      setTaskBoardOpen(false);
    };
    const openProviderTerminal = (event: Event) => {
      const sessionId = providerTerminalSessionFromEvent(event);
      if (sessionId) openExistingProviderTerminal(sessionId);
    };
    window.addEventListener(OPEN_PROVIDER_SETTINGS_EVENT, openProviderSettings);
    window.addEventListener(OPEN_PROVIDER_TERMINAL_EVENT, openProviderTerminal);
    return () => {
      window.removeEventListener(OPEN_PROVIDER_SETTINGS_EVENT, openProviderSettings);
      window.removeEventListener(OPEN_PROVIDER_TERMINAL_EVENT, openProviderTerminal);
    };
  }, [openExistingProviderTerminal, openSettings]);

  // Vocal mode's open_app tool and auto-open-after-build both go through
  // this. Fuzzy-matches `query` against the current apps list and focuses
  // (or opens) the best match. Returns the result so the caller can
  // report success/failure back to Gemini for accurate narration.
  const openAppByName = (query: string): { success: boolean; resolvedName?: string } => {
    const match = findAppByName(apps, query);
    if (match) {
      openAppOrFocus(match.path, match.name);
      return { success: true, resolvedName: match.name };
    }
    return { success: false };
  };

  const entryKey = JSON.stringify([cacheScope?.storageKey ?? null, sessionId ?? null, getGatewayUrl()]);
  const { loadModules, settled, navigationChangedRef } = useDesktopBootstrap({
    cacheScope, entryKey, openWindow,
  });
  useDesktopChatStartup({
    entryKey, settled, navigationChangedRef, launchAppPath, sharedTerminalScopeId,
    apps, dockXOffset, focusCanvasWindow, openAppOrFocus,
  });

  useFileWatcher((path: string, event: string) => {
    if (path === "system/modules.json" && event !== "unlink") {
      loadModules();
      void queryClient.invalidateQueries({ queryKey: appKeys.all() });
      return;
    }

    if (path.startsWith("apps/")) {
      // Only react to actual app entry points, not every file under apps/
      const isRootHtml = path.match(/^apps\/[^/]+\.html$/);
      const isAppIndex = path.match(/^apps\/[^/]+\/(index\.html|dist\/index\.html)$/);
      if (!isRootHtml && !isAppIndex) return;

      void queryClient.invalidateQueries({ queryKey: appKeys.all() });
      if (event === "unlink") {
        wmSetWindows((prev) => prev.filter((w) => w.path !== path));
      }
    }
  });

  const onDragStart = (id: string, e: React.PointerEvent) => {
    e.preventDefault();
    const win = wmGetWindow(id);
    if (!win) return;
    dragRef.current = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      origX: win.x,
      origY: win.y,
    };
    setInteracting(true);
    wmFocusWindow(id);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const { id, startX, startY, origX, origY } = dragRef.current;
    wmMoveWindow(id, origX + (e.clientX - startX), origY + (e.clientY - startY));
  };

  const onDragEnd = () => {
    dragRef.current = null;
    setInteracting(hasActiveWindowInteraction(dragRef.current, resizeRef.current));
  };

  const onResizeInteractionChange = (active: boolean) => {
    resizeRef.current = active ? true : null;
    setInteracting(hasActiveWindowInteraction(dragRef.current, resizeRef.current));
  };


  const register = useCommandStore((s) => s.register);
  const unregister = useCommandStore((s) => s.unregister);
  const desktopMode = useDesktopMode((s) => s.mode);
  const previousMode = useDesktopMode((s) => s.previousMode);
  const setDesktopMode = useDesktopMode((s) => s.setMode);
  const visibleModes = useDesktopMode((s) => s.visibleModes);
  const themeStyle = useThemeStyle();
  const osViewLayoutsRef = useRef(createOsViewLayoutMemory());
  // Windows designs replace the mac menu bar + dock with a bottom taskbar.
  const isWindowsDesign = themeStyle === "winxp" || themeStyle === "win11";

  // Design changes can alter the server-filtered catalog. React Query owns
  // that catalog, so a refetch is sufficient—there is no second list to
  // reconcile with window-manager state.
  const designStyleRef = useRef<string | null>(null);
  useEffect(() => {
    if (!themeStyle) return;
    if (designStyleRef.current === null) {
      designStyleRef.current = themeStyle;
      return;
    }
    if (designStyleRef.current === themeStyle) return;
    designStyleRef.current = themeStyle;
    void refetchApps();
  }, [refetchApps, themeStyle]);
  // Geometry belongs to the presentation namespace. Switching OS views keeps
  // canonical windows and sessions alive while restoring each view's last
  // in-memory geometry. Durable namespaced geometry follows in the persistence
  // slice; viewport reconciliation remains a renderer concern.
  useEffect(() => {
    if (!previousMode || previousMode === desktopMode) return;
    const currentWindows = useWindowManager.getState().windows;
    const transition = transitionOsViewLayout(
      osViewLayoutsRef.current,
      previousMode,
      desktopMode,
      currentWindows,
      { width: window.innerWidth, height: window.innerHeight },
    );
    osViewLayoutsRef.current = transition.memory;
    useWindowManager.setState({ windows: transition.windows });
    if (desktopMode === "desktop") wmReconcileWindowsToViewport();
  }, [desktopMode, previousMode, wmReconcileWindowsToViewport]);

  // Aoede is orthogonal to mode now — a pointer-events-none overlay that
  // can ride on top of any mode. The dock button toggles it.
  const vocalActive = useVocalStore((s) => s.active);
  const toggleVocal = useVocalStore((s) => s.toggle);

  // Delayed unmount for the vocal overlay so the exit animation has time
  // to play. `active` flips instantly on toggle (so the mic/WS shut down),
  // but the DOM lingers for ~950ms after to let the fade-out finish. The
  // setState-in-effect lint warns about cascading renders but this is a
  // legitimate delayed-unmount primitive — effect depends on vocalActive,
  // not on vocalMounted, so there's no cascade loop.
  const [vocalMounted, setVocalMounted] = useState(vocalActive);
  // react-doctor-disable-next-line react-doctor/no-cascading-set-state -- delayed-unmount animation primitive: mount immediately when active, defer unmount via a timer so the fade-out can play; the effect depends on vocalActive (not vocalMounted), so these setStates are timer-sequenced, not a cascade loop
  useEffect(() => {
    if (vocalActive) {
      // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- mount the overlay synchronously when activated; cannot be derived because the exit window is timer-driven (DOM lingers ~950ms after vocalActive flips false)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- retain the mounted overlay during its timed exit animation
      setVocalMounted(true);
      return;
    }
    const t = setTimeout(() => setVocalMounted(false), 950);
    return () => clearTimeout(t);
  }, [vocalActive]);

  const toggleMcRef = useRef(() => { setTaskBoardOpen((prev) => !prev); setSettingsOpen(false); });

  // react-doctor-disable-next-line react-doctor/no-cascading-set-state -- false positive: the setState calls counted here (setDesktopMode, setSettingsOpen, setTaskBoardOpen) live inside command `execute` handlers that only fire on user invocation; this effect just registers/unregisters command-palette entries and runs no setState synchronously, so there is no render cascade
  useEffect(() => {
    const modeCommands = visibleModes().map((m) => ({
      id: `mode:${m.id}`,
      label: `Mode: ${m.label}`,
      group: "Actions" as const,
      keywords: ["mode", "layout", m.id, m.description],
      execute: () => {
        setDesktopMode(m.id);
      },
    }));

    register([
      {
        id: "action:toggle-mc",
        label: "Toggle Mission Control",
        group: "Actions",
        shortcut: "F3",
        keywords: ["tasks", "kanban", "dashboard"],
        execute: () => toggleMcRef.current(),
      },
      {
        id: "action:open-settings",
        label: "Open Settings",
        group: "Actions",
        shortcut: "Cmd+,",
        keywords: ["settings", "preferences", "config", "configure"],
        execute: () => { toggleSettings(); setTaskBoardOpen(false); },
      },
      {
        id: "action:open-file-browser",
        label: "Open File Browser",
        group: "Actions",
        keywords: ["files", "finder", "browse", "explorer"],
        execute: () => openWindow("Files", "__file-browser__"),
      },
      {
        id: "action:open-agents",
        label: "Open Agents",
        group: "Actions",
        keywords: ["agents", "inbox", "activity", "needs you"],
        execute: () => openWindow("Agents", "__agents__"),
      },
      {
        id: "action:toggle-vocal",
        label: "Toggle Aoede",
        group: "Actions",
        keywords: ["aoede", "vocal", "voice", "mic", "talk"],
        execute: () => toggleVocal(),
      },
      ...modeCommands,
      // File menu commands
      {
        id: "file:new-window",
        label: "New Terminal Window",
        group: "File",
        keywords: ["new", "window", "terminal"],
        execute: () => openWindow("Terminal", "__terminal__"),
      },
      {
        id: "file:close-window",
        label: "Close Window",
        group: "File",
        shortcut: "Cmd+W",
        keywords: ["close", "window", "quit"],
        execute: () => {
          const focused = useWindowManager.getState().getFocusedWindow();
          if (focused) wmCloseWindow(focused.id);
        },
      },
      {
        id: "file:minimize-window",
        label: "Minimize Window",
        group: "File",
        shortcut: "Cmd+M",
        keywords: ["minimize", "hide", "window"],
        execute: () => {
          const focused = useWindowManager.getState().getFocusedWindow();
          if (focused) animateMinimize(focused.id);
        },
      },
      // Edit menu commands
      {
        id: "edit:undo",
        label: "Undo",
        group: "Edit",
        shortcut: "Cmd+Z",
        keywords: ["undo", "revert"],
        execute: () => document.execCommand("undo"),
      },
      {
        id: "edit:redo",
        label: "Redo",
        group: "Edit",
        keywords: ["redo"],
        execute: () => document.execCommand("redo"),
      },
      {
        id: "edit:cut",
        label: "Cut",
        group: "Edit",
        shortcut: "Cmd+X",
        keywords: ["cut", "clipboard"],
        execute: async () => {
          const sel = window.getSelection();
          if (sel && sel.toString()) {
            await navigator.clipboard.writeText(sel.toString());
            document.execCommand("delete");
          }
        },
      },
      {
        id: "edit:copy",
        label: "Copy",
        group: "Edit",
        shortcut: "Cmd+C",
        keywords: ["copy", "clipboard"],
        execute: async () => {
          const sel = window.getSelection();
          if (sel && sel.toString()) {
            await navigator.clipboard.writeText(sel.toString());
          }
        },
      },
      {
        id: "edit:paste",
        label: "Paste",
        group: "Edit",
        shortcut: "Cmd+V",
        keywords: ["paste", "clipboard"],
        execute: async () => {
          try {
            const text = await navigator.clipboard.readText();
            document.execCommand("insertText", false, text);
          } catch (err) {
            console.warn("[desktop] Clipboard read denied:", err);
          }
        },
      },
      {
        id: "edit:select-all",
        label: "Select All",
        group: "Edit",
        shortcut: "Cmd+A",
        keywords: ["select", "all"],
        execute: () => document.execCommand("selectAll"),
      },
      // View menu commands
      {
        id: "view:reload-app",
        label: "Reload App",
        group: "View",
        shortcut: "Cmd+R",
        keywords: ["reload", "refresh", "app"],
        execute: () => {
          const focused = useWindowManager.getState().getFocusedWindow();
          if (!focused) return;
          const iframe = document.querySelector(`[data-window-id="${focused.id}"] iframe`) as HTMLIFrameElement | null;
          if (iframe) iframe.src = iframe.src;
        },
      },
      {
        id: "view:fullscreen",
        label: "Enter Full Screen",
        group: "View",
        keywords: ["fullscreen", "full", "screen", "maximize"],
        execute: () => {
          const focused = useWindowManager.getState().getFocusedWindow();
          if (!focused) return;
          wmToggleFullscreen(focused.id);
        },
      },
    ]);
    return () => unregister([
      "action:toggle-mc",
      "action:open-settings",
      "action:open-file-browser",
      "action:toggle-vocal",
      "file:new-window",
      "file:close-window",
      "file:minimize-window",
      "edit:undo",
      "edit:redo",
      "edit:cut",
      "edit:copy",
      "edit:paste",
      "edit:select-all",
      "view:reload-app",
      "view:fullscreen",
      ...visibleModes().map((m) => `mode:${m.id}`),
    ]);
  }, [register, unregister, visibleModes, setDesktopMode, openWindow, animateMinimize, wmCloseWindow, toggleVocal, wmToggleFullscreen, toggleSettings]);

  useEffect(() => {
    const appCommands = apps.map((app) => ({
      id: `app:${app.path}`,
      label: app.name,
      group: "Apps" as const,
      icon: app.iconUrl,
      keywords: [app.path],
      execute: () => openAppOrFocus(app.path, app.name),
    }));
    if (appCommands.length > 0) register(appCommands);
    return () => unregister(apps.map((a) => `app:${a.path}`));
  }, [apps, openAppOrFocus, register, unregister]);
  useBrainCommand(openAppOrFocus);

  const openWebSettings = useCallback((section: WebDesktopSettingsSection) => {
    openSettings(section);
    setTaskBoardOpen(false);
  }, [openSettings]);

  const projectNavigation = useMemo(() => ({
    openFiles: () => openAppOrFocus("__file-browser__", "Files"),
    openPreview: () => openAppOrFocus("__preview-window__", "Preview"),
    openMcpSettings: () => openWebSettings("integrations"),
    mcpSettingsOpen: settingsOpen,
  }), [openAppOrFocus, openWebSettings, settingsOpen]);
  const openGettingStartedWork = useGettingStartedDestination(chat, openAppOrFocus);
  const openMatrixChat = useCallback(() => openAppOrFocus("__chat__", "Chat"), [openAppOrFocus]);
  const openMatrixModelSettings = useCallback(() => openWebSettings("agents-providers"), [openWebSettings]);

  const canvasToolbarChild = desktopMode === "canvas" ? (
    <CanvasToolbar
      onOpenSettings={openWebSettings}
      onOpenFirstWork={openGettingStartedWork}
      onOpenCommandPalette={onOpenCommandPalette}
    />
  ) : null;

  const storeEnabled = useWebStoreEnabled();
  useWebStoreCommands(storeEnabled, openAppOrFocus);
  const launcherApps = useMemo(
    () => withMatrixStoreEntry(buildWebDesktopLauncherApps(installedApps, desktopMode), storeEnabled),
    [installedApps, desktopMode, storeEnabled],
  const studioLauncherAvailable = useWebStudioShell((s) => s.available);
  const launcherApps = useMemo(
    () => buildWebDesktopLauncherApps(installedApps, desktopMode, studioLauncherAvailable),
    [installedApps, desktopMode, studioLauncherAvailable],
  );

  const openLauncherDestination = useCallback((name: string, path: string) => {
    if (path === "__settings__" || path === "__plugins__") {
      openSettings(path === "__plugins__" ? "integrations" : "agents-providers");
      setTaskBoardOpen(false);
      return;
    }
    openAppOrFocus(path, name);
    setTaskBoardOpen(false);
  }, [openAppOrFocus, openSettings]);

  if (firstRunStatus === "checking") {
    return (
      <TooltipProvider delayDuration={300}>
        <ShellNotificationStack>
          <RuntimeIdentityBanner />
        </ShellNotificationStack>
        <MatrixLoadingScreen />
      </TooltipProvider>
    );
  }

  return (
    <WebProjectAgentContextNavigation.Provider value={projectNavigation}>
    <TooltipProvider delayDuration={300}>
      <ShellNotificationStack>
        <RuntimeIdentityBanner />
        <ConnectionIndicator />
        <ShellExternalMcpApprovalsPill openSettings={openSettings} />
      </ShellNotificationStack>
      {desktopMode !== "desktop" && (isWindowsDesign ? (
        <WindowsTaskbar
          themeStyle={themeStyle}
          apps={apps}
          windows={windows}
          onOpenApp={openAppOrFocus}
          onFocusWindow={(id) => { wmRestoreAndFocusWindow(id); focusCanvasWindow(id); }}
          onMinimizeWindow={animateMinimize}
          onOpenSettings={() => { openSettings(); setTaskBoardOpen(false); }}
          onOpenCommandPalette={onOpenCommandPalette ?? (() => {})}
        >
          {canvasToolbarChild}
        </WindowsTaskbar>
      ) : canvasToolbarChild ? (
        <header
          data-testid="canvas-toolbar"
          className="relative flex h-[38px] shrink-0 items-center justify-center gap-0.5 border-b border-white/30 bg-card/70 px-3 text-xs leading-none text-foreground/70 shadow-[0_1px_2px_rgba(0,0,0,0.04)] backdrop-blur-xl"
          style={{ zIndex: SHELL_Z_INDEX.menuBar }}
        >
          {canvasToolbarChild}
        </header>
      ) : null)}
      <OsSessionHost />
      <div className="relative min-h-0 flex-1 flex flex-col md:flex-row">
        {/* Desktop dock -- hidden in ambient/conversational modes. */}
        {desktopMode !== "desktop" && !isWindowsDesign && <div
          className={[
            "hidden md:block fixed z-[55]",
            dock.position === "left" && "left-0 top-0 h-full",
            dock.position === "right" && "right-0 top-0 h-full",
            dock.position === "bottom" && "bottom-0 left-0 w-full",
            dock.autoHide ? (isHorizontal ? "w-full h-3" : "w-3 h-full") : "",
            !dock.autoHide && "pointer-events-none",
            "group/dock",
          ].filter(Boolean).join(" ")}
          style={!dock.autoHide ? {
            width: isHorizontal ? "100%" : dock.size + 16,
            height: isHorizontal ? dock.size + 16 : "100%",
          } : undefined}
        >
        <aside
          data-dock
          className={[
            "pointer-events-auto flex items-center gap-1.5 bg-card/50 backdrop-blur-md transition-all duration-200 rounded-2xl border border-border/30 shadow-lg",
            isHorizontal ? "flex-row px-2" : "flex-col py-2",
            dock.position === "left" && "fixed left-2 top-1/2 -translate-y-1/2",
            dock.position === "right" && "fixed right-2 top-1/2 -translate-y-1/2",
            dock.position === "bottom" && "fixed bottom-2 left-1/2 -translate-x-1/2",
            dock.autoHide && dock.position === "left" && "-translate-x-[calc(100%+8px)] group-hover/dock:translate-x-0",
            dock.autoHide && dock.position === "right" && "translate-x-[calc(100%+8px)] group-hover/dock:translate-x-0",
            dock.autoHide && dock.position === "bottom" && "translate-y-[calc(100%+8px)] group-hover/dock:translate-y-0",
            dock.autoHide && (dock.position === "left" || dock.position === "right") && "-translate-y-1/2",
          ].filter(Boolean).join(" ")}
          style={{ padding: 6 }}
        >
          {/* User-generated apps section: pinned + open user apps. Sorted
              by recency by default; reorderable via framer-motion's
              Reorder. The macOS-Dock feel (real icon follows the pointer,
              neighbors slide aside) needs pointer-event drag + layout
              animations on siblings -- HTML5 DnD can't deliver that
              because its drag image is a static bitmap and the source
              element stays in place. */}
          {(() => {
            const pinnedSet = new Set(pinnedApps);
            const visibleWindowPaths = windows.reduce<string[]>((acc, w) => {
              if (!w.minimized) acc.push(w.path);
              return acc;
            }, []);
            const hasVisibleWindow = (appPath: string) =>
              visibleWindowPaths.some((wp) => wp === appPath || wp.startsWith(appPath + ":"));

            const userAppsRaw = apps.filter(
              (a) => !isMainSectionApp(a.path) && (pinnedSet.has(a.path) || hasVisibleWindow(a.path)),
            );
            const userApps = applyOrder(userAppsRaw, dockOrder?.userApps, appLaunchTimes);
            if (userApps.length === 0) return null;

            return (
              <Reorder.Group
                as="div"
                axis={isHorizontal ? "x" : "y"}
                values={userApps.map((a) => a.path)}
                onReorder={(newOrder: string[]) => reorderDockSection("userApps", newOrder)}
                className={isHorizontal
                  ? "flex flex-row items-center gap-1"
                  : "flex flex-col items-center gap-1"
                }
                data-dock-section="user"
                style={{ order: 2 }}
              >
                {userApps.map((app) => {
                  const hasAny = hasVisibleWindow(app.path);
                  return (
                    <Reorder.Item
                      key={app.path}
                      value={app.path}
                      as="div"
                      // touch-none keeps touch drags from scrolling the page
                      // mid-reorder. cursor-grab signals the affordance.
                      className="cursor-grab touch-none active:cursor-grabbing"
                      // macOS-style lift: scale + shadow + zIndex so the
                      // dragged icon visually detaches from the dock.
                      whileDrag={{
                        scale: 1.18,
                        zIndex: 50,
                        boxShadow: "0 12px 32px -8px rgba(0,0,0,0.35)",
                      }}
                      // Snappy spring on settle.
                      transition={{ type: "spring", stiffness: 600, damping: 38 }}
                    >
                      <DockIcon
                        name={app.name}
                        active={hasAny}
                        onClick={() => openAppOrFocus(app.path, app.name)}
                        iconSize={dock.iconSize}
                        tooltipSide={tooltipSide}
                        iconUrl={app.iconUrl}
                        onUnpin={pinnedSet.has(app.path) ? () => togglePin(app.path) : undefined}
                        onRegenerateIcon={() => regenerateIcon(nameToSlug(app.name))}
                        onRename={(newName) => renameAppOnServer(nameToSlug(app.name), newName)}
                        onQuit={() => removeFromCanvas(app.path)}
                        canQuit={hasAny}
                      />
                    </Reorder.Item>
                  );
                })}
              </Reorder.Group>
            );
          })()}

          {/* Minimized windows — each gets its own dock icon with entrance animation */}
          {(() => {
            const minimizedWindows = windows.filter((w) => w.minimized);
            if (minimizedWindows.length === 0) return null;
            const appIconMap = new Map(apps.map((a) => [a.path, a.iconUrl]));
            const getIconForWindow = (winPath: string) => {
              const basePath = winPath.split(":")[0];
              return appIconMap.get(basePath) ?? appIconMap.get(winPath);
            };
            return (
              <div className={isHorizontal
                ? "flex flex-row items-center gap-1"
                : "flex flex-col items-center gap-1"
              } style={{ order: 2 }}>
                <div
                  className={isHorizontal ? "h-6 border-l border-border/40" : "w-6 border-t border-border/40"}
                  style={{ animation: "dock-sep-in 300ms ease-out both" }}
                />
                {minimizedWindows.map((win, i) => (
                  <div
                    key={`min-${win.id}`}
                    style={{
                      animation: `dock-icon-in 400ms cubic-bezier(0.34, 1.56, 0.64, 1) ${100 + i * 60}ms both`,
                    }}
                  >
                    <DockIcon
                      name={win.title}
                      active={false}
                      onClick={() => {
                        wmRestoreAndFocusWindow(win.id);
                        focusCanvasWindow(win.id);
                      }}
                      iconSize={Math.round(dock.iconSize * 0.8)}
                      tooltipSide={tooltipSide}
                      iconUrl={getIconForWindow(win.path)}
                    />
                  </div>
                ))}
              </div>
            );
          })()}

          {/* Bold divider between user apps / minimized and the system
              section below. This is the visible "main vs other apps"
              boundary the user asked for. */}
          <div
            className={isHorizontal
              ? "h-8 w-px bg-border/60 mx-1"
              : "w-8 h-px bg-border/60 my-1"
            }
            aria-hidden
            style={{ order: 1 }}
          />

          {/* System cluster: built-in apps (Terminal, Files, Preview if
              pinned/open) followed by system controls. Launcher sits
              above Chat per spec. This is the "main apps every user has"
              section -- always at the dock's inner edge. */}
          {(() => {
            const pinnedSet = new Set(pinnedApps);
            const visibleWindowPaths = windows.reduce<string[]>((acc, w) => {
              if (!w.minimized) acc.push(w.path);
              return acc;
            }, []);
            const hasVisibleWindow = (appPath: string) =>
              visibleWindowPaths.some((wp) => wp === appPath || wp.startsWith(appPath + ":"));
            const systemAppsRaw = apps.filter(
              // Terminal is pinned as a control button above; keep it out of
              // the apps row so it isn't shown twice.
              (a) => a.path !== "__terminal__" && isMainSectionApp(a.path) && (pinnedSet.has(a.path) || hasVisibleWindow(a.path)),
            );
            const systemApps = applyOrder(systemAppsRaw, dockOrder?.systemApps, appLaunchTimes);
            return (
              <div className={isHorizontal
                ? "flex flex-row items-center gap-1"
                : "flex flex-col items-center gap-1"
              } style={{ order: 0 }}>
                {/* Apps render BELOW the launcher/settings controls (order:10
                    pushes this group after the default-order system buttons). */}
                <div
                  className={isHorizontal ? "flex flex-row items-center gap-1" : "flex flex-col items-center gap-1"}
                  style={{ order: 10 }}
                >
                {systemApps.map((app) => {
                  const hasAny = hasVisibleWindow(app.path);
                  return (
                    <DockIcon
                      key={app.path}
                      name={app.name}
                      active={hasAny}
                      onClick={() => openAppOrFocus(app.path, app.name)}
                      iconSize={dock.iconSize}
                      tooltipSide={tooltipSide}
                      iconUrl={app.iconUrl}
                      onUnpin={pinnedSet.has(app.path) ? () => togglePin(app.path) : undefined}
                      onQuit={() => removeFromCanvas(app.path)}
                      canQuit={hasAny}
                    />
                  );
                })}
                </div>
                {(
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        data-testid="dock-tasks"
                        onClick={() => { setTaskBoardOpen((prev) => !prev); setSettingsOpen(false); }}
                        className={`flex items-center justify-center rounded-xl border shadow-sm hover:shadow-md hover:scale-105 active:scale-95 transition-all ${
                          taskBoardOpen
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-card border-border/60"
                        }`}
                        style={{ width: dock.iconSize, height: dock.iconSize }}
                      >
                        <img src={webGalleryLauncherIconUrl(apps)} alt="" className="size-full object-contain" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side={tooltipSide} sideOffset={8}>
                      Launcher
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* Terminal pinned in the controls row, between launcher and
                    VS Code. Rendered via DockIcon so the green app icon fills
                    the tile like the other app icons (not a tiny inset glyph),
                    and isn't duplicated in the apps row below. */}
                {(() => {
                  const terminalApp = apps.find((a) => a.path === "__terminal__");
                  const terminalActive = windows.some((w) => !w.minimized && w.path === "__terminal__");
                  return (
                    <DockIcon
                      name="Terminal"
                      active={terminalActive}
                      onClick={() => focusOrOpen("Terminal", "__terminal__")}
                      iconSize={dock.iconSize}
                      tooltipSide={tooltipSide}
                      iconUrl={terminalApp?.iconUrl ?? webShellIconUrlForApp({ path: "__terminal__" })}
                    />
                  );
                })()}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      data-testid="dock-vscode"
                      onClick={() => window.open(getCodeEditorUrl(), "_blank", "noopener,noreferrer")}
                      className="flex items-center justify-center rounded-xl border shadow-sm hover:shadow-md hover:scale-105 active:scale-95 transition-all bg-card border-border/60"
                      style={{ width: dock.iconSize, height: dock.iconSize }}
                    >
                      {/* react-doctor-disable-next-line react-doctor/nextjs-no-img-element -- small static dock icon from /public; next/image is overkill for a 20px square */}
                      <img src="/vscode.png" alt="VS Code" className="size-5 rounded-[5px]" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side={tooltipSide} sideOffset={8}>Code editor</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      data-testid="dock-settings"
                      onClick={() => { toggleSettings(); setTaskBoardOpen(false); }}
                      className={`flex items-center justify-center rounded-xl border shadow-sm hover:shadow-md hover:scale-105 active:scale-95 transition-all ${
                        settingsOpen
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-card border-border/60"
                      }`}
                      style={{ width: dock.iconSize, height: dock.iconSize }}
                    >
                      <SettingsIcon className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side={tooltipSide} sideOffset={8}>
                    Settings
                  </TooltipContent>
                </Tooltip>
              </div>
            );
          })()}

          {/* Aoede lives on its own line below the system cluster. It's
              not an app or a setting — it's an ambient presence that can
              ride on top of any mode, so it gets a distinct circular
              shape and a primary-glow halo instead of the square dock
              icons. The active state breathes to echo the vocal overlay. */}
          {!VOICE_HIDDEN && (
            <>
              <div
                className={isHorizontal
                  ? "h-6 w-px bg-border/40 mx-1.5"
                  : "w-6 h-px bg-border/40 my-1.5"
                }
                aria-hidden
              />
              <AoedeDockButton size={dock.iconSize} variant="desktop" tooltipSide={tooltipSide} />
            </>
          )}

        </aside>
        </div>}

        {/* Mobile dock (bottom tab bar) */}
        {desktopMode !== "desktop" && (
          <nav className="flex md:hidden items-center gap-1 px-2 py-1.5 border-t border-border/40 bg-card/80 backdrop-blur-sm order-last overflow-x-auto z-[55]">
            {(
              <button
                type="button"
                onClick={() => { setTaskBoardOpen((prev) => !prev); setSettingsOpen(false); }}
                className={`flex shrink-0 size-9 items-center justify-center rounded-lg border transition-all active:scale-95 ${
                  taskBoardOpen
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card border-border/60"
                }`}
              >
                <img src={webGalleryLauncherIconUrl(apps)} alt="" className="size-full object-contain" />
              </button>
            )}            <button
              type="button"
              onClick={() => { toggleSettings(); setTaskBoardOpen(false); }}
              className={`flex shrink-0 size-9 items-center justify-center rounded-lg border transition-all active:scale-95 ${
                settingsOpen
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-card border-border/60"
              }`}
              title="Settings"
            >
              <SettingsIcon className="size-4" />
            </button>
            <div className="h-6 w-px bg-border/40 mx-0.5 shrink-0" aria-hidden />
            {!VOICE_HIDDEN && <AoedeDockButton size={36} variant="mobile" />}
            <div className="shrink-0">
              <UserButton />
            </div>
            {apps.reduce<ReactNode[]>((acc, app) => {
              if (!pinnedApps.includes(app.path)) return acc;
              const win = windows.find(
                (w) => w.path === app.path && !w.minimized,
              );
              acc.push(
                <button
                  type="button"
                  key={app.path}
                  onClick={() => openAppOrFocus(app.path, app.name)}
                  className={`flex shrink-0 h-9 items-center gap-1.5 px-3 rounded-lg border transition-all active:scale-95 ${
                    win
                      ? "bg-primary/10 border-primary/30 text-foreground"
                      : "bg-card border-border/60 text-muted-foreground"
                  }`}
                >
                  <span className="text-xs font-medium truncate max-w-[80px]">{app.name}</span>
                </button>,
              );
              return acc;
            }, [])}
          </nav>
        )}

        <div className="relative flex-1 min-h-0 overflow-hidden">
          <DotGrid />
          {desktopMode === "desktop" ? (
            <WebDesktopSurface
              apps={apps}
              windows={windows}
              fullscreenWindowId={fullscreenWindowId}
              desktopMaximizedWindowIds={desktopMaximizedWindowIds}
              launcherOpen={taskBoardOpen}
              onOpenApp={openAppOrFocus}
              onOpenLauncher={() => {
                setTaskBoardOpen((open) => !open);
                setSettingsOpen(false);
              }}
              headerActions={(
                <WebDesktopControls
                  onOpenCommandPalette={onOpenCommandPalette ?? (() => {})}
                  onOpenSupport={() => void openShellSupport()}
                  onOpenSettings={openWebSettings}
                  onOpenFirstWork={openGettingStartedWork}
                />
              )}
              onOpenSettings={openWebSettings}
              onActivateWindow={(id) => wmRestoreAndFocusWindow(id)}
              onCloseWindow={wmCloseWindow}
              onShowDesktop={showWebDesktop}
              onToggleFullscreen={wmToggleFullscreen}
              desktopIcons={desktopIcons}
              onMoveDesktopIcon={moveDesktopIcon}
              onRemoveDesktopIcon={removeDesktopIcon}
              onRenameDesktopApp={(app, name) => {
                // The saved slug comes from the app's path; its display name may differ (Pomodoro Timer is `pomodoro`).
                const slug = appSlugFromPath(app.path);
                return slug ? renameAppOnServer(slug, name) : Promise.resolve(null);
              }}
              onCreateApp={() => { focusOrOpen("Chat", "__chat__"); chat?.requestComposerDraft("/matrix-app-builder "); }}
            />
          ) : null}
          {/* XP desktop icons: above the wallpaper, below app windows. The
              component self-gates to the winxp design and renders null
              otherwise. */}
          {desktopMode !== "desktop" ? <XpDesktopIcons onOpenApp={openAppOrFocus} /> : null}
          <MissionControl
            open={taskBoardOpen}
            nativePresentation={desktopMode === "desktop"}
            apps={launcherApps}
            openWindows={windows.reduce<Set<string>>((acc, w) => {
              if (!w.minimized) acc.add(w.path);
              return acc;
            }, new Set())}
            onOpenApp={openLauncherDestination}
            onClose={() => setTaskBoardOpen(false)}
            pinnedApps={pinnedApps}
            onTogglePin={togglePin}
            onRegenerateIcon={regenerateIcon}
            onRenameApp={renameAppOnServer}
            onRemoveFromCanvas={removeFromCanvas}
            onCreateApp={() => {
              focusOrOpen("Chat", "__chat__");
              chat?.requestComposerDraft("/matrix-app-builder ");
            }}
            onAddToDesktop={addDesktopIcon}
          />

          {desktopMode === "canvas" && <CanvasRenderer apps={apps} />}

          <TerminalAttentionNotifier />
          <AgentNotificationHost />

          {vocalMounted && (
            <VocalPanel
              active={vocalActive}
              chat={chat}
              onOpenApp={openAppByName}
            />
          )}

          {desktopMode !== "canvas" && windows.filter((w) => !w.minimized).length === 0 &&
            apps.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center">
                <p className="text-sm text-white/50 drop-shadow-md">
                  No apps running. Try &quot;Build me a notes app&quot; in
                  the chat.
                </p>
              </div>
            )}

          {/* Desktop: positioned windows; Mobile: full-screen cards.
              We render minimized windows too (display:none) so iframe state,
              terminal sockets, and React state survive minimize -> restore. */}
          {desktopMode !== "canvas" && windows.map((win) => (
            <DesktopWindow
              key={win.id}
              win={win}
              chat={chat}
              dockPosition={desktopMode === "desktop" ? "bottom" : dock.position}
              fullscreenWindowId={fullscreenWindowId}
              workspaceHidden={isDesktopWindowHidden(win.id)}
              interacting={interacting}
              minimizingIds={minimizingIds}
              onAnimateMinimize={animateMinimize}
              onCloseWindow={wmCloseWindow}
              onDragEnd={onDragEnd}
              onDragMove={onDragMove}
              onDragStart={onDragStart}
              onFocusWindow={wmFocusWindow}
              onOpenWindow={openWindow}
              onResizeInteractionChange={onResizeInteractionChange}
              onToggleFullscreen={wmToggleFullscreen}
              topInset={desktopMode === "desktop" ? 38 : 0}
            />
          ))}
        </div>
      </div>

      <ShellGetStartedGate>
        <DesktopOnboardingWidget accountId={cacheScope?.userId ?? null} chat={chat} openApp={openAppOrFocus} onOpenSettings={openWebSettings} />
      </ShellGetStartedGate>
      <ShellMatrixAgentHost view={desktopMode === "canvas" ? "canvas" : "desktop"} chat={chat} openChat={openMatrixChat} openModelSettings={openMatrixModelSettings} />
      <Settings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        defaultSection={settingsDefaultSection}
        navigationRequestId={settingsNavigationRequestId}
        onOpenAgentTerminal={(action) => {
          setSettingsOpen(false);
          openSetupTerminal(action);
        }}
        onOpenProviderTerminalSession={openSettingsTerminal}
        onOpenGithubDisconnectTerminal={openSettingsTerminal}
        onOpenImportedChat={(chatId) => {
          chat?.switchConversation(chatId);
          setSettingsOpen(false);
          openAppOrFocus("__chat__", "Chat");
        }}
      />
      {/* No fullscreen exit pill: every maximized window keeps its own header
          (Desktop CardHeader / Canvas in-window title bar) with traffic lights,
          and Escape still exits fullscreen as a keyboard fallback. */}
    </TooltipProvider>
    </WebProjectAgentContextNavigation.Provider>
  );
}
