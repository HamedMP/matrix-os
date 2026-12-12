import { useWindowManager } from "@/hooks/useWindowManager";
import { AppWindowResizeControls } from "../window/AppWindowResizeControls";
import { useCallback, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { WindowChromeProvider, type WindowChrome } from "@matrix-os/ui/desktop";
import type { ChatState } from "@/hooks/useChatState";
import type { AppWindow } from "@/hooks/useWindowManager";
import type { DockConfig } from "@/stores/desktop-config";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { cn } from "@/lib/utils";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ActivityMonitorApp } from "@/components/system-activity/ActivityMonitorApp";
import { AppViewer } from "@/components/AppViewer";
import { publishingAppSlugFromPath } from "@/components/app-viewer-helpers";
import { AppSiteButton } from "@/components/app-sites/AppSiteButton";
import { ChatApp } from "@/components/ChatApp";
import { WebEditorWorkspace } from "@/components/editor/WebEditorWorkspace";
import { FileBrowser } from "@/components/file-browser/FileBrowser";
import { PreviewWindow } from "@/components/preview-window/PreviewWindow";
import { TerminalApp } from "@/components/terminal/TerminalApp";
import { TrafficLights } from "./DesktopDockControls";
import { WebWindowIdentityHeader } from "./WebWindowIdentityHeader";
import { DesktopAppIcon } from "./WebDesktopSurface";
import "./builtin-surface-mounts";
import { RegisteredBuiltinSurface } from "./ws9-builtins";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { sharedAppWindowPath, sharedAppWindowTitle } from "@/lib/shared-app-target";

export function hasActiveWindowInteraction(
  drag: unknown | null,
  resize: unknown | null,
): boolean {
  return drag !== null || resize !== null;
}

export function desktopWindowTop(y: number, topInset: number): string {
  return `${y + topInset}px`;
}

export function desktopWindowTitleBarStyle(usesTerminalChrome: boolean): CSSProperties {
  const centeredSpacing: CSSProperties = {
    alignItems: "center",
    height: 48,
    paddingTop: 10,
    paddingBottom: 10,
  };

  return usesTerminalChrome ? {
    ...centeredSpacing,
    background: "var(--terminal-drawer-bg)",
    color: "var(--terminal-drawer-fg)",
  } : {
    ...centeredSpacing,
    borderBottom: "1px solid var(--border)",
  };
}

interface DesktopWindowProps {
  win: AppWindow;
  chat?: ChatState;
  dockPosition: DockConfig["position"];
  fullscreenWindowId: string | null;
  workspaceHidden?: boolean;
  interacting: boolean;
  minimizingIds: ReadonlySet<string>;
  onAnimateMinimize: (id: string) => void;
  onCloseWindow: (id: string) => void;
  onDragEnd: () => void;
  onDragMove: (event: PointerEvent) => void;
  onDragStart: (id: string, event: PointerEvent) => void;
  onFocusWindow: (id: string) => void;
  onOpenWindow: (name: string, path: string) => void;
  onResizeInteractionChange: (active: boolean) => void;
  onToggleFullscreen: (id: string) => void;
  topInset?: number;
  /** WS-9 `studio_v2_ws9`: the Figma 8.3 identity header; `subtitle` names the computer once known. */
  studioChrome?: { subtitle?: string | null };
}

