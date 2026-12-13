import { useRef, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Status } from "../primitives/Status.js";
import { Plus, Share2, X, type LucideIcon } from "lucide-react";
import type { StudioTabKind } from "@matrix-os/contracts/studio";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { IconButton } from "../primitives/IconButton.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { Menu, type MenuSection } from "./Menu.js";
import { HerdrAgentMark } from "../../terminal/HerdrAgentMark.js";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import type { StudioComputerIconKind } from "../icon-map.js";

export type TabBadge = "none" | "dirty" | "working" | "needs-you" | "done";

export interface TabView {
  id: string;
  title: string;
  kind: StudioTabKind;
  badge?: TabBadge;
  /** Computer data is also used by the pane header. */
  computer: { name: string; kind: StudioComputerIconKind; connection: MachineConnection; identity?: ComputerIdentity };
  /** One accent pulse (first working terminal of first run). */
  pulse?: boolean;
  /** D68 scope from the tab surface's `scopeLabel` ("Company"). */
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
  /** Keyboard entry when the main area owns selection. */
  tabStop?: boolean;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}

const BADGE_LABEL: Record<Exclude<TabBadge, "none">, string> = {
  dirty: "Unsaved", working: "Working", "needs-you": "Needs you", done: "Done",
};

export function Tab({ id, title, kind, badge = "none", pulse, scope, agent, icon, active, tabStop = active, onActivate, onClose, onContextMenu, onDragStart, onDrop }: TabProps) {
  const Icon = icon ?? KIND_ICON[kind];
  const badgeLabel = badge === "none" ? undefined : BADGE_LABEL[badge];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onActivate(); }
    if (event.key === "Delete") { event.preventDefault(); onClose(); }
  };
  return (
    <div
      className={kind === "project" ? "st-tab ph-no-capture" : "st-tab"}
      data-studio-nav=""
      data-selected={active ? "true" : undefined}
      data-pulse={pulse ? "true" : undefined}
      draggable
      title={scope ? `${title} · ${scope}` : title}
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
        tabIndex={tabStop ? 0 : -1}
        className="st-tab-main"
        aria-description={scope || undefined}
        onClick={onActivate}
        onKeyDown={onKeyDown}
      >
        {kind === "terminal" && !icon ? <HerdrAgentMark agent={agent} size={14} decorative={!agent} /> : <Icon aria-hidden strokeWidth={1.75} />}
        <span className="st-tab-label">{title}</span>
        {badge === "working" || badge === "needs-you" || badge === "done"
          // Figma Status 3030:9: Working spins, the others are dots; every state names itself on hover.
          ? <span className="st-tab-badge" data-badge={badge}><Status status={badge} dot /></span>
          : <span className="st-tab-badge" data-badge={badge} role={badgeLabel ? "img" : undefined} aria-label={badgeLabel} title={badgeLabel} aria-hidden={!badgeLabel || undefined} />}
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
  /** Figma L7.1: when given, + opens this New… menu (see `useNewMenuSections`) instead of running `onNew`. */
  newMenu?: readonly MenuSection[];
  onMove?: (id: string, toIndex: number) => void;
  trailing?: ReactNode;
  /** Before the tabs: the sidebar toggle while the title row is hidden (compact window chrome). */
  leading?: ReactNode;
}

/** Figma Tab bar `3097:51103`. Arrow keys move between tabs; drag reorders. */
export function TabBar({ tabs, activeId, onActivate, onClose, onNew, newMenu, onMove, trailing, leading }: TabBarProps) {
  const dragging = useRef<string | null>(null);
  const active = tabs.findIndex((tab) => tab.id === activeId);
  const tabStop = Math.max(0, active);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length === 0 || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
    const focusedId = (event.target as HTMLElement).closest('[role="tab"]')?.id;
    const focused = tabs.findIndex((tab) => `st-tab-${tab.id}` === focusedId);
    const index = focused >= 0 ? focused : tabStop;
    const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % Math.max(1, tabs.length)];
    if (next) {
      event.preventDefault();
      onActivate(next.id);
      document.getElementById(`st-tab-${next.id}`)?.focus();
    }
  };
  return (
    <div className="st-tabbar" data-studio-nav="">
      {leading}
      <div className="st-tabbar-scroll" role="tablist" aria-label="Open tabs" onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => (
          <Tab
            key={tab.id}
            {...tab}
            active={tab.id === activeId}
            tabStop={index === tabStop}
            onActivate={() => onActivate(tab.id)}
            onClose={() => onClose(tab.id)}
            onDragStart={(event) => { dragging.current = tab.id; event.dataTransfer.effectAllowed = "move"; }}
            onDrop={() => { if (dragging.current && dragging.current !== tab.id) onMove?.(dragging.current, index); dragging.current = null; }}
          />
        ))}
      </div>
      {newMenu && newMenu.length > 0
        ? <Menu sections={newMenu} label="New" trigger={<IconButton icon={Plus} label="New…" data-testid="studio-new-menu" />} />
        : onNew ? <IconButton icon={Plus} label="New tab" onClick={onNew} /> : null}
      <span className="st-tabbar-spacer" />
      {trailing}
    </div>
  );
}
