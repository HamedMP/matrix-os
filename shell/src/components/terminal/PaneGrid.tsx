"use client";

import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "./terminal-input-event";
import { ContextMenu, isMacPlatform, presenceActivity, StudioPaneHeader, terminalPaneMenuSections, webTerminalPaneMenuKeys } from "@matrix-os/ui/studio";
import { dispatchTerminalPaneAction } from "./terminal-pane-actions";
import { PaneControlsHostContext, StudioPaneChromeContext, type StudioPaneChrome } from "./studio-pane-chrome";
import { TerminalPane } from "./TerminalPane";
import { isHerdrRefKey } from "./herdr-shell-session";
import type { TerminalPaneOwnership } from "./terminal-pane-types";
import type { PaneNode } from "@/stores/terminal-store";
import type { Theme } from "@/hooks/useTheme";

interface PaneGridProps {
  paneTree: PaneNode;
  theme: Theme;
  focusedPaneId?: string | null;
  focusRequestId?: number;
  onFocusPane?: (paneId: string) => void;
  onSessionAttached?: (paneId: string, sessionId: string) => void;
  shouldCachePane?: (paneId: string) => boolean;
  shouldDestroyPane?: (paneId: string) => boolean | string;
  allowRemoteResize?: boolean;
  suppressNativeKeyboard?: boolean;
  ownership?: TerminalPaneOwnership;
  canvasZoom?: number;
  unavailableSessionIds?: string[];
  onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
  onSessionEnded?: (sessionId: string) => void;
}

export function PaneGrid({ paneTree, theme, focusedPaneId, focusRequestId = 0, onFocusPane, onSessionAttached, shouldCachePane, shouldDestroyPane, allowRemoteResize = true, suppressNativeKeyboard = false, ownership, canvasZoom = 1, unavailableSessionIds = [], onRecoverSession, onSessionEnded }: PaneGridProps) {
  const studioChrome = useContext(StudioPaneChromeContext);
  const leaves = paneLeaves(paneTree);
  const focusedLeaf = leaves.find((leaf) => leaf.id === focusedPaneId) ?? leaves[0];
  const focusedTitle = studioChrome ? studioChrome.titleOf(focusedLeaf?.sessionId) ?? "Terminal" : null;
  const summary = focusedTitle ? (leaves.length > 1 ? `${leaves.length} panes · ${focusedTitle}` : focusedTitle) : null;
  // In Studio the 8 px between pane cards is the Studio surface, never the Terminal app's dark body (Figma 3b.1/4.1).
  return (<>
    {summary && studioChrome?.summarySlot ? createPortal(summary, studioChrome.summarySlot) : null}
    <div className={studioChrome ? "flex-1 min-h-0 min-w-0 overflow-hidden st-pane-grid" : "flex-1 min-h-0 min-w-0 overflow-hidden"}>
      <PaneNodeRenderer
        node={paneTree}
        theme={theme}
        focusedPaneId={focusedPaneId}
        focusRequestId={focusRequestId}
        onFocusPane={onFocusPane}
        onSessionAttached={onSessionAttached}
        shouldCachePane={shouldCachePane}
        shouldDestroyPane={shouldDestroyPane}
        allowRemoteResize={allowRemoteResize}
        suppressNativeKeyboard={suppressNativeKeyboard}
        ownership={ownership}
        canvasZoom={canvasZoom}
        unavailableSessionIds={unavailableSessionIds}
        onRecoverSession={onRecoverSession}
        onSessionEnded={onSessionEnded}
        split={leaves.length > 1}
      />
    </div>
  </>);
}

/** The panes of a tree, in reading order. */
function paneLeaves(node: PaneNode): Array<Extract<PaneNode, { type: "pane" }>> {
  return node.type === "pane" ? [node] : node.children.flatMap((child) => paneLeaves(child));
}

interface PaneNodeRendererProps {
  node: PaneNode;
  theme: Theme;
  focusedPaneId?: string | null;
  focusRequestId?: number;
  onFocusPane?: (paneId: string) => void;
  onSessionAttached?: (paneId: string, sessionId: string) => void;
  shouldCachePane?: (paneId: string) => boolean;
  shouldDestroyPane?: (paneId: string) => boolean | string;
  allowRemoteResize?: boolean;
  suppressNativeKeyboard?: boolean;
  ownership?: TerminalPaneOwnership;
  canvasZoom?: number;
  unavailableSessionIds: string[];
  onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
  onSessionEnded?: (sessionId: string) => void;
}

