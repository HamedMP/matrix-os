import { useState, type KeyboardEvent } from "react";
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
  /** Herdr F2 rename: the new name, trimmed and non-empty. Without it the title is plain text. */
  onRename?: (name: string) => void;
  /** Bumped by the host (F2) to start renaming this pane. */
  renameRequest?: number;
}

const MAX_TERMINAL_NAME = 120;

function PaneTitle({ title, onRename, renameRequest = 0 }: Pick<StudioPaneHeaderProps, "title" | "onRename" | "renameRequest">) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [seenRequest, setSeenRequest] = useState(renameRequest);
  // A new F2 request opens the field (adjusting state during render, not in an effect).
  if (renameRequest !== seenRequest) {
    setSeenRequest(renameRequest);
    if (onRename && renameRequest > seenRequest) { setDraft(title); setEditing(true); }
  }
  if (!editing || !onRename) {
    return <span className="st-pane-header-title" onDoubleClick={onRename ? () => { setDraft(title); setEditing(true); } : undefined}>{title}</span>;
  }
  const commit = () => {
    setEditing(false);
    const next = draft.trim().slice(0, MAX_TERMINAL_NAME);
    if (next && next !== title) onRename(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") { event.preventDefault(); commit(); }
    if (event.key === "Escape") { event.preventDefault(); setEditing(false); }
  };
  return (
    <input
      className="st-pane-header-title st-pane-header-rename"
      aria-label="Terminal name"
      value={draft}
      maxLength={MAX_TERMINAL_NAME}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={commit}
    />
  );
}

/** Figma Pane header `3034:845` (3b.1): status, title, path, computer chip, pane controls, close. */
export function StudioPaneHeader({ title, path, status, computer, controlsRef, focused, onClose, onRename, renameRequest }: StudioPaneHeaderProps) {
  return (
    <div className="st-pane-header" role="group" aria-label={`${title} pane`} data-focused={focused ? "true" : undefined}>
      {status ? <Status status={status} /> : <SquareTerminal className="st-pane-header-glyph" aria-hidden strokeWidth={1.75} />}
      <PaneTitle title={title} onRename={onRename} renameRequest={renameRequest} />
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

/** `extra`: host keys after the pane keys (Web's browser-safe ⌥⇧T / ⌥⇧W). */
export function StudioPaneHints({ summary, mac, extra = [] }: { summary?: string; mac?: boolean; extra?: ReadonlyArray<{ keys: string; label: string }> }) {
  return (
    <div className="st-pane-hints" role="note" aria-label="Pane keys">
      {[...studioPaneHints(mac), ...extra].map((hint) => <span key={hint.label}>{`${hint.keys} ${hint.label}`}</span>)}
      <span className="st-pane-hints-spacer" />
      {summary ? <span>{summary}</span> : null}
    </div>
  );
}
