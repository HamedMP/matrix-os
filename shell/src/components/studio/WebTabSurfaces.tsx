"use client";

import { useCallback, useContext, useMemo, useState } from "react";
import { StudioPaneChromeContext } from "@/components/terminal/studio-pane-chrome";
import { Button } from "@matrix-os/ui";
import { EmptyState, isMacPlatform, PaneErrorBoundary, parseStudioSharedPath, resolveTabSurface, StudioPaneHints, tabSurfaces, useRegistry, useStudioPageBack, type StudioFolderBrowserComputer } from "@matrix-os/ui/studio";
import { webStudioTerminalHints } from "./web-studio-terminal-keys";
import { isStudioBuiltinPath } from "@matrix-os/contracts/studio";
import { LayoutGrid } from "lucide-react";
import { AppViewer } from "@/components/AppViewer";
import { FileBrowser } from "@/components/file-browser/FileBrowser";
import { WebEditorWorkspace } from "@/components/editor/WebEditorWorkspace";
import { PreviewWindow } from "@/components/preview-window/PreviewWindow";
import { TerminalApp } from "@/components/terminal/TerminalApp";
import { ActivityMonitorApp } from "@/components/system-activity/ActivityMonitorApp";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager, type AppWindow } from "@/hooks/useWindowManager";
import { normalizeAppBridgeLaunchPath, routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { OS_VIEW_DESTINATION_PATHS } from "@matrix-os/contracts";
import { STUDIO_DESTINATION_PATH } from "@/lib/web-desktop-app-launch";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { WebChatSurface } from "./WebChatSurface";
import { useShellFlagLookup } from "./use-shell-studio-flags";
import { useWebWindowRef, WEB_HOSTED_PROJECT_WINDOW_PREFIX, webOwnerSpaceWindowRef } from "./web-studio-model";
import { WebHostedProjectSurface } from "./WebHostedProjectSurface";
import { remoteBrowserSurfaceForPath } from "@matrix-os/contracts";
import { RegisteredBuiltinSurface } from "@/components/desktop/ws9-builtins";

function RegisteredSurface({ win, active, projectComputers }: {
  win: AppWindow; active: boolean; projectComputers?: readonly StudioFolderBrowserComputer[];
}) {
  const surfaces = useRegistry(tabSurfaces);
  const isFlagOn = useShellFlagLookup();
  const back = useStudioPageBack();
  // The ref this window was opened with keeps its params (Factory run ticketId, Team organizationId).
  const ref = useWebWindowRef(win.path, "local") ?? { kind: "builtin" as const, computerId: "local", path: win.path };
  if (ref.kind === "project") {
    const computerName = projectComputers?.find(({ computerId }) => computerId === ref.computerId)?.name ?? ref.computerId;
    return <PaneErrorBoundary name="tab:hosted-project">
      <WebHostedProjectSurface projectRef={ref} computerName={computerName} active={active} tabId={win.id} />
    </PaneErrorBoundary>;
  }
  const surface = resolveTabSurface(ref, surfaces);
  if (!surface || (surface.flag && !isFlagOn(surface.flag))) {
    return <EmptyState icon={LayoutGrid} title="This page isn't available" description="It may be turned off for your account, or not installed in this version."
      actions={surface?.page && back ? <Button tone="studio" variant="secondary" size="sm" onClick={back}>Back to app</Button> : undefined} />;
  }
  const Surface = surface.component;
  return <PaneErrorBoundary name={`tab:${surface.id}`}><Surface tabId={win.id} tabRef={ref} active={active} onBack={surface.page ? back ?? undefined : undefined} /></PaneErrorBoundary>;
}

/**
 * One Web Studio tab body. Built-in paths render through their dedicated surface here,
 * or through the registry for other `__name__` paths (R25).
 */
/** `warm`: a recent Terminal tab that stays attached while inactive, so switching back is instant (6.5). */
export function WebTabSurface({ win, chat, active, warm = false, computerLabel, projectComputers }: {
  win: AppWindow;
  chat?: ChatState;
  active: boolean;
  warm?: boolean;
  /** The computer this Studio runs on, for the Chat's context row and approval caption. */
  computerLabel?: string;
  projectComputers?: readonly StudioFolderBrowserComputer[];
}) {
  const openWindow = useWindowManager((s) => s.openWindow);
  // Figma 3b.1 hint row summary ("2 panes · fix-ci"): the panes fill it once they know their count.
  const [summarySlot, setSummarySlot] = useState<HTMLElement | null>(null);
  const outerChrome = useContext(StudioPaneChromeContext);
  const terminalChrome = useMemo(() => (outerChrome ? { ...outerChrome, summarySlot, windowId: win.id } : null), [outerChrome, summarySlot, win.id]);
  const onOpenApp = useCallback((name: string, path: string) => {
    // View destinations leave Studio through its own store; the shared bridge only knows Desktop/Canvas modes.
    const target = normalizeAppBridgeLaunchPath(path);
    if (target === STUDIO_DESTINATION_PATH) return;
    if (target === OS_VIEW_DESTINATION_PATHS.desktop) { useWebStudioShell.getState().setView("desktop"); return; }
    if (target === OS_VIEW_DESTINATION_PATHS.canvas) { useWebStudioShell.getState().setView("canvas"); return; }
    routeAppBridgeLaunch(name, path, (n, p) => openWindow(n, p, 0));
  }, [openWindow]);
  if (win.path.startsWith("__terminal__")) {
    return (
      <div className="st-terminal-pane">
      <div className="st-terminal-pane-body">
      <StudioPaneChromeContext.Provider value={terminalChrome}>
      <TerminalApp
        sharedScopeId={win.sharedTerminalScopeId ?? null}
        launchTargetId={win.id}
        layoutId={win.terminalLayoutId}
        persistence={win.terminalPersistence ?? "durable"}
        embeddedChrome
        sessionList={false}
        // A tab that isn't shown keeps its layout but no panes, so it opens no /ws/terminal/tab until shown.
        suspended={!active && !warm}
      />
      </StudioPaneChromeContext.Provider>
      </div>
      {/* Figma 3b.1 pane hints: the Herdr pane keys under the panes. */}
      <StudioPaneHints extra={webStudioTerminalHints(isMacPlatform())} summarySlot={setSummarySlot} />
      </div>
    );
  }
  if (win.path === "__file-browser__") return <FileBrowser windowId={win.id} />;
  if (win.path === "__editor__") return <WebEditorWorkspace />;
  if (win.path === "__preview-window__") return <PreviewWindow />;
  if (win.path === "__activity-monitor__") return <ActivityMonitorApp />;
  if (win.path === "__chat__") return chat ? <WebChatSurface chat={chat} active={active} visible={active} computerLabel={computerLabel} /> : null;
  // Remote browser surfaces (Browser, Cloud desktop): a registered built-in first (the WS-9 Browser app, which follows
  // the run a card's Open window names, 84.4), as Web Desktop and Web Canvas resolve it; else AppViewer's streamed view.
  if (remoteBrowserSurfaceForPath(win.path)) {
    return (
      <RegisteredBuiltinSurface windowId={win.id} path={win.path} title={win.title} active={active} visible={active} mobile={false}
        presentation="desktop" close={() => useWindowManager.getState().closeWindow(win.id)}
        fallback={<AppViewer path={win.path} active={active} onOpenApp={onOpenApp} visible={active} />} />
    );
  }
  // A shared item's window (`__shared__:<ref>`, ENG-767) renders through the registered `{ kind: "shared" }` surface.
  if (win.path.startsWith(WEB_HOSTED_PROJECT_WINDOW_PREFIX) || isStudioBuiltinPath(win.path)
    || parseStudioSharedPath(win.path) || webOwnerSpaceWindowRef(win.path, "local")) {
    return <RegisteredSurface win={win} active={active} projectComputers={projectComputers} />;
  }
  return <AppViewer path={win.path} active={active} sharedAppTarget={win.sharedAppTarget} onOpenApp={onOpenApp} visible={active} />;
}
