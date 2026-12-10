import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Plus, Share2, X, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import type { StudioTabKind } from "@matrix-os/contracts/studio";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { IconButton } from "../primitives/IconButton.js";
import { Status } from "../primitives/Status.js";
import { MachineChip, shortComputerName } from "../primitives/MachineChip.js";
import { machineConnectionLabel, type MachineConnection } from "../primitives/primitive-model.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import { ComputerHoverCard } from "./ComputerHoverCard.js";
import { Menu, type MenuSection } from "./Menu.js";
import { PaneAgentMark } from "./StudioPaneHeader.js";
import { isAgentLogoKind } from "../../agent-logo-kind.js";

const isAgentTab = (agent: string) => isAgentLogoKind(agent === "claude-code" ? "claude" : agent);
import type { ComputerIdentity } from "../computers/computer-identity.js";
import type { StudioComputerIconKind } from "../icon-map.js";

export type TabBadge = "none" | "dirty" | "working" | "needs-you" | "done";

export interface TabView {
  id: string;
  title: string;
  kind: StudioTabKind;
  badge?: TabBadge;
  /** `identity` (emoji + color) replaces the name chip when tabs span computers (Figma section 89). */
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection; identity?: ComputerIdentity };
  /** One accent pulse (first working terminal of first run). */
  pulse?: boolean;
  /** D68 scope chip from the tab surface's `scopeLabel` ("Company"); none when null or empty. */
  scope?: string | null;
  /** The agent running in a terminal tab: its real mark replaces the terminal glyph (Herdr, Figma 3b.1). */
  agent?: string | null;
  /** The surface's own icon (Agents, Brain, Files…), instead of the generic page glyph. */
  icon?: LucideIcon | null;
}

const KIND_ICON = {
  terminal: STUDIO_KIND_ICONS.terminal,
  chat: STUDIO_KIND_ICONS.chat,
  app: STUDIO_KIND_ICONS.app,
  computer: STUDIO_KIND_ICONS.terminal,
  project: STUDIO_KIND_ICONS.project,
  builtin: STUDIO_KIND_ICONS.file,
  // ENG-767: a resource another owner shared (its surface may name a better icon).
  shared: Share2,
} as const satisfies Record<StudioTabKind, LucideIcon>;

export interface TabProps extends TabView {
  active: boolean;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
  /** Mark the computer on the tab (tabs from different computers are open); with one computer, nothing. */
  showComputerName?: boolean;
}

/**
 * Figma Tab `3031:481` / Tab · computer `3431:237266`: 28 px pill; with tabs on several computers, the computer's
 * mark leads and the active tab is underlined in its color (or a named chip when no identity is known).
 */
/** Computer hover card (Figma `3432:237297`): opens after ~400 ms of hover or on keyboard focus; Escape closes. */
function useComputerHoverCard(enabled: boolean) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHover = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); hoverTimer.current = null; };
  useEffect(() => cancelHover, []);
  return {
    open,
    anchorRef,
    close: () => setOpen(false),
    hover: enabled ? {
      onPointerEnter: () => { cancelHover(); hoverTimer.current = setTimeout(() => setOpen(true), 400); },
      onPointerLeave: () => { cancelHover(); setOpen(false); },
    } : {},
    focus: enabled ? { onFocus: () => setOpen(true), onBlur: () => setOpen(false) } : {},
  };
}

function TabBadgeDot({ badge }: { badge: TabBadge }) {
  if (badge !== "dirty" && badge !== "needs-you" && badge !== "done") return null;
  return <span className="st-tab-badge" data-badge={badge} role="img" aria-label={badge === "dirty" ? "Unsaved" : badge === "done" ? "Done" : "Needs you"} />;
}

