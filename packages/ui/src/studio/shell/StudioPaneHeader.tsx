import { SquareTerminal, X } from "lucide-react";
import type { StudioComputerIconKind, StudioStatusKind } from "../icon-map.js";
import { IconButton } from "../primitives/IconButton.js";
import { MachineChip } from "../primitives/MachineChip.js";
import { Status } from "../primitives/Status.js";
import { formatShortcut, isMacPlatform, type MachineConnection } from "../primitives/primitive-model.js";

export interface StudioPaneHeaderProps {
  title: string;
  /** "~/matrix-os · fix-ci": directory and branch, in faint mono. */
  path?: string | null;
  /** The pane's one status lane; without one the terminal glyph leads. */
  status?: StudioStatusKind;
  computer?: { name: string; kind: StudioComputerIconKind; connection: MachineConnection };
  /** The pane's own controls (split, zoom, more) render into this slot. */
  controlsRef?: (element: HTMLElement | null) => void;
  focused?: boolean;
  onClose?: () => void;
}

/** Figma Pane header `3034:845` (3b.1): status, title, path, computer chip, pane controls, close. */
export function StudioPaneHeader({ title, path, status, computer, controlsRef, focused, onClose }: StudioPaneHeaderProps) {
  return (
    <div className="st-pane-header" role="group" aria-label={`${title} pane`} data-focused={focused ? "true" : undefined}>
      {status ? <Status status={status} /> : <SquareTerminal className="st-pane-header-glyph" aria-hidden strokeWidth={1.75} />}
      <span className="st-pane-header-title">{title}</span>
      {path ? <span className="st-pane-header-context">{path}</span> : null}
      <span className="st-pane-header-spacer" />
      {computer ? <MachineChip name={computer.name} kind={computer.kind} connection={computer.connection} /> : null}
      <span className="st-pane-header-controls" ref={controlsRef} />
      {onClose ? <IconButton icon={X} label="Close pane" onClick={onClose} /> : null}
    </div>
  );
}

/**
 * The pane keys under the panes (Figma "Pane hints" `3035:638`). Keys follow the Herdr keymap
 * (spec 2706 "Shortcuts (macOS)", `packages/contracts/src/terminal-keyboard.ts`): ⌘⌥ arrows move focus.
 */
export function studioPaneHints(mac = isMacPlatform()): Array<{ keys: string; label: string }> {
  return [
    { keys: formatShortcut("Mod+D", mac), label: "split right" },
    { keys: formatShortcut("Mod+Shift+D", mac), label: "split down" },
    { keys: `${formatShortcut("Mod+Alt", mac)}${mac ? "" : "+"}←→`, label: "move focus" },
    { keys: formatShortcut("Mod+Shift+Enter", mac), label: "zoom pane" },
  ];
}

export function StudioPaneHints({ summary, mac }: { summary?: string; mac?: boolean }) {
  return (
    <div className="st-pane-hints" role="note" aria-label="Pane keys">
      {studioPaneHints(mac).map((hint) => <span key={hint.label}>{`${hint.keys} ${hint.label}`}</span>)}
      <span className="st-pane-hints-spacer" />
      {summary ? <span>{summary}</span> : null}
    </div>
  );
}
