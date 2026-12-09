import { useState, type ReactNode } from "react";
import { StudioPaneHeader, StudioPaneHints, type StudioComputerIconKind } from "@matrix-os/ui/studio";
import type { MachineConnection } from "@matrix-os/ui/studio";
import { StudioPaneControlsHostContext, StudioPaneFindRequestContext } from "./studio-pane-context";
import { EndTerminalConfirm } from "./EndTerminalDialog";
import type { TerminalPresence } from "./terminal-presence";

export interface StudioTerminalPaneProps {
  title: string;
  cwd?: string | null;
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection };
  onClose: () => void;
  children: ReactNode;
  /** Herdr F2: renames the terminal; omitted where renaming is unavailable. */
  onRename?: (name: string) => void;
  renameRequest?: number;
  /** Herdr Cmd+F: grows per request; the terminal opens its find bar. */
  findRequest?: number;
  /** The Studio tab: its Cmd+W "End?" confirm shows in this pane. */
  tabId?: string;
  /** Herdr presence: the agent's mark, status and what it is doing, in the header. */
  presence?: TerminalPresence | null;
}

/**
 * A Studio terminal pane (D42, Figma 3b.1 `3035:1000`): the shared pane header (title, directory, computer, the
 * terminal's own pane controls portaled into its slot, close) and the Herdr pane keys below. The Studio sidebar
 * stays the session navigator.
 */
export function StudioTerminalPane({ title, cwd, computer, onClose, children, onRename, renameRequest, findRequest = 0, tabId, presence }: StudioTerminalPaneProps) {
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  return (
    <div className="st-terminal-pane">
      <StudioPaneHeader title={title} path={cwd} computer={computer} controlsRef={setControlsHost} onClose={onClose} onRename={onRename} renameRequest={renameRequest} agent={presence?.agent} status={presence?.agent || presence?.status !== "idle" ? presence?.status : undefined} activity={presence?.activity} children={presence?.children} />
      <StudioPaneControlsHostContext.Provider value={controlsHost}>
        <StudioPaneFindRequestContext.Provider value={findRequest}>
          <div className="st-terminal-pane-body">
            {children}
            {tabId ? <EndTerminalConfirm tabId={tabId} onEnded={onClose} /> : null}
          </div>
        </StudioPaneFindRequestContext.Provider>
      </StudioPaneControlsHostContext.Provider>
      <StudioPaneHints summary={title} />
    </div>
  );
}
