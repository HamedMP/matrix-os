import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { presencePaneAction, StudioPaneHeader, StudioPaneHints, type StudioComputerIconKind } from "@matrix-os/ui/studio";
import type { MachineConnection } from "@matrix-os/ui/studio";
import { StudioPaneActionsContext, StudioPaneControlsHostContext, StudioPaneDescribeContext, StudioPaneFindRequestContext, type StudioPaneDescription } from "./studio-pane-context";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { useTabs } from "../../stores/tabs";
import { requestTerminalPaneClose, STUDIO_CLOSE_TERMINAL_PANE, type StudioPaneCloseOrigin } from "./close-focused-terminal";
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
  const handleClose = useEffectEvent((event: Event) => {
    if (!tabId || (event as CustomEvent<unknown>).detail !== tabId) return;
    const tab = useTabs.getState().tabs.find((item) => item.id === tabId);
    if (!tab) return;
    event.preventDefault();
    requestTerminalPaneClose(tab, onClose, describe, closeOrigin);
  });
  useEffect(() => {
    const listener = (event: Event) => handleClose(event);
    window.addEventListener(STUDIO_CLOSE_TERMINAL_PANE, listener);
    return () => window.removeEventListener(STUDIO_CLOSE_TERMINAL_PANE, listener);
  }, []);
  // Split: the panes carry their own headers, so the tab-level one steps aside.
  const split = useStudioPaneTrees((state) => (tabId ? state.trees[tabId]?.tab.root.type === "split" : false)) && Boolean(describe);
  return (
    <div className="st-terminal-pane">
      {split || sharedChrome ? null : <StudioPaneHeader title={title} path={presence?.cwd ?? cwd} statusStale={presenceStale(presence)} statusExplain={presence?.explain} computer={computer} controlsRef={setControlsHost} onClose={onClose} onOpenFolder={onOpenFolder} onRename={onRename} renameRequest={renameRequest} agent={presence?.agent} status={presence?.agent || presence?.status !== "idle" ? presence?.status : undefined} activity={presenceActivity(presence)} children={presence?.children} action={presencePaneAction(presence)} />}
      <StudioPaneDescribeContext.Provider value={describe ?? null}>
      <StudioPaneControlsHostContext.Provider value={controlsHost}>
        <StudioPaneFindRequestContext.Provider value={findRequest}>
          <StudioPaneActionsContext.Provider value={sharedChrome ? { title, hideTab: onClose, rename: onRename, renameRequest } : null}>
          <div className="st-terminal-pane-body">
            {children}
            {tabId ? <EndTerminalConfirm tabId={tabId} rowOnly={split} onEnded={onClose} /> : null}
          </div>
          </StudioPaneActionsContext.Provider>
        </StudioPaneFindRequestContext.Provider>
      </StudioPaneControlsHostContext.Provider>
      </StudioPaneDescribeContext.Provider>
      {sharedChrome ? null : <StudioPaneHints summary={title} />}
    </div>
  );
}