export function Tab({ id, title, kind, badge = "none", computer, pulse, scope, agent, icon, active, onActivate, onClose, onContextMenu, onDragStart, onDrop, showComputerName = true }: TabProps) {
  const Icon = icon ?? KIND_ICON[kind];
  const computerLabel = `${computer.name}, ${machineConnectionLabel(computer.connection)}`;
  const mark = showComputerName && computer.identity ? computer.identity : null;
  const hoverCard = useComputerHoverCard(mark !== null);
  const cardId = `st-tab-card-${id}`;
  const card = mark && hoverCard.open ? { ...computer, identity: mark } : null;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onActivate(); }
    if (event.key === "Delete") { event.preventDefault(); onClose(); }
    if (event.key === "Escape" && hoverCard.open) { event.preventDefault(); hoverCard.close(); }
  };
  return (
    <div
      ref={hoverCard.anchorRef}
      className="st-tab"
      data-studio-nav=""
      data-selected={active ? "true" : undefined}
      data-pulse={pulse ? "true" : undefined}
      data-accent={mark ? mark.color : undefined}
      draggable
      title={mark ? undefined : `${title} · ${computer.name}`}
      {...hoverCard.hover}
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
        tabIndex={active ? 0 : -1}
        className="st-tab-main"
        aria-describedby={card ? cardId : undefined}
        onClick={onActivate}
        onKeyDown={onKeyDown}
        {...hoverCard.focus}
      >
        {mark ? <ComputerMark identity={mark} label={computerLabel} /> : null}
        {agent && isAgentTab(agent) ? <PaneAgentMark agent={agent} size={14} /> : <Icon aria-hidden strokeWidth={1.75} />}
        <span className="st-tab-label">{title}</span>
        {badge === "working" ? <Status status="working" /> : null}
        {scope ? <span className="st-tab-scope">{scope}</span> : null}
        <TabBadgeDot badge={badge} />
        {showComputerName && !mark ? <MachineChip name={computer.name} shortName={shortComputerName(computer.name)} kind={computer.kind} connection={computer.connection} compact /> : null}
      </button>
      <button type="button" className="st-tab-close" aria-label={`Close ${title}`} tabIndex={-1} onClick={onClose}>
        <X aria-hidden strokeWidth={1.75} />
      </button>
      {card && typeof document !== "undefined" ? createPortal(<ComputerHoverCard id={cardId} computer={card} tabTitle={title} badge={badge} anchorRef={hoverCard.anchorRef} />, document.body) : null}
    </div>
  );
}

export interface TabBarProps {
  tabs: readonly TabView[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew?: () => void;
  /** Figma L7.1: when given, + opens this New… menu (see `useNewMenuSections`) instead of running `onNew`. */
  newMenu?: readonly MenuSection[];
  onMove?: (id: string, toIndex: number) => void;
  trailing?: ReactNode;
}

/** Figma Tab bar `3097:51103`. Arrow keys move between tabs; drag reorders. */
export function TabBar({ tabs, activeId, onActivate, onClose, onNew, newMenu, onMove, trailing }: TabBarProps) {
  const dragging = useRef<string | null>(null);
  // Titles come first: the computer is named on tabs only when they span more than one computer.
  const mixedComputers = new Set(tabs.map((tab) => tab.computer.name)).size > 1;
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
    <div className="st-tabbar" data-studio-nav="">
      <div className="st-tabbar-scroll" role="tablist" aria-label="Open tabs" onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => (
          <Tab
            key={tab.id}
            {...tab}
            showComputerName={mixedComputers}
            active={tab.id === activeId}
            onActivate={() => onActivate(tab.id)}
            onClose={() => onClose(tab.id)}
            onDragStart={(event) => { dragging.current = tab.id; event.dataTransfer.effectAllowed = "move"; }}
            onDrop={() => { if (dragging.current && dragging.current !== tab.id) onMove?.(dragging.current, index); dragging.current = null; }}
          />
        ))}
      </div>
      {newMenu && newMenu.length > 0
        ? <Menu sections={newMenu} label="New" trigger={<IconButton icon={Plus} label="New…" />} />
        : onNew ? <IconButton icon={Plus} label="New tab" onClick={onNew} /> : null}
      <span className="st-tabbar-spacer" />
      {trailing}
    </div>
  );
}
