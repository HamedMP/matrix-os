import { LibraryPicker } from "./LibraryPicker.js";
import { StudioFolderBrowserDialog } from "../folder-browser/StudioFolderBrowserDialog.js";
import { useLayoutEffect, useRef, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Status } from "../primitives/Status.js";
import { PlaceMark } from "./LibraryPlace.js";
import { formatShortcut } from "../primitives/primitive-model.js";
import { STUDIO_COMPUTER_ICONS } from "../icon-map.js";
import { GitBranch, Pin, Plus, Share2, X, type LucideIcon } from "lucide-react";
import type { StudioTabKind } from "@matrix-os/contracts/studio";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { IconButton } from "../primitives/IconButton.js";
import type { MachineConnection } from "../primitives/primitive-model.js";
import { LibraryDirectory } from "./LibraryDirectory.js";
import { useLibrary } from "./LibraryContext.js";
import { ContextMenu, Menu, type MenuSection } from "./Menu.js";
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
  number?: number;
  vertical?: boolean;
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

export function Tab({ id, title, kind, badge = "none", pulse, scope, agent, icon, active, number, vertical, computer, tabStop = active, onActivate, onClose, onContextMenu, onDragStart, onDrop }: TabProps) {
  const lib = useLibrary();
  const pinned = lib?.pinned.includes(id);
  const place = !vertical ? lib?.owner(id) : undefined;
  const sessionKey = vertical ? lib?.sessionKey?.(id) : undefined;
  const session = lib && sessionKey ? [...lib.model.rows,...lib.model.terminalRows].find(row=>row.key===sessionKey || (row.type==="session" && row.terminalKey===sessionKey)) : undefined;
  const git = session?.type==="session" ? session.session.git : session?.type==="chat" ? session.chat.git : undefined;
  const branch = git?.branch;
  const Machine = STUDIO_COMPUTER_ICONS[computer.kind];
  const axis = vertical ? "left" : "top";
  const keys = lib?.keys[axis];
  const shortcut = keys && number !== undefined && number < 9 ? formatShortcut(keys+"+"+(number+1)) : undefined;
  const hint = lib?.hint === axis && shortcut;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (active) root.current?.scrollIntoView?.({block:"nearest",inline:"nearest"}); }, [active,number]);
  const Icon = icon ?? KIND_ICON[kind];
  const badgeLabel = badge === "none" ? undefined : BADGE_LABEL[badge];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onActivate(); }
    if (event.key === "Delete") { event.preventDefault(); onClose(); }
  };
  const content = (
    <div
      ref={root}
      data-preview={lib?.preview===id || undefined}
      onDoubleClick={()=>{if (lib?.preview===id) lib.keep();}}
      className={kind === "project" ? "st-tab ph-no-capture" : "st-tab"}
      data-studio-nav=""
      data-selected={active ? "true" : undefined}
      data-pulse={pulse ? "true" : undefined}
      draggable
      title={scope ? `${title} · ${scope}` : title}
      onAuxClick={(event) => { if (event.button === 1) onClose(); }}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragOver={(event) => {
        event.preventDefault();
        const el=event.currentTarget, rect=el.getBoundingClientRect();
        el.dataset.drop=vertical?(event.clientY<rect.top+rect.height/2?"top":"bottom"):(event.clientX<rect.left+rect.width/2?"left":"right");
      }}
      onDragLeave={event=>{delete event.currentTarget.dataset.drop;}}
      onDragEnd={()=>document.querySelectorAll(".st-tab[data-drop]").forEach(el=>el.removeAttribute("data-drop"))}
      onDrop={onDrop}
    >
      <button
        type="button"
        id={`st-tab-${id}`}
        role="tab"
        aria-selected={active}
        tabIndex={tabStop ? 0 : -1}
        className="st-tab-main"
        aria-description={[scope, vertical ? computer.name : undefined].filter(Boolean).join(" · ") || undefined}
        title={lib ? [title, branch, shortcut].filter(Boolean).join(" · ") : undefined}
        onClick={onActivate}
        onKeyDown={onKeyDown}
      >
        {pinned ? <Pin aria-hidden/> : place ? <PlaceMark row={place}/> : (kind === "terminal" || (kind==="chat" && agent)) && !icon
          ? <HerdrAgentMark agent={agent} size={vertical ? 17 : 14} decorative={!agent} /> : <Icon aria-hidden strokeWidth={1.75} />}
        <span className="st-tab-label">{title}{branch && <small aria-hidden className="st-session-branch"><GitBranch/>{branch}</small>}</span>
        {vertical && <small aria-hidden className="st-session-machine" title={computer.name}><Machine/>{computer.name}</small>}
        {hint && <kbd className="st-library-number" aria-hidden>{number!+1}</kbd>}
        {badge === "working" || badge === "needs-you" || badge === "done"
          // Figma Status 3030:9: Working spins, the others are dots; every state names itself on hover.
          ? <span className="st-tab-badge" data-badge={badge}><Status status={badge} dot /></span>
          : <span className="st-tab-badge" data-badge={badge} role={badgeLabel ? "img" : undefined} aria-label={badgeLabel} title={badgeLabel} aria-hidden={!badgeLabel || undefined} />}
      </button>
      <button type="button" className="st-tab-close" title={keys ? "Close "+title+(active ? " · "+formatShortcut(keys+"+W") : "") : undefined} aria-label={`Close ${title}`} tabIndex={-1} onClick={onClose}>
        <X aria-hidden strokeWidth={1.75} />
      </button>
    </div>
  );
  if (!lib || number===undefined) return content;
  const group=vertical?lib.left:lib.top;
  const canMove=(to:number)=>group[to] && lib.pinned.includes(group[to]!.id)===pinned;


  const sections:MenuSection[]=[{id:"tab",items:[
    ...(lib.preview===id ? [{id:"keep",label:"Keep open",onSelect:lib.keep}] : []),
    {id:"pin",label:pinned?"Unpin":"Pin",icon:Pin,onSelect:()=>lib.pin(id)},
    {id:"prev",label:vertical?"Move up":"Move left",disabled:!canMove(number-1),onSelect:()=>lib.move(id,number-1)},
    {id:"next",label:vertical?"Move down":"Move right",disabled:!canMove(number+1),onSelect:()=>lib.move(id,number+1)},
  ]},...(session ? lib.rowMenu?.(session)??[]:place ? lib.scopeMenu?.(place)??[]:[]),
  {id:"close",items:[{id:"close",label:"Close",icon:X,shortcut:lib.keys[vertical?"left":"top"].replace("Meta","Mod")+"+W",onSelect:onClose}]}];
  return <ContextMenu label={title} sections={sections}>{content}</ContextMenu>;
}

