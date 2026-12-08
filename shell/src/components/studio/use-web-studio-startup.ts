"use client";

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { appsQueryOptions } from "@/api/apps";
import { useWindowManager } from "@/hooks/useWindowManager";
import { getGatewayUrl } from "@/lib/gateway";
import type { ShellSnapshotScope } from "@/lib/shell-snapshot-cache";
import { normalizeBuiltInAppPath } from "@/lib/builtin-apps";
import { useDesktopBootstrap } from "@/components/desktop/useDesktopBootstrap";
import { useDesktopChatStartup } from "@/components/desktop/useDesktopChatStartup";

export interface WebStudioStartupProps {
  launchAppPath?: string | null;
  sharedTerminalScopeId?: string | null;
  cacheScope?: ShellSnapshotScope | null;
  sessionId?: string | null;
}

/**
 * The shared startup Desktop runs (layout restore, launch links, shared-terminal links, the automatic
 * Chat open), so arriving with Studio saved as active restores the same windows and honours deep links.
 */
export function useWebStudioStartup({ launchAppPath, sharedTerminalScopeId, cacheScope, sessionId }: WebStudioStartupProps): void {
  const { data = [] } = useQuery(appsQueryOptions());
  const apps = useMemo(() => data.map((app) => ({ name: app.name, path: normalizeBuiltInAppPath(app.path.replace(/^\/files\//, "")) })), [data]);
  const openWindow = useCallback((name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0), []);
  const openAppOrFocus = useCallback((path: string, name: string) => {
    const existing = useWindowManager.getState().windows.find((win) => win.path === path);
    if (existing) useWindowManager.getState().restoreAndFocusWindow(existing.id);
    else useWindowManager.getState().openWindow(name, path, 0);
  }, []);
  const focusWindow = useCallback((id: string) => useWindowManager.getState().restoreAndFocusWindow(id), []);
  const entryKey = JSON.stringify([cacheScope?.storageKey ?? null, sessionId ?? null, getGatewayUrl()]);
  const { settled, navigationChangedRef } = useDesktopBootstrap({ cacheScope, entryKey, openWindow });
  useDesktopChatStartup({
    entryKey, settled, navigationChangedRef, launchAppPath, sharedTerminalScopeId,
    apps, dockXOffset: 0, focusCanvasWindow: focusWindow, openAppOrFocus,
  });
}
