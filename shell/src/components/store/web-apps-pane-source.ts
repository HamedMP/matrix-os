"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { StudioHost } from "@matrix-os/ui/studio";
import type { AppsPaneApp, AppsPaneList, AppsPaneSource } from "@matrix-os/ui/store";
import { appsQueryOptions } from "@/api/apps";
import { useWindowManager } from "@/hooks/useWindowManager";
import { normalizeBuiltInAppPath } from "@/lib/builtin-apps";
import { webShellIconUrlForApp } from "@/lib/web-desktop-app-launch";
import { openWebStudioApp } from "@/components/studio/use-web-studio-apps";
import { MATRIX_STORE_PATH } from "./use-web-store-launcher";

const LEGACY_GALLERY = /(^|\/)apps\/app-gallery(\/|$)/;

/** The Apps pane's list on Web: the computer's installed apps (no built-ins), without App Gallery. */
function useWebApps(): AppsPaneList {
  const query = useQuery(appsQueryOptions());
  const items = useMemo<AppsPaneApp[] | null>(() => query.data ? query.data.flatMap(app => {
    const path = normalizeBuiltInAppPath(app.path.replace(/^\/files\//, ""));
    if (path.startsWith("__") || LEGACY_GALLERY.test(path) || app.slug === "app-gallery") return [];
    return [{ id: app.slug ?? path, name: app.name, path, iconUrl: webShellIconUrlForApp({ ...app, path }) ?? "" }];
  }) : null, [query.data]);
  if (query.isError) return { status: "error", retry: () => { void query.refetch(); } };
  return items ? { status: "ready", items } : { status: "loading" };
}

const openWindow = (name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0);

/** The Store row is selected while the focused window (Web Studio's active tab) is the Matrix Store. */
function useWebStoreOpen(): boolean {
  return useWindowManager(state => state.windows.find(win => win.id === state.focusedWindowId)?.path === MATRIX_STORE_PATH);
}

export function createWebAppsPaneSource(host: StudioHost): AppsPaneSource {
  return {
    useApps: useWebApps,
    useStoreOpen: useWebStoreOpen,
    openApp: app => openWebStudioApp(app.path, app.name, { openSettings: section => host.openSettings(section ?? "general"), open: openWindow }),
    // "New app · opens the agent": a new Chat on this computer.
    newApp: () => openWindow("Chat", "__chat__"),
  };
}
