import { useState, type KeyboardEvent } from "react";
import { Folder, SquareTerminal, X } from "lucide-react";
import { terminalDefaultBindings, terminalKeyboardPlatform } from "@matrix-os/contracts";
import { AgentLogo } from "../../agent-logo.js";
import { Button } from "../../Button.js";
import { presenceLimitAction } from "../model/terminal-presence.js";
import { openAccountPool } from "../registry/studio-host.js";
import { isAgentLogoKind } from "../../agent-logo-kind.js";
import type { StudioComputerIconKind, StudioStatusKind } from "../icon-map.js";
import { IconButton } from "../primitives/IconButton.js";
import { StudioInfoTip } from "../primitives/InfoTip.js";
import { MachineChip } from "../primitives/MachineChip.js";
import { Status } from "../primitives/Status.js";
import { formatShortcut, isMacPlatform, statusLabel, type MachineConnection } from "../primitives/primitive-model.js";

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
  /** Opens the folder currently reported by this terminal. */
  onOpenFolder?: () => void;
  /** Herdr F2 rename: the new name, trimmed and non-empty. Without it the title is plain text. */
  onRename?: (name: string) => void;
  /** Bumped by the host (F2) to start renaming this pane. */
  renameRequest?: number;
  /** The agent running in the pane ("claude", "codex", "opencode", "pi"…): its real mark follows the status. */
  agent?: string | null;
  /** What it is doing now (Herdr status line, last action), faint after the path. */
  activity?: string | null;
  /** The status was not observed recently: shown dimmed (liveness rule). */
  statusStale?: boolean;
  /** Why the status is what it is (Herdr explain lines), on hover or focus. */
  statusExplain?: readonly string[];
  /** Terminals its agents started (Herdr children): a quiet "2 agents" chip that names them. */
  children?: ReadonlyArray<{ id: string; title: string; status: StudioStatusKind }>;
  /** One host action after the activity (e.g. "Choose another account" at a usage limit): a small Studio button. */
  action?: { label: string; onClick(): void } | null;
}

/** The header action for a terminal's presence on both hosts: "Choose another account" at a usage limit, else none. */
export function presencePaneAction(presence: Parameters<typeof presenceLimitAction>[0]): StudioPaneHeaderProps["action"] {
  const limit = presenceLimitAction(presence);
  return limit ? { label: limit.label, onClick: () => openAccountPool(limit.harness) } : null;
}

/** "claude-code" (Herdr's app name) and "claude" both mean Claude. */
function agentKind(agent: string | null | undefined) {
  const kind = agent === "claude-code" ? "claude" : agent ?? "";
  return isAgentLogoKind(kind) ? kind : null;
}

const AGENT_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", hermes: "Hermes", openclaw: "OpenClaw" };

/** The agent's real mark at Figma's 16 px (Agent mark `3030:230`), named for assistive tech. */
export function PaneAgentMark({ agent, size = 16 }: { agent: string | null | undefined; size?: number }) {
  const kind = agentKind(agent);
  if (!kind) return null;
  return <span className="st-pane-agent" role="img" aria-label={AGENT_NAMES[kind] ?? kind}><AgentLogo kind={kind} label={kind} size={size} /></span>;
}

const MAX_TERMINAL_NAME = 120;