/** "projects" → "~/projects"; absolute paths stay as they are. */
function paneDirectory(cwd: string | undefined): string | null {
  if (!cwd) return null;
  return cwd.startsWith("/") || cwd.startsWith("~") ? cwd : `~/${cwd}`;
}

/** Figma 3b.1: in Studio each pane carries the shared pane header; its controls portal into the header slot. */
function StudioPaneFrame({ chrome, paneId, sessionId, cwd, focused, split, children }: { chrome: StudioPaneChrome; paneId: string; sessionId?: string; cwd?: string; focused: boolean; split: boolean; children: ReactNode }) {
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  // Rename requests: F2 on the focused pane (chrome) or this pane's own menu, one counter for the header.
  const [renameRequest, setRenameRequest] = useState(0);
  const chromeRename = chrome.renameRequest ?? 0;
  const [seenChromeRename, setSeenChromeRename] = useState(chromeRename);
  if (chromeRename !== seenChromeRename) {
    setSeenChromeRename(chromeRename);
    if (focused && chromeRename > seenChromeRename) setRenameRequest((n) => n + 1);
  }
  const canRename = Boolean(chrome.rename && sessionId);
  const presence = chrome.presenceOf?.(sessionId) ?? null;
  // Figma 19.5 pane menu on right-click (and Shift+F10): this pane's own actions.
  const menu = terminalPaneMenuSections({
    splitRight: () => dispatchTerminalPaneAction(paneId, { type: "split", direction: "right" }),
    splitDown: () => dispatchTerminalPaneAction(paneId, { type: "split", direction: "down" }),
    rename: canRename ? () => setRenameRequest((n) => n + 1) : undefined,
    clearScrollback: () => window.dispatchEvent(new CustomEvent<TerminalInputEventDetail>(TERMINAL_INPUT_EVENT, { detail: { paneId, action: "clear" } })),
    close: () => dispatchTerminalPaneAction(paneId, { type: "close" }),
  }, webTerminalPaneMenuKeys(isMacPlatform()));
  // Herdr Cmd+F: a new request opens the focused pane's find bar (the pane listens for its own input events).
  const findRequest = chrome.findRequest ?? 0;
  const seenFind = useRef(findRequest);
  useEffect(() => {
    if (findRequest <= seenFind.current) { seenFind.current = findRequest; return; }
    seenFind.current = findRequest;
    if (!focused) return;
    window.dispatchEvent(new CustomEvent<TerminalInputEventDetail>(TERMINAL_INPUT_EVENT, { detail: { paneId, action: "search" } }));
  }, [findRequest, focused, paneId]);
  return (
    <div className="st-terminal-pane st-pane-card" data-focused={focused ? "true" : undefined}>
      <StudioPaneHeader
        title={chrome.titleOf(sessionId) ?? "Terminal"} path={paneDirectory(cwd)} computer={chrome.computer} focused={focused} controlsRef={setControlsHost}
        onRename={canRename ? (name) => chrome.rename!(sessionId!, name) : undefined}
        renameRequest={renameRequest}
        onClose={split ? () => dispatchTerminalPaneAction(paneId, { type: "close" }) : undefined}
        agent={presence?.agent} status={presence && (presence.agent || presence.status !== "idle") ? presence.status : undefined} activity={presenceActivity(presence)}
      />
      <PaneControlsHostContext.Provider value={controlsHost}>
        <ContextMenu sections={menu} label="Pane">
          <div className="st-terminal-pane-body">{children}</div>
        </ContextMenu>
      </PaneControlsHostContext.Provider>
    </div>
  );
}