export function DesktopWindow({
  win,
  chat,
  dockPosition,
  fullscreenWindowId,
  workspaceHidden = false,
  interacting,
  minimizingIds,
  onAnimateMinimize,
  onCloseWindow,
  onDragEnd,
  onDragMove,
  onDragStart,
  onFocusWindow,
  onOpenWindow,
  onResizeInteractionChange,
  onToggleFullscreen,
  topInset = 0,
  studioChrome,
}: DesktopWindowProps) {
  const onAppOpen = useCallback((name: string, path: string) => routeAppBridgeLaunch(name, path, onOpenWindow), [onOpenWindow]);
  const onSharedAppOpen = useCallback((target: CollaborativeAppDirectoryItem) => {
    useWindowManager.getState().openWindow(
      sharedAppWindowTitle(target), sharedAppWindowPath(target), 0, { sharedAppTarget: target },
    );
  }, []);
  const focusedWindowId = useWindowManager((state) => state.focusedWindowId);
  const isFullscreen = win.id === fullscreenWindowId;
  const isMinimizing = minimizingIds.has(win.id);
  const isHidden = workspaceHidden || (win.minimized && !isMinimizing && !isFullscreen);
  const visible = !isHidden && !isMinimizing;
  const active = visible && (isFullscreen || focusedWindowId === win.id);
  const desktopParity = topInset > 0;
  const usesTerminalChrome = win.path.startsWith("__terminal__") && !desktopParity;
  const publishingSlug = publishingAppSlugFromPath(win.path);
  const windowRef = useRef<HTMLDivElement>(null);
  // D-13: an app that draws the window's controls itself (Files, Figma 36.1) claims them, and the
  // identity header steps aside while it does.
  const [chromeClaimed, setChromeClaimed] = useState(false);
  const claimChrome = useCallback(() => {
    setChromeClaimed(true);
    return () => setChromeClaimed(false);
  }, []);
  const windowChrome = useMemo<WindowChrome | null>(() => (studioChrome ? {
    controls: <TrafficLights onClose={() => onCloseWindow(win.id)} onMinimize={() => onAnimateMinimize(win.id)} onFullscreen={() => onToggleFullscreen(win.id)} />,
    dragHandlers: {
      onPointerDown: (event) => onDragStart(win.id, event as PointerEvent),
      onPointerMove: (event) => onDragMove(event as PointerEvent),
      onPointerUp: onDragEnd,
      onPointerCancel: onDragEnd,
      onDoubleClick: () => onToggleFullscreen(win.id),
    },
    claim: claimChrome,
  } : null), [claimChrome, onAnimateMinimize, onCloseWindow, onDragEnd, onDragMove, onDragStart, onToggleFullscreen, studioChrome, win.id]);

  let dockTargetX = 0;
  let dockTargetY = 0;
  if (isMinimizing) {
    const winCenterX = win.x + win.width / 2;
    const winCenterY = win.y + topInset + win.height / 2;
    if (dockPosition === "left") {
      dockTargetX = -winCenterX;
      dockTargetY = (window.innerHeight / 2) - winCenterY;
    } else if (dockPosition === "right") {
      dockTargetX = window.innerWidth - winCenterX;
      dockTargetY = (window.innerHeight / 2) - winCenterY;
    } else {
      dockTargetX = (window.innerWidth / 2) - winCenterX;
      dockTargetY = window.innerHeight - winCenterY;
    }
  }

  const windowStyle = isFullscreen ? {
    zIndex: SHELL_Z_INDEX.fullscreenWindow,
    // Like Electron Desktop, a maximized app fills to the bottom edge; the launch bar hides meanwhile.
    top: `${topInset}px`,
  } : {
    "--win-x": `${win.x}px`,
    "--win-y": desktopWindowTop(win.y, topInset),
    "--win-w": `${win.width}px`,
    "--win-h": `${win.height}px`,
    zIndex: win.zIndex,
    transformOrigin: isMinimizing
      ? dockPosition === "left" ? "left center"
      : dockPosition === "right" ? "right center"
      : "center bottom"
      : undefined,
    transition: isMinimizing
      ? "transform 500ms cubic-bezier(0.5, 0, 0.7, 0.4), opacity 400ms cubic-bezier(0.4, 0, 1, 1), filter 500ms ease-out"
      : undefined,
    transform: isMinimizing
      ? `translate(${dockTargetX}px, ${dockTargetY}px) scale(0.03) rotate(${dockPosition === "bottom" ? "2deg" : "0deg"})`
      : undefined,
    opacity: isMinimizing ? 0 : undefined,
    filter: isMinimizing ? "blur(2px)" : undefined,
    pointerEvents: isMinimizing ? "none" : undefined,
    display: isHidden ? "none" : undefined,
  } as CSSProperties;

  return (
    <Card
      ref={windowRef}
      inert={!visible}
      data-window-id={win.id}
      data-created-app-surface={publishingSlug ? "true" : undefined}
      className={isFullscreen
        ? "pointer-events-auto fixed inset-0 gap-0 rounded-none border-0 bg-background p-0 overflow-hidden motion-safe:transition-all motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]"
        : cn(
            "app-window pointer-events-auto absolute gap-0 overflow-hidden rounded-none bg-card p-0 shadow-2xl md:rounded-xl",
            usesTerminalChrome ? "border-0" : "border border-border",
          )
      }
      style={windowStyle}
      onMouseDown={() => !isFullscreen && onFocusWindow(win.id)}
    >
      {isFullscreen && desktopParity && win.path === "__chat__" ? null : studioChrome && chromeClaimed ? null : studioChrome ? (
        <WebWindowIdentityHeader
          title={win.title}
          subtitle={studioChrome.subtitle}
          icon={<DesktopAppIcon app={{ name: win.title, path: win.path }} unframed className="size-3.5" />}
          actions={publishingSlug && visible ? <AppSiteButton appSlug={publishingSlug} appName={win.title} portalContainerRef={windowRef} /> : undefined}
          onClose={() => onCloseWindow(win.id)}
          onMinimize={() => onAnimateMinimize(win.id)}
          onZoom={() => onToggleFullscreen(win.id)}
          dragHandlers={{
            onPointerDown: (event) => onDragStart(win.id, event),
            onPointerMove: onDragMove,
            onPointerUp: onDragEnd,
            onPointerCancel: onDragEnd,
          }}
        />
      ) : <CardHeader
        className={cn(
          "relative flex shrink-0 flex-row items-center gap-0 space-y-0 px-4 select-none backdrop-blur-xl md:cursor-grab md:active:cursor-grabbing",
          usesTerminalChrome ? "border-b-0" : "bg-card/85",
        )}
        style={desktopWindowTitleBarStyle(usesTerminalChrome)}
        onPointerDown={(e) => onDragStart(win.id, e)}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
        onDoubleClick={(e) => {
          if (e.target instanceof Element && e.target.closest("button,[role='button'],input,a")) return;
          onToggleFullscreen(win.id);
        }}
      >
        <div className="absolute left-4 z-10">
          <TrafficLights
            onClose={() => onCloseWindow(win.id)}
            onMinimize={() => onAnimateMinimize(win.id)}
            onFullscreen={() => onToggleFullscreen(win.id)}
          />
        </div>
        <div className={publishingSlug ? "w-[116px] shrink-0" : "w-[78px] shrink-0"} aria-hidden />
        <CardTitle className="flex-1 truncate text-center text-xs font-medium text-foreground">
          {win.title}
        </CardTitle>
        <div className={publishingSlug ? "flex w-[116px] shrink-0 justify-end" : "w-[78px] shrink-0"}>
          {publishingSlug && visible ? (
            <div onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
              <AppSiteButton appSlug={publishingSlug} appName={win.title} portalContainerRef={windowRef} />
            </div>
          ) : null}
        </div>
      </CardHeader>}

      <CardContent className="relative flex-1 p-0 min-h-0">
        <WindowChromeProvider value={windowChrome}>
        {win.path.startsWith("__terminal__") ? (
          <TerminalApp
            sharedScopeId={win.sharedTerminalScopeId ?? null}
            launchTargetId={win.id}
            layoutId={win.terminalLayoutId}
            persistence={win.terminalPersistence ?? "durable"}
            embeddedChrome
            desktopParity={desktopParity}
            windowControls={{
              close: () => onCloseWindow(win.id),
              minimize: () => onAnimateMinimize(win.id),
              toggleFullscreen: () => onToggleFullscreen(win.id),
              dragHandleProps: {
                onPointerDown: (event) => onDragStart(win.id, event),
                onPointerMove: onDragMove,
                onPointerUp: onDragEnd,
                onPointerCancel: onDragEnd,
                onDoubleClick: () => onToggleFullscreen(win.id),
              },
            }}
          />
        ) : win.path === "__file-browser__" ? (
          <FileBrowser windowId={win.id} onOpenApp={onOpenWindow} />
        ) : win.path === "__editor__" ? (
          <WebEditorWorkspace />
        ) : win.path === "__preview-window__" ? (
          <PreviewWindow />
        ) : win.path === "__chat__" ? (
          <div className="h-full overflow-hidden">
            {chat && (
              <ChatApp
                agentCreationWindowId={win.id}
                windowControls={isFullscreen && desktopParity ? <TrafficLights onClose={() => onCloseWindow(win.id)}
                  onMinimize={() => onAnimateMinimize(win.id)} onFullscreen={() => onToggleFullscreen(win.id)} /> : undefined}
                collaborationView={chat.collaborationView}
                onOpenSharedChat={chat.openSharedChat}
                onOpenSharedProject={chat.openSharedProject}
                onOpenSharedHome={chat.openSharedHome}
                onOpenSharedApp={onSharedAppOpen}
                filterUnreadOnly={chat.unreadOnly}
                onUnreadFilterChange={chat.setUnreadOnly}
                active={active}
                visible={visible}
                readState={chat.readState}
                displayedThroughSeq={chat.displayedThroughSeq}
                onUpdateReadState={chat.updateReadState}
                messages={chat.messages}
                sessionId={chat.sessionId}
                loadedChatId={chat.loadedChatId}
                botSetupReview={chat.botSetupReview}
                busy={chat.busy}
                activeRunId={chat.activeRunId}
                onAbortCurrent={chat.abortCurrent}
                connected={chat.connected}
                conversations={chat.conversations}
                onNewChat={chat.newChat}
                onSwitchConversation={chat.switchConversation}
                activeConversationTitle={chat.activeConversationTitle}
                onRenameConversation={chat.renameConversation}
                onDeleteConversation={chat.deleteConversation}
                loadNavigationPage={chat.navigationPage}
                searchConversations={chat.searchConversations}
                navigationUpdatedAt={chat.navigationUpdatedAt}
                onArchiveConversation={chat.archiveConversation}
                onRestoreConversation={chat.restoreConversation}
                onListArchivedConversations={chat.listArchivedConversations}
                onArchiveProjectChats={chat.archiveProjectChats}
                onRestoreArchivedChats={chat.restoreArchivedChats}
                sideChatClient={chat.sideChatClient}
                archiveClient={chat.archiveClient}
                chatRowActions={chat.chatRowActions}
                terminalSessionIds={chat.terminalSessionIds}
                onSubmit={chat.submitMessage}
              agentClient={chat.agentClient} agentSummaryClient={chat.agentSummaryClient} authorityKey={chat.authorityKey} gatewayUrl={chat.gatewayUrl} composerIdentity={chat.composerIdentity} isCurrentAuthority={chat.isCurrentAuthority} navigationFresh={chat.navigationFresh} navigationClassifications={chat.navigationClassifications} botEventRevision={chat.botEventRevision} routineOriginChat={chat.routineOriginChat} routineOriginEvents={chat.routineOriginEvents} queuedTurns={chat.queuedTurns} onCancelQueuedTurn={chat.cancelQueuedTurn} onSteerQueuedTurn={chat.steerQueuedTurn} canSteerQueuedTurns={chat.canSteerQueuedTurns} chatProjectId={chat.chatProjectId} chatFileScope={chat.chatFileScope} projectSkillRootAvailable={chat.projectSkillRootAvailable} onSetChatProject={chat.setChatProject} navigationTruncated={chat.navigationTruncated} chatChangeRevision={chat.chatChangeRevision} chatReadStateUpdates={chat.chatReadStateUpdates} chatRunStatusChange={chat.chatRunStatusChange} planAwaitingApproval={chat.planAwaitingApproval}
                onSubmitApproval={chat.submitApproval}
                onRetryTurn={chat.retryTurn}
                browserRetry={chat.browserRetry}
                browserPermissions={chat.browserPermissions}
                onSubmitInput={chat.submitInput}
                providerSelection={chat.providerSelection}
              executionControls={chat.executionControls}
                boundProviderInstanceId={chat.boundProviderInstanceId}
                composerDraftRequest={chat.composerDraftRequest}
                onComposerDraftConsumed={chat.consumeComposerDraft}
              />
            )}
          </div>
        ) : win.path === "__activity-monitor__" ? (
          <ActivityMonitorApp />
        ) : (
          <RegisteredBuiltinSurface windowId={win.id} path={win.path} title={win.title} active={active} visible={visible} mobile={false} presentation="desktop" close={() => onCloseWindow(win.id)} fallback={<AppViewer path={win.path} active={active}
            sharedAppTarget={win.sharedAppTarget} onOpenApp={onAppOpen} visible={visible} />} />
        )}
        </WindowChromeProvider>
        {interacting && (
          <div className="absolute inset-0 z-10" />
        )}
      </CardContent>

      {!isFullscreen && (
        <AppWindowResizeControls win={win} className="hidden md:block"
          onInteractionChange={onResizeInteractionChange} />
      )}
    </Card>
  );
}