export interface TabBarProps {
  vertical?: boolean;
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
export function TabBar(props: TabBarProps) {
  const lib = useLibrary();
  const {vertical, onNew, newMenu, onMove, trailing, leading}=props;
  const tabs=lib?(vertical?lib.left:lib.top):props.tabs;
  const activeId=lib?(lib.page||lib.folder?.controller.request?null:vertical?lib.activeLeft:lib.activeTop):props.activeId;
  const onActivate=lib?.onActivate??props.onActivate;
  const onClose=lib?.onClose??props.onClose;
  const dragging = useRef<string | null>(null);
  const active = tabs.findIndex((tab) => tab.id === activeId);
  const tabStop = Math.max(0, active);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const forward=vertical?"ArrowDown":"ArrowRight";
    if (!tabs.length || (event.key!==forward && event.key!==(vertical?"ArrowUp":"ArrowLeft"))) return;
    const focusedId = (event.target as HTMLElement).closest('[role="tab"]')?.id;
    const focused = tabs.findIndex((tab) => `st-tab-${tab.id}` === focusedId);
    const index = focused >= 0 ? focused : tabStop;
    const next = tabs[(index + (event.key === forward ? 1 : tabs.length - 1)) % Math.max(1, tabs.length)];
    if (next) {
      event.preventDefault();
      onActivate(next.id);
      document.getElementById(`st-tab-${next.id}`)?.focus();
    }
  };
  return (
    <><div className="st-tabbar" data-library={lib ? "" : undefined} data-studio-nav="" data-session-strip={vertical || undefined}>
      {leading}
      {lib?.collapsed && !vertical && lib.left.length>0 && <Menu label="Session tabs" sections={[{id:"sessions",items:lib.left.map((item)=>({
        id:item.id,label:item.title,checked:item.id===lib.activeId,onSelect:()=>lib.onActivate(item.id),
      }))}]} trigger={<button type="button" className="st-library-page-tab">{lib.left.find(item=>item.id===lib.activeId)?.title??"Sessions"} · {lib.left.length}</button>}/>}
      <div className="st-tabbar-scroll" role="tablist" aria-label={vertical?"Session tabs":"Open tabs"} aria-orientation={vertical?"vertical":"horizontal"} onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => (
          <Tab
            key={tab.id}
            {...tab} number={index} vertical={vertical}
            active={tab.id === activeId}
            tabStop={index === tabStop}
            onActivate={() => onActivate(tab.id)}
            onClose={() => onClose(tab.id)}
            onDragStart={(event) => { dragging.current = tab.id; if(event.dataTransfer)event.dataTransfer.effectAllowed = "move"; }}
            onDrop={event => {
              const edge=event.currentTarget.dataset.drop;
              delete event.currentTarget.dataset.drop;
              const from=tabs.findIndex(t=>t.id===dragging.current);
              if (from>=0 && dragging.current && dragging.current!==tab.id){
                if(lib)lib.move(dragging.current,!edge?index:index+Number(edge==="bottom"||edge==="right")-Number(from<index));
                else onMove?.(dragging.current,index);
              }
              dragging.current=null;
            }}
          />
        ))}
      </div>
      {lib && !vertical && lib.folder?.controller.request ? <button type="button" aria-label="Close Open folder" className="st-library-page-tab" onClick={()=>lib.show(null)}>Open folder<X aria-hidden/></button> : lib && !vertical && lib.page ? <button className="st-library-page-tab" onClick={()=>lib.show(null)} title="Return to tabs">{lib.page==="All sessions"?"Sessions":lib.page}</button>:null}
      {lib && !vertical && !lib.collapsed && !lib.appsVisible ? <LibraryPicker lib={lib} /> : newMenu && newMenu.length > 0
        ? <Menu sections={newMenu} label="New" trigger={<IconButton icon={Plus} label="New…" data-testid="studio-new-menu" />} />
        : onNew ? <IconButton icon={Plus} label="New tab" onClick={onNew} /> : null}
      <span className="st-tabbar-spacer" />
      {trailing}
    </div>{lib && !vertical ? lib.folder?.controller.request ? <StudioFolderBrowserDialog {...lib.folder} embedded/> : <LibraryDirectory/>:null}</>
  );
}