function PaneNodeRenderer({ node, theme, focusedPaneId, focusRequestId = 0, onFocusPane, onSessionAttached, shouldCachePane, shouldDestroyPane, allowRemoteResize = true, suppressNativeKeyboard = false, ownership, canvasZoom = 1, unavailableSessionIds, onRecoverSession, onSessionEnded, split = false }: PaneNodeRendererProps) {
  const studioChrome = useContext(StudioPaneChromeContext);
  if (node.type === "pane") {
    const focused = focusedPaneId === node.id;
    const frame = (content: ReactNode) => (studioChrome
      ? <StudioPaneFrame chrome={studioChrome} paneId={node.id} sessionId={node.sessionId} cwd={node.cwd} focused={focused} split={split}>{content}</StudioPaneFrame>
      : content);
    return (
      <div
        key={node.id}
        className="h-full w-full min-h-0 min-w-0"
        data-terminal-session={node.sessionId}
        style={{
          // In Studio the pane card draws its own border and focus (Figma 3b.1 / 4.1).
          boxShadow: studioChrome ? undefined : focused
            ? "inset 0 0 0 2px var(--primary), inset 0 0 0 3px color-mix(in srgb, var(--background) 68%, transparent)"
            : "inset 0 0 0 1px color-mix(in srgb, var(--border) 62%, transparent)",
          position: "relative",
        }}
      >
        {frame(node.sessionId && unavailableSessionIds.includes(node.sessionId) && isHerdrRefKey(node.sessionId) ? (
          <EndedHerdrSessionPane />
        ) : node.sessionId && unavailableSessionIds.includes(node.sessionId) ? (
          <RecoverableSessionPane
            sessionId={node.sessionId}
            cwd={node.cwd}
            onRecoverSession={onRecoverSession}
          />
        ) : (
          <TerminalPane
            key={node.id}
            paneId={node.id}
            cwd={node.cwd}
            theme={theme}
            isFocused={focused}
            focusRequestId={focusRequestId}
            sessionId={node.sessionId}
            claudeMode={node.claudeMode === true}
            startupCommand={node.startupCommand}
            compatMode={node.compatMode}
            onFocus={onFocusPane}
            onSessionAttached={onSessionAttached}
            onSessionEnded={onSessionEnded}
            shouldCacheOnUnmount={shouldCachePane}
            shouldDestroyOnUnmount={shouldDestroyPane}
            allowRemoteResize={allowRemoteResize}
            suppressNativeKeyboard={suppressNativeKeyboard}
            ownership={ownership}
            canvasZoom={canvasZoom}
          />
        ))}
      </div>
    );
  }

  return (
    <SplitContainer
      direction={node.direction}
      ratio={node.ratio}
      left={node.children[0]}
      right={node.children[1]}
      theme={theme}
      focusedPaneId={focusedPaneId}
      focusRequestId={focusRequestId}
      onFocusPane={onFocusPane}
      onSessionAttached={onSessionAttached}
      shouldCachePane={shouldCachePane}
      shouldDestroyPane={shouldDestroyPane}
      allowRemoteResize={allowRemoteResize}
      suppressNativeKeyboard={suppressNativeKeyboard}
      ownership={ownership}
      canvasZoom={canvasZoom}
      unavailableSessionIds={unavailableSessionIds}
      onRecoverSession={onRecoverSession}
      onSessionEnded={onSessionEnded}
    />
  );
}

interface SplitContainerProps {
  direction: "horizontal" | "vertical";
  ratio: number;
  left: PaneNode;
  right: PaneNode;
  theme: Theme;
  focusedPaneId?: string | null;
  focusRequestId?: number;
  onFocusPane?: (paneId: string) => void;
  onSessionAttached?: (paneId: string, sessionId: string) => void;
  shouldCachePane?: (paneId: string) => boolean;
  shouldDestroyPane?: (paneId: string) => boolean | string;
  allowRemoteResize?: boolean;
  suppressNativeKeyboard?: boolean;
  ownership?: TerminalPaneOwnership;
  canvasZoom?: number;
  unavailableSessionIds: string[];
  onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
  onSessionEnded?: (sessionId: string) => void;
}

