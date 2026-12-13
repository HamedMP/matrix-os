import { useRef, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import type { StudioTabKind } from "@matrix-os/contracts/studio";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { IconButton } from "../primitives/IconButton.js";
import { Status } from "../primitives/Status.js";
import { MachineChip } from "../primitives/MachineChip.js";
import { AgentMark } from "../primitives/AgentMark.js";
import { AGENT_MARK_NAMES, type AgentMarkKind, type MachineConnection } from "../primitives/primitive-model.js";
import type { StudioComputerIconKind } from "../icon-map.js";

export type TabBadge = "none" | "dirty" | "working" | "needs-you" | "done";

export interface TabView {
  id: string;
  title: string;
  kind: StudioTabKind;
  badge?: TabBadge;
  foregroundAgent?: AgentMarkKind;
  /** Keep an owner-provided tab title and its accessible metadata out of replay. */
  blockTitleReplay?: boolean;
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection };
  /** One accent pulse (first working terminal of first run). */
  pulse?: boolean;
}

const KIND_ICON = {
  terminal: STUDIO_KIND_ICONS.terminal,
  chat: STUDIO_KIND_ICONS.chat,
  app: STUDIO_KIND_ICONS.app,
  computer: STUDIO_KIND_ICONS.terminal,
  project: STUDIO_KIND_ICONS.project,
  builtin: STUDIO_KIND_ICONS.file,
} as const;

export interface TabProps extends TabView {
  active: boolean;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}

/** Figma Tab `3031:481`: 28 px pill, kind icon, label, machine chip, badge, close. */
export function Tab({ id, title, kind, badge = "none", foregroundAgent, computer, pulse, blockTitleReplay, active, onActivate, onClose, onContextMenu, onDragStart, onDrop }: TabProps) {
  const Icon = KIND_ICON[kind];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onActivate(); }
    if (event.key === "Delete") { event.preventDefault(); onClose(); }
  };
  return (
    <div
      className={blockTitleReplay || kind === "project" ? "st-tab ph-no-capture" : "st-tab"}
      data-selected={active ? "true" : undefined}
      data-pulse={pulse ? "true" : undefined}
      draggable
      title={`${title} · ${computer.name}`}
      onAuxClick={(event) => { if (event.button === 1) onClose(); }}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <button
        type="button"
        id={`st-tab-${id}`}
        role="tab"
        aria-selected={active}
        aria-label={foregroundAgent ? `${AGENT_MARK_NAMES[foregroundAgent]} ${title}` : undefined}
        aria-description={foregroundAgent ? `${computer.name}, ${computer.connection}` : undefined}
        tabIndex={active ? 0 : -1}
        className="st-tab-main"
        onClick={onActivate}
        onKeyDown={onKeyDown}
      >
        {foregroundAgent ? <AgentMark agent={foregroundAgent} /> : badge === "working" ? <Status status="working" /> : <Icon aria-hidden strokeWidth={1.75} />}
        <span className="st-tab-label">{title}</span>
        {badge === "dirty" || badge === "needs-you" || badge === "done" ? <span className="st-tab-badge" data-badge={badge} role="img" aria-label={badge === "dirty" ? "Unsaved" : badge === "done" ? "Done" : "Needs you"} /> : null}
        <MachineChip name={computer.name} kind={computer.kind} connection={computer.connection} compact />
      </button>
      <button type="button" className="st-tab-close" aria-label={`Close ${title}`} tabIndex={-1} onClick={onClose}>
        <X aria-hidden strokeWidth={1.75} />
      </button>
    </div>
  );
}

export interface TabBarProps {
  tabs: readonly TabView[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew?: () => void;
  onMove?: (id: string, toIndex: number) => void;
  trailing?: ReactNode;
}

/** Figma Tab bar `3097:51103`. Arrow keys move between tabs; drag reorders. */
export function TabBar({ tabs, activeId, onActivate, onClose, onNew, onMove, trailing }: TabBarProps) {
  const dragging = useRef<string | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const index = tabs.findIndex((tab) => tab.id === activeId);
    const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % Math.max(1, tabs.length)];
    if (next) {
      event.preventDefault();
      onActivate(next.id);
      document.getElementById(`st-tab-${next.id}`)?.focus();
    }
  };
  return (
    <div className="st-tabbar">
      <div className="st-tabbar-scroll" role="tablist" aria-label="Open tabs" onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => (
          <Tab
            key={tab.id}
            {...tab}
            active={tab.id === activeId}
            onActivate={() => onActivate(tab.id)}
            onClose={() => onClose(tab.id)}
            onDragStart={(event) => { dragging.current = tab.id; event.dataTransfer.effectAllowed = "move"; }}
            onDrop={() => { if (dragging.current && dragging.current !== tab.id) onMove?.(dragging.current, index); dragging.current = null; }}
          />
        ))}
      </div>
      {onNew ? <IconButton icon={Plus} label="New tab" onClick={onNew} /> : null}
      <span className="st-tabbar-spacer" />
      {trailing}
    </div>
  );
}
