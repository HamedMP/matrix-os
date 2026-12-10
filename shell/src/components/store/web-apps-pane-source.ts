"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { StudioHost } from "@matrix-os/ui/studio";
import { appsPaneOrigin, recentAppsPaneList, type AppsPaneApp, type AppsPaneList, type AppsPaneSource } from "@matrix-os/ui/store";
import { appsQueryOptions } from "@/api/apps";
import { useWindowManager } from "@/hooks/useWindowManager";
import { normalizeBuiltInAppPath, routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { webShellIconUrlForApp } from "@/lib/web-desktop-app-launch";
import { MATRIX_STORE_PATH } from "./use-web-store-launcher";

const LEGACY_GALLERY = /(^|\/)apps\/app-gallery(\/|$)/;

/** The Apps pane's list on Web: the computer's installed apps (no `__` built-ins) with their origin, without App Gallery. */
function useWebApps(): AppsPaneList {
  const { data, isError, refetch: reload } = useQuery(appsQueryOptions());
  const items = useMemo<AppsPaneApp[] | null>(() => data ? data.flatMap(app => {
    const path = normalizeBuiltInAppPath(app.path.replace(/^\/files\//, ""));
    if (path.startsWith("__") || LEGACY_GALLERY.test(path) || app.slug === "app-gallery") return [];
    return [{ id: app.slug ?? path, name: app.name, path, iconUrl: webShellIconUrlForApp({ ...app, path }) ?? "", ...appsPaneOrigin(app.origin, app.author === "system") }];
  }) : null, [data]);
  if (isError) return { status: "error", retry: () => { void reload(); } };
  return items ? { status: "ready", items } : { status: "loading" };
}

/** Recently used on Web: the app windows open now, front-most first (Figma 3b.8). */
function useWebRecent(): AppsPaneList {
  const apps = useWebApps();
  const windows = useWindowManager(state => state.windows);
  const openPaths = useMemo(() => [...windows].sort((a, b) => b.zIndex - a.zIndex).map(win => normalizeBuiltInAppPath(win.path.replace(/^\/files\//, ""))), [windows]);
  return useMemo(() => recentAppsPaneList(apps, openPaths, "path"), [apps, openPaths]);
}

const openWindow = (name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0);

/** The Store row is selected while the focused window is the Matrix Store. */
function useWebStoreOpen(): boolean {
  return useWindowManager(state => state.windows.find(win => win.id === state.focusedWindowId)?.path === MATRIX_STORE_PATH);
}

/**
 * On this line the shell has no Web Studio app launcher yet, so apps open the way the Store's own
 * Open does (the carry line opens them through openWebStudioApp). `host` is kept for that parity.
 */
export function createWebAppsPaneSource(_host: StudioHost): AppsPaneSource {
  return {
    useApps: useWebApps,
    useStoreOpen: useWebStoreOpen,
    useRecent: useWebRecent,
    openApp: app => routeAppBridgeLaunch(app.name, app.path, openWindow),
    // "New app · opens the agent": a new Chat on this computer.
    newApp: () => openWindow("Chat", "__chat__"),
  };
}