function SplitContainer({ direction, ratio, left, right, theme, focusedPaneId, focusRequestId = 0, onFocusPane, onSessionAttached, shouldCachePane, shouldDestroyPane, allowRemoteResize = true, suppressNativeKeyboard = false, ownership, canvasZoom = 1, unavailableSessionIds, onRecoverSession, onSessionEnded }: SplitContainerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- local drag buffer, not a mirror of `ratio`: it is seeded from the prop, then diverges live as the user drags the split divider (setCurrentRatio in onMouseMove). It must NOT stay in sync with `ratio` or the divider would snap back mid-drag; it holds uncommitted pointer-driven layout state.
  const [currentRatio, setCurrentRatio] = useState(ratio);

  const isHorizontal = direction === "horizontal";

  const handleDragStart = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();

    function onMouseMove(ev: MouseEvent) {
      const pos = isHorizontal
        ? (ev.clientX - rect.left) / rect.width
        : (ev.clientY - rect.top) / rect.height;
      setCurrentRatio(Math.max(0.15, Math.min(0.85, pos)));
    }

    function onMouseUp() {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }

    document.body.style.cursor = isHorizontal ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  };

  const firstSize = `${currentRatio * 100}%`;
  const secondSize = `${(1 - currentRatio) * 100}%`;

  return (
    <div
      ref={containerRef}
      className="h-full w-full min-h-0 min-w-0"
      style={{ display: "flex", flexDirection: isHorizontal ? "row" : "column" }}
    >
      <div style={{ [isHorizontal ? "width" : "height"]: firstSize, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
        <PaneNodeRenderer
          split
          node={left}
          theme={theme}
          focusedPaneId={focusedPaneId}
          focusRequestId={focusRequestId}
          onFocusPane={onFocusPane}
          onSessionAttached={onSessionAttached}
          shouldCachePane={shouldCachePane}
          shouldDestroyPane={shouldDestroyPane}
          allowRemoteResize={allowRemoteResize}
          suppressNativeKeyboard={suppressNativeKeyboard}
          ownership={ownership}
          canvasZoom={canvasZoom}
          unavailableSessionIds={unavailableSessionIds}
          onRecoverSession={onRecoverSession}
          onSessionEnded={onSessionEnded}
        />
      </div>
      {/* react-doctor-disable-next-line react-doctor/no-static-element-interactions -- presentational pointer-only resize affordance: the 4px gutter starts a mouse/pointer drag to repan the split. It carries no control semantics, has no keyboard equivalent (panes auto-fit on resize), and adding an interactive role would require a non-trivial keyboard-resize behavior change out of scope for this pass. */}
      <div
        className="shrink-0 hover:opacity-100 opacity-50 transition-opacity"
        style={{ [isHorizontal ? "width" : "height"]: "4px", cursor: isHorizontal ? "col-resize" : "row-resize", background: "var(--border)" }}
        onMouseDown={handleDragStart}
      />
      <div style={{ [isHorizontal ? "width" : "height"]: secondSize, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
        <PaneNodeRenderer
          split
          node={right}
          theme={theme}
          focusedPaneId={focusedPaneId}
          focusRequestId={focusRequestId}
          onFocusPane={onFocusPane}
          onSessionAttached={onSessionAttached}
          shouldCachePane={shouldCachePane}
          shouldDestroyPane={shouldDestroyPane}
          allowRemoteResize={allowRemoteResize}
          suppressNativeKeyboard={suppressNativeKeyboard}
          ownership={ownership}
          canvasZoom={canvasZoom}
          unavailableSessionIds={unavailableSessionIds}
          onRecoverSession={onRecoverSession}
          onSessionEnded={onSessionEnded}
        />
      </div>
    </div>
  );
}

/** An ended Herdr terminal: herdr-core owns it, so Matrix offers no recovery. */
function EndedHerdrSessionPane() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-background p-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="text-sm font-semibold">This Herdr session has ended</div>
        <p className="m-0 text-xs text-muted-foreground">
          Close this pane, or open another session from Herdr sessions in the sidebar.
        </p>
      </div>
    </div>
  );
}

function RecoverableSessionPane({
  sessionId,
  cwd,
  onRecoverSession,
}: {
  sessionId: string;
  cwd: string;
  onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
}) {
  const [recovering, setRecovering] = useState(false);
  const [failed, setFailed] = useState(false);

  const recover = async () => {
    if (recovering || !onRecoverSession) return;
    setRecovering(true);
    setFailed(false);
    const recovered = await onRecoverSession(sessionId, cwd);
    if (!recovered) {
      setFailed(true);
      setRecovering(false);
    }
  };

  return (
    <div className="flex h-full w-full items-center justify-center bg-background p-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="text-sm font-semibold">Session is unavailable</div>
        <p className="m-0 text-xs text-muted-foreground">
          {sessionId} stopped unexpectedly. Matrix will not recreate it without your permission.
        </p>
        <button
          type="button"
          className="rounded-md bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-60"
          disabled={recovering || !onRecoverSession}
          onClick={() => void recover()}
          aria-label={`Recover ${sessionId}`}
        >
          {recovering ? "Recovering..." : "Recover session"}
        </button>
        {failed ? <div role="alert" className="text-xs text-destructive">Recovery failed. Try again.</div> : null}
      </div>
    </div>
  );
}
