"use client";

import { useCallback } from "react";
import { EmptyState, PaneErrorBoundary, resolveTabSurface, tabSurfaces, useRegistry } from "@matrix-os/ui/studio";
import { isStudioBuiltinPath } from "@matrix-os/contracts/studio";
import { LayoutGrid } from "lucide-react";
import { AppViewer } from "@/components/AppViewer";
import { FileBrowser } from "@/components/file-browser/FileBrowser";
import { PreviewWindow } from "@/components/preview-window/PreviewWindow";
import { TerminalApp } from "@/components/terminal/TerminalApp";
import { ActivityMonitorApp } from "@/components/system-activity/ActivityMonitorApp";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager, type AppWindow } from "@/hooks/useWindowManager";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { WebChatSurface } from "./WebChatSurface";
import { useShellFlagLookup } from "./use-shell-studio-flags";
import { remoteBrowserSurfaceForPath } from "@matrix-os/contracts";

function RegisteredSurface({ win, active }: { win: AppWindow; active: boolean }) {
  const surfaces = useRegistry(tabSurfaces);
  const isFlagOn = useShellFlagLookup();
  const ref = { kind: "builtin" as const, computerId: "local", path: win.path };
  const surface = resolveTabSurface(ref, surfaces);
  if (!surface || (surface.flag && !isFlagOn(surface.flag))) {
    return <EmptyState icon={LayoutGrid} title="This page isn't available" description="It may be turned off for your account, or not installed in this version." />;
  }
  const Surface = surface.component;
  return <PaneErrorBoundary name={`tab:${surface.id}`}><Surface tabId={win.id} tabRef={ref} active={active} /></PaneErrorBoundary>;
}

/**
 * One Web Studio tab body. Built-in paths render through their surface (the four core built-ins here,
 * any other `__name__` through the registry), never `AppViewer` (R25).
 */
export function WebTabSurface({ win, chat, active }: { win: AppWindow; chat?: ChatState; active: boolean }) {
  const openWindow = useWindowManager((s) => s.openWindow);
  const onOpenApp = useCallback((name: string, path: string) => routeAppBridgeLaunch(name, path, (n, p) => openWindow(n, p, 0)), [openWindow]);
  if (win.path.startsWith("__terminal__")) {
    return (
      <TerminalApp
        sharedScopeId={win.sharedTerminalScopeId ?? null}
        launchTargetId={win.id}
        layoutId={win.terminalLayoutId}
        persistence={win.terminalPersistence ?? "durable"}
        embeddedChrome
      />
    );
  }
  if (win.path === "__file-browser__") return <FileBrowser windowId={win.id} />;
  if (win.path === "__preview-window__") return <PreviewWindow />;
  if (win.path === "__activity-monitor__") return <ActivityMonitorApp />;
  if (win.path === "__chat__") return chat ? <WebChatSurface chat={chat} active={active} visible={active} /> : null;
  // Remote browser surfaces (Browser, Cloud desktop) render through AppViewer's RemoteBrowserView.
  if (remoteBrowserSurfaceForPath(win.path)) return <AppViewer path={win.path} active={active} onOpenApp={onOpenApp} visible={active} />;
  if (isStudioBuiltinPath(win.path)) return <RegisteredSurface win={win} active={active} />;
  return <AppViewer path={win.path} active={active} sharedAppTarget={win.sharedAppTarget} onOpenApp={onOpenApp} visible={active} />;
}
