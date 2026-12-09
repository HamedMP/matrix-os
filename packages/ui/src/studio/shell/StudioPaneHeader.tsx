import { SquareTerminal, X } from "lucide-react";
import { terminalDefaultBindings } from "@matrix-os/contracts";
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

/** Figma writes the command key first ("⌘⇧D", "⌘⌥←→"); elsewhere Ctrl leads ("Ctrl+Shift+D"). */
function paneKeys(binding: string | undefined, mac: boolean, key?: string): string | null {
  if (!binding) return null;
  const parts = binding.split("+");
  const last = key ?? parts.pop()!;
  const mods = ["Meta", "Ctrl", "Alt", "Shift"].filter((mod) => parts.includes(mod));
  const head = mods.length > 0 ? formatShortcut(mods.join("+"), mac) : "";
  const tail = last === "Enter" ? formatShortcut("Enter", mac) : last;
  return mac || !head ? `${head}${tail}` : `${head}+${tail}`;
}

/**
 * The pane keys under the panes (Figma "Pane hints" `3035:638`), read from the Herdr terminal keymap
 * (spec 2706 "Shortcuts (macOS)", `terminalDefaultBindings`), so the hint always names the key that works.
 */
export function studioPaneHints(mac = isMacPlatform()): Array<{ keys: string; label: string }> {
  const bindings = terminalDefaultBindings("mac", mac);
  const hints = [
    { keys: paneKeys(bindings["split-right"], mac), label: "split right" },
    { keys: paneKeys(bindings["split-down"], mac), label: "split down" },
    { keys: paneKeys(bindings["focus-left"], mac, "←→"), label: "move focus" },
    { keys: paneKeys(bindings.fullscreen, mac), label: "zoom pane" },
  ];
  return hints.flatMap((hint) => (hint.keys ? [{ keys: hint.keys, label: hint.label }] : []));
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
