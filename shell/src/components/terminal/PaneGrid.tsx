"use client";

import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "./terminal-input-event";
import { ContextMenu, isMacPlatform, presenceActivity, presencePaneAction, StudioPaneHeader, studioPaneThemeChoices, studioPaneXtermTheme, terminalPaneMenuSections, webTerminalPaneMenuKeys } from "@matrix-os/ui/studio";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import { dispatchTerminalPaneAction } from "./terminal-pane-actions";
import { PaneControlsHostContext, StudioPaneChromeContext, type StudioPaneChrome } from "./studio-pane-chrome";
import { TerminalPane } from "./TerminalPane";
import { isHerdrRefKey } from "./herdr-shell-session";
import { dividerStyle, layoutPaneTree, slotStyle, splitKey, type PaneDivider, type PaneLeaf } from "./pane-grid-layout";
import type { TerminalPaneOwnership } from "./terminal-pane-types";
import type { PaneNode } from "@/stores/terminal-store";
import type { Theme } from "@/hooks/useTheme";
import { useTerminalSettings } from "@/stores/terminal-settings";
import { getTerminalThemePreset } from "./terminal-themes";

interface PaneGridProps {
  paneTree: PaneNode;
  /** Shows only this pane, over the others; they stay mounted (and attached) behind it. */
  zoomedPaneId?: string | null;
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

/**
 * Herdr parity: every pane renders in one flat layer keyed by pane id, positioned from the tree. Splitting,
 * closing or zooming a pane never re-parents the others, so their TerminalPane (xterm, scrollback, socket and
 * write lease) stays mounted. Only a pane that leaves the tree unmounts.
 */
export function PaneGrid({ paneTree, zoomedPaneId = null, theme, focusedPaneId, focusRequestId = 0, onFocusPane, onSessionAttached, shouldCachePane, shouldDestroyPane, allowRemoteResize = true, suppressNativeKeyboard = false, ownership, canvasZoom = 1, unavailableSessionIds = [], onRecoverSession, onSessionEnded }: PaneGridProps) {
  const studioChrome = useContext(StudioPaneChromeContext);
  const gridRef = useRef<HTMLDivElement>(null);
  // Divider drags: a live, local ratio per split (the tree's ratio until dragged).
  const [dragRatios, setDragRatios] = useState<Record<string, number>>({});
  const { slots, dividers } = layoutPaneTree(paneTree, (node) => dragRatios[splitKey(node)] ?? node.ratio);
  const zoomed = slots.length > 1 && slots.some(({ leaf }) => leaf.id === zoomedPaneId) ? zoomedPaneId : null;
  const split = slots.length > 1 && !zoomed;
  const focusedLeaf = slots.find(({ leaf }) => leaf.id === focusedPaneId)?.leaf ?? slots[0]?.leaf;
  const focusedTitle = studioChrome ? studioChrome.titleOf(focusedLeaf?.sessionId) ?? "Terminal" : null;
  const summary = focusedTitle ? (split ? `${slots.length} panes · ${focusedTitle}` : focusedTitle) : null;

  const startDividerDrag = (event: React.MouseEvent, divider: PaneDivider) => {
    event.preventDefault();
    const grid = gridRef.current?.getBoundingClientRect();
    if (!grid) return;
    const row = divider.direction === "horizontal";
    const start = row ? grid.left + divider.rect.x * grid.width : grid.top + divider.rect.y * grid.height;
    const size = row ? divider.rect.w * grid.width : divider.rect.h * grid.height;
    if (size <= 0) return;
    const onMouseMove = (ev: MouseEvent) => {
      const ratio = Math.max(0.15, Math.min(0.85, ((row ? ev.clientX : ev.clientY) - start) / size));
      // Keep only splits still in the tree, so closed splits leave no entries behind.
      setDragRatios((current) => {
        const live = new Set(layoutPaneTree(paneTree).dividers.map((d) => d.key));
        const next: Record<string, number> = {};
        for (const [key, value] of Object.entries(current)) if (live.has(key)) next[key] = value;
        next[divider.key] = ratio;
        return next;
      });
    };
    const onMouseUp = () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  };

  // In Studio the 8 px between pane cards is the Studio surface, never the Terminal app's dark body (Figma 3b.1/4.1).
  return (<>
    {summary && studioChrome?.summarySlot ? createPortal(summary, studioChrome.summarySlot) : null}
    <div ref={gridRef} className={studioChrome ? "flex-1 min-h-0 min-w-0 overflow-hidden st-pane-grid" : "flex-1 min-h-0 min-w-0 overflow-hidden"} style={{ position: "relative" }}>
      {slots.map(({ leaf, rect }) => {
        // Zoom shows one pane over the grid; the rest keep their size and stay mounted, hidden (Herdr zoom).
        const hidden = zoomed !== null && leaf.id !== zoomed;
        return (
          <PaneSlot
            key={leaf.id}
            node={leaf}
            style={{ position: "absolute", ...slotStyle(leaf.id === zoomed ? { x: 0, y: 0, w: 1, h: 1 } : rect), zIndex: leaf.id === zoomed ? 1 : undefined, visibility: hidden ? "hidden" : undefined }}
            hidden={hidden}
            split={split}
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
      })}
      {zoomed ? null : dividers.map((divider) => (
        // react-doctor-disable-next-line react-doctor/no-static-element-interactions -- presentational pointer-only resize affordance: the 4px gutter starts a mouse/pointer drag to repan the split. It carries no control semantics, has no keyboard equivalent (panes auto-fit on resize), and adding an interactive role would require a non-trivial keyboard-resize behavior change out of scope for this pass.
        <div
          key={divider.key}
          data-pane-divider=""
          className="hover:opacity-100 opacity-50 transition-opacity"
          style={{ position: "absolute", ...dividerStyle(divider), cursor: divider.direction === "horizontal" ? "col-resize" : "row-resize", background: studioChrome ? "transparent" : "var(--border)" }}
          onMouseDown={(event) => startDividerDrag(event, divider)}
        />
      ))}
    </div>
  </>);
}

interface PaneSlotProps {
  node: PaneLeaf;
  style: CSSProperties;
  hidden: boolean;
  split: boolean;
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
function StudioPaneFrame({ chrome, paneId, sessionId, cwd, focused, split, paneLook, children }: { chrome: StudioPaneChrome; paneId: string; sessionId?: string; cwd?: string; focused: boolean; split: boolean; paneLook: ReturnType<NonNullable<StudioPaneChrome["themeOf"]>>; children: ReactNode }) {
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
  const accountThemeId = useTerminalSettings((state) => state.account?.themeId);
  const localThemeId = useTerminalSettings((state) => state.themeId);
  const defaultName = accountThemeId
    ? BUILTIN_TERMINAL_THEMES.find(({ id }) => id === accountThemeId)?.name ?? "Account look"
    : localThemeId === "system" ? "App theme" : getTerminalThemePreset(localThemeId).label;
  // Figma 19.5 pane menu on right-click (and Shift+F10): this pane's own actions.
  const menu = terminalPaneMenuSections({
    splitRight: () => dispatchTerminalPaneAction(paneId, { type: "split", direction: "right" }),
    splitDown: () => dispatchTerminalPaneAction(paneId, { type: "split", direction: "down" }),
    rename: canRename ? () => setRenameRequest((n) => n + 1) : undefined,
    clearScrollback: () => window.dispatchEvent(new CustomEvent<TerminalInputEventDetail>(TERMINAL_INPUT_EVENT, { detail: { paneId, action: "clear" } })),
    close: () => dispatchTerminalPaneAction(paneId, { type: "close" }),
    theme: paneLook && { ...paneLook, defaultName, choices: studioPaneThemeChoices },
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
        title={chrome.titleOf(sessionId) ?? "Terminal"} path={paneDirectory(chrome.cwdOf?.(sessionId) ?? cwd)} computer={chrome.computer} focused={focused} controlsRef={setControlsHost}
        onRename={canRename ? (name) => chrome.rename!(sessionId!, name) : undefined}
        renameRequest={renameRequest}
        onClose={split ? () => dispatchTerminalPaneAction(paneId, { type: "close" }) : undefined}
        agent={presence?.agent} status={presence && (presence.agent || presence.status !== "idle") ? presence.status : undefined} activity={presenceActivity(presence)}
        statusStale={presence?.stale} statusExplain={presence?.explain} children={presence?.children} action={presencePaneAction(presence)}
      />
      {controlsHost && sessionId && chrome.shareControl ? createPortal(chrome.shareControl(sessionId), controlsHost) : null}
      {sessionId ? chrome.paneOverlay?.(sessionId, paneId, chrome.windowId) : null}
      <PaneControlsHostContext.Provider value={controlsHost}>
        <ContextMenu sections={menu} label="Pane">
          <div className="st-terminal-pane-body">{children}</div>
        </ContextMenu>
      </PaneControlsHostContext.Provider>
    </div>
  );
}

function PaneSlot({ node, style, hidden, split, theme, focusedPaneId, focusRequestId = 0, onFocusPane, onSessionAttached, shouldCachePane, shouldDestroyPane, allowRemoteResize = true, suppressNativeKeyboard = false, ownership, canvasZoom = 1, unavailableSessionIds, onRecoverSession, onSessionEnded }: PaneSlotProps) {
  const studioChrome = useContext(StudioPaneChromeContext);
  const focused = focusedPaneId === node.id;
  const paneLook = studioChrome?.themeOf?.(node.sessionId);
  const frame = (content: ReactNode) => (studioChrome
    ? <StudioPaneFrame chrome={studioChrome} paneId={node.id} sessionId={node.sessionId} cwd={node.cwd} focused={focused} split={split} paneLook={paneLook}>{content}</StudioPaneFrame>
    : content);
  return (
    <div
      data-pane-slot={node.id}
      aria-hidden={hidden || undefined}
      className="min-h-0 min-w-0"
      data-terminal-session={node.sessionId}
      style={{
        ...style,
        // In Studio the pane card draws its own border and focus (Figma 3b.1 / 4.1).
        boxShadow: studioChrome ? undefined : focused
          ? "inset 0 0 0 2px var(--primary), inset 0 0 0 3px color-mix(in srgb, var(--background) 68%, transparent)"
          : "inset 0 0 0 1px color-mix(in srgb, var(--border) 62%, transparent)",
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
          paneTheme={studioPaneXtermTheme(paneLook?.overrideId)}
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
