import { useState, type ReactNode } from "react";
import { SquareTerminal, X } from "lucide-react";
import { IconButton, MachineChip, type StudioComputerIconKind } from "@matrix-os/ui/studio";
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
 * A Studio terminal pane (D42, Figma 3b.1 `3035:1000`): one header with the session title, its directory and
 * computer, the terminal's own pane controls (portaled into the slot) and one close action. The Studio sidebar
 * stays the session navigator.
 */
export function StudioTerminalPane({ title, cwd, computer, onClose, children }: StudioTerminalPaneProps) {
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  return (
    <div className="st-terminal-pane">
      <div className="st-pane-header" role="group" aria-label={`${title} pane`}>
        <SquareTerminal className="st-pane-header-glyph" aria-hidden strokeWidth={1.75} />
        <span className="st-pane-header-title">{title}</span>
        {cwd ? <span className="st-pane-header-context">{cwd}</span> : null}
        <span className="st-pane-header-spacer" />
        <MachineChip name={computer.name} kind={computer.kind} connection={computer.connection} />
        <span className="st-pane-header-controls" ref={setControlsHost} />
        <IconButton icon={X} label="Close pane" onClick={onClose} />
      </div>
      <StudioPaneControlsHostContext.Provider value={controlsHost}>
        <div className="st-terminal-pane-body">{children}</div>
      </StudioPaneControlsHostContext.Provider>
    </div>
  );
}
