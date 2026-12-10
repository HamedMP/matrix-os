"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { appKeys } from "@/api/apps";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { useWindowManager } from "@/hooks/useWindowManager";
import { getGatewayUrl } from "@/lib/gateway";
import type { ShellSnapshotScope } from "@/lib/shell-snapshot-cache";
import { useDesktopBootstrap } from "@/components/desktop/useDesktopBootstrap";
import { useDesktopChatStartup } from "@/components/desktop/useDesktopChatStartup";
import { openWebStudioApp, useWebStudioApps } from "./use-web-studio-apps";

export interface WebStudioStartupProps {
  launchAppPath?: string | null;
  sharedTerminalScopeId?: string | null;
  cacheScope?: ShellSnapshotScope | null;
  sessionId?: string | null;
}

interface WebStudioStartupTargets {
  openSettings: (section?: "integrations") => void;
  open: (name: string, path: string) => void;
}

/**
 * The shared startup Desktop runs (layout restore, launch links, shared-terminal links, the automatic
 * Chat open), so arriving with Studio saved as active restores the same windows and honours deep links.
 */
/** Returns true once the saved layout has loaded (bootstrap settled), so startup additions never miss a restored window. */
export function useWebStudioStartup({ launchAppPath, sharedTerminalScopeId, cacheScope, sessionId, openSettings, open }: WebStudioStartupProps & WebStudioStartupTargets): boolean {
  // Built-ins included, so launch links to Terminal, Files or Chat resolve as they do on Web Desktop.
  const apps = useWebStudioApps();
  const openWindow = useCallback((name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0), []);
  const openAppOrFocus = useCallback((path: string, name: string) => openWebStudioApp(path, name, { openSettings, open }), [openSettings, open]);
  const focusWindow = useCallback((id: string) => useWindowManager.getState().restoreAndFocusWindow(id), []);
  const entryKey = JSON.stringify([cacheScope?.storageKey ?? null, sessionId ?? null, getGatewayUrl()]);
  const { loadModules, settled, navigationChangedRef } = useDesktopBootstrap({ cacheScope, entryKey, openWindow });
  // Desktop's watcher is unmounted while Studio is on screen: newly built apps still appear and refresh search.
  const queryClient = useQueryClient();
  useFileWatcher((path: string, event: string) => {
    if (path === "system/modules.json" && event !== "unlink") {
      void loadModules();
      void queryClient.invalidateQueries({ queryKey: appKeys.all() });
      return;
    }
    if (!/^apps\/[^/]+\.html$/.test(path) && !/^apps\/[^/]+\/(index\.html|dist\/index\.html)$/.test(path)) return;
    void queryClient.invalidateQueries({ queryKey: appKeys.all() });
    if (event === "unlink") useWindowManager.getState().setWindows((prev) => prev.filter((w) => w.path !== path));
  });
  useDesktopChatStartup({
    entryKey, settled, navigationChangedRef, launchAppPath, sharedTerminalScopeId,
    apps, dockXOffset: 0, focusCanvasWindow: focusWindow, openAppOrFocus,
  });
  return settled;
}
