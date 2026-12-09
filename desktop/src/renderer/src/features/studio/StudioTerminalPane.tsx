import { useState, type ReactNode } from "react";
import { StudioPaneHeader, StudioPaneHints, type StudioComputerIconKind } from "@matrix-os/ui/studio";
import type { MachineConnection } from "@matrix-os/ui/studio";
import { StudioPaneControlsHostContext } from "./studio-pane-context";

export interface StudioTerminalPaneProps {
  title: string;
  cwd?: string | null;
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection };
  onClose: () => void;
  children: ReactNode;
}

/**
 * A Studio terminal pane (D42, Figma 3b.1 `3035:1000`): the shared pane header (title, directory, computer, the
 * terminal's own pane controls portaled into its slot, close) and the Herdr pane keys below. The Studio sidebar
 * stays the session navigator.
 */
export function StudioTerminalPane({ title, cwd, computer, onClose, children }: StudioTerminalPaneProps) {
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  return (
    <div className="st-terminal-pane">
      <StudioPaneHeader title={title} path={cwd} computer={computer} controlsRef={setControlsHost} onClose={onClose} />
      <StudioPaneControlsHostContext.Provider value={controlsHost}>
        <div className="st-terminal-pane-body">{children}</div>
      </StudioPaneControlsHostContext.Provider>
      <StudioPaneHints summary={title} />
    </div>
  );
}