export function StudioPaneTitle({ title, onRename, renameRequest = 0, editableOnly = false }: Pick<StudioPaneHeaderProps, "title" | "onRename" | "renameRequest"> & { editableOnly?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [seenRequest, setSeenRequest] = useState(renameRequest);
  // A new F2 request opens the field (adjusting state during render, not in an effect).
  if (renameRequest !== seenRequest) {
    setSeenRequest(renameRequest);
    if (onRename && renameRequest > seenRequest) { setDraft(title); setEditing(true); }
  }
  if (!editing || !onRename) {
    if (editableOnly) return null;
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

export function StudioPaneStatus({ status, statusStale, statusExplain }: Pick<StudioPaneHeaderProps, "statusStale" | "statusExplain"> & { status: StudioStatusKind }) {
  const marker = <Status status={status} stale={statusStale} />;
  if (!statusStale && !statusExplain?.length) return marker;
  return (
    <StudioInfoTip label={`${statusLabel(status)} status details`} trigger={marker} position="bottom" className="st-pane-status-tip">
      <ul className="st-pane-detail-list ph-no-capture">
        {statusStale ? <li>Status may be out of date.</li> : null}
        {statusExplain?.map((line) => <li key={line}>{line}</li>)}
      </ul>
    </StudioInfoTip>
  );
}

export function StudioPaneChildren({ children }: Pick<StudioPaneHeaderProps, "children">) {
  if (!children?.length) return null;
  const count = `${children.length} ${children.length === 1 ? "agent" : "agents"}`;
  return (
    <StudioInfoTip position="bottom" className="st-pane-children" label={`${count} started here`}
      trigger={<>{children.slice(0, 3).map((child) => <Status key={child.id} status={child.status} />)}{count}</>}>
      <ul className="st-pane-detail-list ph-no-capture">
        {children.map((child) => <li key={child.id}>{child.title} · {statusLabel(child.status)}</li>)}
      </ul>
    </StudioInfoTip>
  );
}

/** Figma Pane header `3034:845` (3b.1): status, title, path, computer chip, pane controls, close. */
export function StudioPaneHeader({ title, path, status, computer, controlsRef, focused, onClose, onOpenFolder, onRename, renameRequest, agent, activity, children, statusStale, statusExplain, action }: StudioPaneHeaderProps) {
  return (
    <div className="st-pane-header" role="group" aria-label={`${title} pane`} data-focused={focused ? "true" : undefined}>
      {status ? <StudioPaneStatus status={status} statusStale={statusStale} statusExplain={statusExplain} /> : agentKind(agent) ? null : <SquareTerminal className="st-pane-header-glyph" aria-hidden strokeWidth={1.75} />}
      <PaneAgentMark agent={agent} />
      <StudioPaneTitle title={title} onRename={onRename} renameRequest={renameRequest} />
      {path || activity ? <span className="st-pane-header-context">{[path, activity].filter(Boolean).join(" · ")}</span> : null}
      {action ? <Button tone="studio" variant="outline" size="sm" onClick={action.onClick}>{action.label}</Button> : null}
      <span className="st-pane-header-spacer" />
      <StudioPaneChildren>{children}</StudioPaneChildren>
      {computer ? <MachineChip name={computer.name} kind={computer.kind} connection={computer.connection} /> : null}
      {onOpenFolder ? <Button tone="studio" variant="outline" size="sm" onClick={onOpenFolder}><Folder className="st-pane-folder-icon" aria-hidden />Open folder view</Button> : null}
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
  const bindings = terminalDefaultBindings("mac", terminalKeyboardPlatform(mac, globalThis.navigator?.platform ?? ""));
  const hints = [
    { keys: paneKeys(bindings["split-right"], mac), label: "split right" },
    { keys: paneKeys(bindings["split-down"], mac), label: "split down" },
    { keys: paneKeys(bindings["focus-left"], mac, "←→"), label: "move focus" },
    { keys: paneKeys(bindings.fullscreen, mac), label: "zoom pane" },
  ];
  return hints.flatMap((hint) => (hint.keys ? [{ keys: hint.keys, label: hint.label }] : []));
}

/** `extra`: host keys after the pane keys (Web's browser-safe ⌥⇧T / ⌥⇧W). */
/** `summarySlot`: a host that knows its panes later (Web) fills the right-hand summary through this element. */
export function StudioPaneHints({ summary, mac, extra = [], summarySlot }: { summary?: string; mac?: boolean; extra?: ReadonlyArray<{ keys: string; label: string }>; summarySlot?: (element: HTMLElement | null) => void }) {
  return (
    <div className="st-pane-hints" role="note" aria-label="Pane keys">
      {[...studioPaneHints(mac), ...extra].map((hint) => <span key={hint.label}>{`${hint.keys} ${hint.label}`}</span>)}
      <span className="st-pane-hints-spacer" />
      {summarySlot ? <span ref={summarySlot} /> : summary ? <span>{summary}</span> : null}
    </div>
  );
}
