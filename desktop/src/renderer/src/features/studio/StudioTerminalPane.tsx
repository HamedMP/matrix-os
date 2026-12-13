import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useDesktopFlagLookup } from "./use-desktop-studio-flags";
import { presencePaneAction, StudioPaneHeader, StudioPaneHints, type StudioComputerIconKind } from "@matrix-os/ui/studio";
import { useComputerBinding } from "@matrix-os/ui/computers";
import type { MachineConnection } from "@matrix-os/ui/studio";
import { StudioPaneActionsContext, StudioPaneControlsHostContext, StudioPaneDescribeContext, StudioPaneFindRequestContext, type StudioPaneDescription } from "./studio-pane-context";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { captureTerminalPaneClose, currentStudioTerminalTab, requestTerminalPaneClose, STUDIO_CAPTURE_TERMINAL_CLOSE, STUDIO_CLOSE_TERMINAL_PANE, type StudioCaptureTerminalClose, type StudioCloseRequest, type StudioPaneCloseOrigin } from "./close-focused-terminal";
import { EndTerminalConfirm } from "./EndTerminalDialog";
import { presenceActivity, presenceStale, type TerminalPresence } from "./terminal-presence";

export interface StudioTerminalPaneProps {
  title: string;
  cwd?: string | null;
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection };
  onClose: () => void;
  onOpenFolder?: () => void;
  children: ReactNode;
  /** Herdr F2: renames the terminal; omitted where renaming is unavailable. */
  onRename?: (name: string) => void;
  renameRequest?: number;
  /** Herdr Cmd+F: grows per request; the terminal opens its find bar. */
  findRequest?: number;
  /** The Studio tab: its Cmd+W "End?" confirm shows in this pane. */
  tabId?: string;
  /** The restored Terminal aggregate keeps selection in its own session navigator. */
  closeOrigin?: StudioPaneCloseOrigin;
  /** Herdr presence: the agent's mark, status and what it is doing, in the header. */
  presence?: TerminalPresence | null;
  /** Each terminal's header facts, for split panes (each gets its own header, Figma 3b.1). */
  describe?: (terminal: string) => StudioPaneDescription;
  /** The embedded Herdr tree supplies the visible pane header and toolbar. */
  sharedChrome?: boolean;
}

/**
 * A Studio terminal pane (D42, Figma 3b.1 `3035:1000`): the shared pane header (title, directory, computer, the
 * terminal's own pane controls portaled into its slot, close) and the Herdr pane keys below. The Studio sidebar
 * stays the session navigator.
 */
export function StudioTerminalPane({ title, cwd, computer, onClose, onOpenFolder, children, onRename, renameRequest, findRequest = 0, tabId, closeOrigin, presence, describe, sharedChrome = false }: StudioTerminalPaneProps) {
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  const binding = useComputerBinding();
  const flagOn = useDesktopFlagLookup();
  const closePane = (intent: StudioCloseRequest["intent"], terminal?: string) => {
    const tab = tabId ? currentStudioTerminalTab(tabId) : undefined;
    if (!tab) return false;
    requestTerminalPaneClose(tab, onClose, intent, describe, closeOrigin, binding.status === "bound" ? binding.binding : undefined, terminal);
    return true;
  };
  const handleClose = useEffectEvent((event: Event) => {
    const request = (event as CustomEvent<StudioCloseRequest>).detail;
    if (!tabId || request?.tabId !== tabId) return;
    // Hamed 2026-12-13: ⌘W closes like the tab's ×, so the view goes and the terminal keeps running; ⌘⇧W ends the
    // focused pane's terminal with its foreground proof.
    const intent = request.intent === "end" && flagOn("studio_v2_terminals") ? "focused-end" : request.intent;
    if (closePane(intent, request.terminal)) event.preventDefault();
  });
  const handleCapture = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent<StudioCaptureTerminalClose>).detail;
    const tab = tabId ? currentStudioTerminalTab(tabId) : undefined;
    if (!tab || tab.sharedScopeId || !detail?.terminal) return;
    const captured = captureTerminalPaneClose(tab, onClose, closeOrigin, detail.terminal);
    if (captured) detail.add(tab.id, captured.closeView);
  });
  useEffect(() => {
    const listener = (event: Event) => handleClose(event);
    const capture = (event: Event) => handleCapture(event);
    window.addEventListener(STUDIO_CLOSE_TERMINAL_PANE, listener);
    window.addEventListener(STUDIO_CAPTURE_TERMINAL_CLOSE, capture);
    return () => {
      window.removeEventListener(STUDIO_CLOSE_TERMINAL_PANE, listener);
      window.removeEventListener(STUDIO_CAPTURE_TERMINAL_CLOSE, capture);
    };
  }, []);
  // Split: the panes carry their own headers, so the tab-level one steps aside.
  const split = useStudioPaneTrees((state) => (tabId ? state.trees[tabId]?.tab.root.type === "split" : false)) && Boolean(describe);
  const endPane = tabId ? (terminal: string) => { closePane("end", terminal); } : undefined;
  return (
    <div className="st-terminal-pane">
      {split || sharedChrome ? null : <StudioPaneHeader title={title} path={presence?.cwd ?? cwd} statusStale={presenceStale(presence)} statusExplain={presence?.explain} computer={computer} controlsRef={setControlsHost} onClose={onClose} onOpenFolder={onOpenFolder} onRename={onRename} renameRequest={renameRequest} agent={presence?.agent} status={presence?.agent || presence?.status !== "idle" ? presence?.status : undefined} activity={presenceActivity(presence)} children={presence?.children} action={presencePaneAction(presence)} />}
      <StudioPaneDescribeContext.Provider value={describe ?? null}>
      <StudioPaneControlsHostContext.Provider value={controlsHost}>
        <StudioPaneFindRequestContext.Provider value={findRequest}>
          <StudioPaneActionsContext.Provider value={sharedChrome ? { title, hideTab: onClose, endPane, rename: onRename, renameRequest } : null}>
          <div className="st-terminal-pane-body">
            {children}
            {tabId && !split ? <EndTerminalConfirm tabId={tabId} /> : null}
          </div>
          </StudioPaneActionsContext.Provider>
        </StudioPaneFindRequestContext.Provider>
      </StudioPaneControlsHostContext.Provider>
      </StudioPaneDescribeContext.Provider>
      {sharedChrome ? null : <StudioPaneHints summary={title} />}
    </div>
  );
}
