// The Terminal window's top tab bar (spec 2706), like Herdr's workspaces:
// each tab shows its agent's icon and name, a spinner while it works, how
// many panes it holds, a close button, and + for a new terminal.
import type { ReactNode } from "react";
import { LayoutGrid, Loader2, Plus, X } from "lucide-react";
import { Button } from "../Button.js";
import { COMPACT_ICON_BUTTON, COMPACT_ICON_BUTTON_CLASS, type TerminalLayoutButton } from "./compact-icon-button.js";
import type { TerminalSidebarRow } from "../terminal-status-sidebar/model.js";

const secondaryText = { color: "var(--text-secondary, var(--color-muted-foreground))" };

/** The active space, shown as a chip before its tabs; null is All. */
export interface ActiveSpaceChip {
  label: string;
  machine: string;
  color: string;
  icon?: string;
  /** Opens this space (its page, or the sidebar selection); without it the chip is a label (Hamed 2026-12-13). */
  onOpen?: () => void;
}

export interface TerminalTabBarShortcutHints {
  allSpaces?: string;
  clearSpace?: string;
  overview?: string;
  newTerminal?: string;
}

function shortcutTitle(label: string, keys?: string): string {
  return keys ? `${label} (${keys})` : label;
}

/** How the chip reads: All, a machine (a space itself), or a project on a machine. */
function chipText(space: ActiveSpaceChip | null, shortcutHints?: TerminalTabBarShortcutHints) {
  if (!space) return { label: "All", aria: "All spaces", title: shortcutTitle("All spaces", shortcutHints?.allSpaces), badge: "∗" };
  const named = space.label === space.machine ? space.label : `${space.label} · ${space.machine}`;
  return {
    label: space.label,
    aria: space.label === space.machine ? `Space ${space.label}` : `Space ${space.label} on ${space.machine}`,
    title: shortcutTitle(named, shortcutHints?.clearSpace),
    badge: space.icon ?? (space.label.trim()[0] ?? "?").toUpperCase(),
  };
}

export function SpaceChip({ space, shortcutHints }: { space: ActiveSpaceChip | null; shortcutHints?: TerminalTabBarShortcutHints }) {
  const text = chipText(space, shortcutHints);
  const frame = space
    ? { borderColor: space.color, background: `color-mix(in srgb, ${space.color} 14%, transparent)` }
    : { borderColor: "var(--border-default)" };
  const badge = space
    ? { background: space.icon ? "transparent" : space.color, ...(space.icon ? { fontSize: 12 } : {}) }
    : { background: "transparent", color: secondaryText.color };
  const content = <>
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-[9px] font-bold text-white" style={badge}>
      {text.badge}
    </span>
    <span className="min-w-0 truncate">{text.label}</span>
  </>;
  const chipClass = "mb-1 flex h-6 max-w-[180px] shrink-0 items-center gap-1.5 rounded-full border pl-1 pr-2.5 text-[12px] font-medium";
  if (space?.onOpen) {
    return (
      <button type="button" aria-label={`Open space ${space.label}`} title={`Open ${space.label}`} onClick={space.onOpen}
        className={`${chipClass} cursor-pointer transition-[filter] duration-150 ease-out hover:brightness-95 focus-visible:outline focus-visible:outline-1`} style={frame}>
        {content}
      </button>
    );
  }
  return <span role="status" aria-label={text.aria} title={text.title} className={chipClass} style={frame}>{content}</span>;
}

export interface TerminalTabBarProps {
  /** The active space; its tabs are the ones listed. */
  space: ActiveSpaceChip | null;
  /** The overview of every terminal in the space, its own entry in the bar (Cmd+Shift+O). */
  overview?: { open: boolean; onToggle(): void };
  tabs: ReadonlyArray<{ id: string; key: string; terminals: readonly string[] }>;
  /** The tab on screen: the one holding the selected terminal. */
  selectedKey: string | null;
  row(key: string): TerminalSidebarRow | undefined;
  icon(row: TerminalSidebarRow | undefined): ReactNode;
  onSelect(key: string): void;
  onClose(id: string): void;
  onNew?(): void;
  shortcutHints?: TerminalTabBarShortcutHints;
  ControlButton?: TerminalLayoutButton;
}

export function TerminalTabBar({ space, overview, tabs, selectedKey, row, icon, onSelect, onClose, onNew, shortcutHints, ControlButton = Button }: TerminalTabBarProps) {
  return (
    <div className="flex h-9 shrink-0 items-end gap-1 overflow-x-auto border-b px-1.5 pt-1.5"
      style={{ borderColor: "var(--border-subtle)", background: "var(--bg-sunken)" }}>
      <SpaceChip space={space} shortcutHints={shortcutHints} />
      {overview ? <ControlButton variant="ghost" aria-pressed={overview.open} aria-label="Overview"
        title={shortcutTitle("Overview of every terminal here", shortcutHints?.overview)} onClick={overview.onToggle}
        className={`mb-1 shrink-0 ${COMPACT_ICON_BUTTON_CLASS}`}
        style={{ ...COMPACT_ICON_BUTTON, ...(overview.open ? { background: "var(--bg-surface)", color: "var(--text-primary)" } : {}) }}>
        <LayoutGrid size={13} aria-hidden="true" />
      </ControlButton> : null}
      <div role="tablist" aria-label="Open terminals" className="flex min-w-0 items-end gap-1">
        {tabs.map((tab) => {
          const shown = row(tab.key);
          const title = shown?.name ?? "Terminal";
          const selected = selectedKey !== null && tab.terminals.includes(selectedKey);
          const working = tab.terminals.some((key) => row(key)?.status === "working");
          return (
            <div key={tab.id} className="group flex h-7 max-w-[220px] min-w-[120px] items-center gap-1 rounded-t-md border border-b-0 pl-2 pr-1 text-[12px]"
              style={{
                borderColor: selected ? "var(--border-default)" : "transparent",
                background: selected ? "var(--bg-surface)" : "transparent",
              }}>
              <button type="button" role="tab" aria-selected={selected} title={shown ? `${title} — ${shown.machine.name}` : title}
                onClick={() => onSelect(tab.key)}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-current">
                {icon(shown)}
                <span className="min-w-0 truncate" style={selected ? undefined : secondaryText}>{title}</span>
                {tab.terminals.length > 1 ? <span className="shrink-0 tabular-nums text-[10px]" style={secondaryText}>{tab.terminals.length}</span> : null}
                {working ? <Loader2 role="img" aria-label="Working" size={11} className="shrink-0 animate-spin" style={{ color: "#3b82f6" }} /> : null}
              </button>
              <ControlButton variant="ghost" aria-label={`Close tab ${title}`} title="Close tab (the terminals keep running)"
                onClick={() => onClose(tab.id)}
                className={`shrink-0 opacity-60 hover:opacity-100 ${COMPACT_ICON_BUTTON_CLASS}`} style={{ ...COMPACT_ICON_BUTTON, width: 20, height: 20 }}>
                <X size={11} aria-hidden="true" />
              </ControlButton>
            </div>
          );
        })}
      </div>
      {onNew ? <ControlButton variant="ghost" aria-label="New terminal tab" title={shortcutTitle("New terminal", shortcutHints?.newTerminal)} onClick={onNew}
        className={`mb-1 shrink-0 ${COMPACT_ICON_BUTTON_CLASS}`} style={COMPACT_ICON_BUTTON}>
        <Plus size={13} aria-hidden="true" />
      </ControlButton> : null}
    </div>
  );
}
