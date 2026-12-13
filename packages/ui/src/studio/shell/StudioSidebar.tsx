import { useLibrary, views } from "./LibraryContext.js";
import { LibrarySessions } from "./StudioLibrary.js";
import { LayoutList, ListTree, PanelTop } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Inbox, Laptop, ListFilter, Plus, Server, Terminal } from "lucide-react";
import { Button } from "../../Button.js";
import { IconButton } from "../primitives/IconButton.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { STUDIO_KIND_ICONS, STUDIO_RAIL_ICONS } from "../icon-map.js";
import type { SidebarRow, TreeComputer } from "../model/session-tree.js";
import { computerMeta, countRunning } from "../model/session-tree.js";
import { clampPaneSplit } from "../model/layout.js";
import { STUDIO_PANE_SPLIT } from "@matrix-os/contracts/studio";
import { ComputerRow, RowNewMenu, RowTerminalChooser } from "./SidebarRows.js";
import { assignComputerIdentities, type ComputerIdentity } from "../computers/computer-identity.js";
import { computerIdentityStore, useComputerIdentityState } from "../computers/computer-identity-store.js";
import { SectionHeader } from "./SectionHeader.js";
import { SIDEBAR_ROW_HEIGHT, SidebarTree, type SidebarInlineCreateSpec, type SidebarTreeProps } from "./SidebarTree.js";
import { EmptyState } from "./EmptyState.js";
import { GroupBySwitcher, type GroupBySwitcherProps } from "./GroupBySwitcher.js";
import { SidebarScopePane, type StudioSidebarV1Props } from "./SidebarScopePane.js";
import type { StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";
import type { MenuSection } from "./Menu.js";
import type { SidebarGroupBy, SidebarThenBy } from "../model/sidebar-config.js";

/** The top pane scrolls after 6 computer rows (Figma "many computers" `3194:179399`). */
export const TOP_PANE_MAX_ROWS = 6;

export type { StudioSidebarV1Props } from "./SidebarScopePane.js";

export interface StudioSidebarProps extends Omit<SidebarTreeProps, "rows"> {
  v1?: StudioSidebarV1Props;
  /** Opens an existing folder on a host-verified computer. Sidebar rows come from the host's confirmed inventory. */
  onAddProject?: () => void;
  computers: readonly TreeComputer[];
  rows: readonly SidebarRow[];
  selection: "all" | string;
  onSelect: (selection: "all" | string) => void;
  signedIn: boolean;
  search: string;
  onSearch: (value: string) => void;
  /** Pane split 0.2–0.8 (fraction for the top pane), remembered by the host. */
  split: number;
  onSplitChange?: (split: number) => void;
  onAddComputer?: () => void;
  /** Host actions for a scope row's right-click menu (a space's colour); built-in items come first. */
  scopeRowMenu?: (row: StudioSidebarV1ScopeRow) => readonly MenuSection[] | null;
  onUseThisMac?: () => void;
  onSignIn?: () => void;
  onNew?: () => void;
  /** The Chats header's "+" (Figma 3b.2); without it the header offers only Filter. */
  onNewChat?: () => void;
  onNewSpace?: GroupBySwitcherProps["onNewSpace"];
  /** Rendered between the bottom pane header and the tree (setup checklist, banners). */
  notice?: ReactNode;
  /**
   * Sidebar slice 1b (Figma 97.2): with a lens, the sidebar shows the lens switch under search and renders `rows` from
   * buildSidebarModel as ONE list (Pinned, Live by lens), ending in "Archive N" when `archivedCount` > 0 (slice 3).
   * Without it, the older Computers pane + session tree layout is kept.
   */
  groupBy?: SidebarGroupBy;
  onGroupByChange?: (groupBy: SidebarGroupBy) => void;
  groupByOptions?: GroupBySwitcherProps["groupByOptions"];
  thenBy?: SidebarThenBy;
  onThenByChange?: (thenBy: SidebarThenBy) => void;
  /** Slice 1d (Figma 99.2): the inline create row (null = closed); its hint names the place's computer. */
  inlineCreate?: Omit<SidebarInlineCreateSpec, "computerLabel"> | null;
  /** Slice 1c (Figma 97.9): the Inbox row under search; `count` is what needs you across every computer. */
  inbox?: SidebarInboxSpec;
}

export interface SidebarInboxSpec { count: number; selected: boolean; onOpen: () => void }

/** Figma 97.9 / 97.2: "Inbox" with an orange needs-you count (none at 0); it opens the Inbox page. */
function InboxRow({ count, selected, onOpen }: SidebarInboxSpec) {
  return (
    <button type="button" className="st-row st-sidebar-inbox" aria-current={selected ? "page" : undefined}
      aria-label={count > 0 ? `Inbox, ${count} need you` : "Inbox"} onClick={onOpen}>
      <Inbox aria-hidden strokeWidth={1.75} />
      <span className="st-row-label">Inbox</span>
      {count > 0 ? <span className="st-sidebar-inbox-count" aria-hidden>{count > 99 ? "99+" : count}</span> : null}
    </button>
  );
}

/** The inline row with the computer label its hint names. */
function inlineSpec(computers: readonly TreeComputer[], spec: StudioSidebarProps["inlineCreate"]): SidebarInlineCreateSpec | null {
  if (!spec) return null;
  return { ...spec, computerLabel: computers.find((computer) => computer.id === spec.place.computerId)?.label ?? "this computer" };
}

type OptionAProps = Omit<StudioSidebarProps, "groupBy"> & {
  groupBy: SidebarGroupBy;
  identities: ReadonlyMap<string, ComputerIdentity> | null;
};

/** Sidebar slice 1b/3: search, Inbox, the lens switch, then one list of zones (and the Archive row via `tree`). */
function GroupedSidebar(props: OptionAProps) {
  const { rows, signedIn, search, onSearch, onSignIn, onNew, notice, groupBy, groupByOptions, onGroupByChange, thenBy, onThenByChange, inlineCreate, inbox, onNewSpace,
    split: _split, onSplitChange: _onSplitChange, onAddComputer, onSelect, computers, selection, identities,
    onUseThisMac: _onUseThisMac, onNewChat: _onNewChat, ...tree } = props;
  const onNewInComputer = tree.onNewInComputer ?? (onNew ? () => onNew() : undefined);
  const compact = groupBy === "workspace";
  return (
    <div className="st-sidebar ph-no-capture" data-group-by={groupBy} data-sidebar-density={compact ? "compact" : undefined}>
      <SidebarSearch value={search} onChange={onSearch} />
      {inbox ? <InboxRow {...inbox} /> : null}
      {!signedIn && onAddComputer ? (
        <div className="st-sidebar-top">
          <SectionHeader label="Computers" count={computers.length} actions={<IconButton icon={Plus} label="Add a computer" onClick={onAddComputer} />} />
          <ComputersList computers={computers} identities={identities} selection={selection} onSelect={onSelect} />
        </div>
      ) : null}
      <GroupBySwitcher value={groupBy} onChange={onGroupByChange} groupByOptions={groupByOptions} thenBy={thenBy} onThenByChange={onThenByChange} onNewSpace={onNewSpace} />
      <div className="st-sidebar-bottom">
        {notice}
        <SidebarTree rows={rows} {...tree} compact={compact} statusDot label="Sessions" onNewInComputer={onNewInComputer} inlineCreate={inlineSpec(computers, inlineCreate)} />
        {signedIn ? null : (
          <EmptyState align="start" icon={Server} title="Add a Matrix computer" description="Sign in to run agents on a cloud computer that stays on when your Mac sleeps." actions={<Button tone="studio" variant="outline" size="sm" onClick={onSignIn}>Sign in</Button>} />
        )}
      </div>
    </div>
  );
}

function NoComputers({ search, onSearch, onAddComputer, onUseThisMac }: Pick<StudioSidebarProps, "search" | "onSearch" | "onAddComputer" | "onUseThisMac">) {
  return (
    <div className="st-sidebar ph-no-capture">
      <SidebarSearch value={search} onChange={onSearch} />
      <SectionHeader label="Computers" count={0} />
      <EmptyState
        align="start"
        icon={Laptop}
        title="No computers yet"
        description="Connect a computer to run terminals and agents on it."
        actions={(
          <>
            <Button tone="studio" variant="primary" size="sm" onClick={onAddComputer}>Connect a computer</Button>
            {onUseThisMac ? <Button tone="studio" variant="outline" size="sm" onClick={onUseThisMac}>Use This computer</Button> : null}
          </>
        )}
      />
    </div>
  );
}

function ComputersList({ computers, selection, onSelect, identities }: Pick<StudioSidebarProps, "computers" | "selection" | "onSelect"> & { identities: ReadonlyMap<string, ComputerIdentity> | null }) {
  const showAll = computers.length > 1;
  const running = computers.reduce((sum, c) => sum + countRunning(c), 0);
  const scrolls = computers.length + (showAll ? 1 : 0) > TOP_PANE_MAX_ROWS;
  const ids = [...(showAll ? ["all"] : []), ...computers.map((c) => c.id)];
  const current = ids.includes(selection) ? selection : ids[0];
  // Instance-scoped and position-based, so ids like `ssh:host.one` and `ssh:host-one` never share a DOM id.
  const instance = useId();
  const optionId = (id: string) => `${instance}-computer-${ids.indexOf(id)}`;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = ids.indexOf(current ?? "");
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(ids.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    else return;
    event.preventDefault();
    const id = ids[next];
    if (!id) return;
    onSelect(id);
    const list = event.currentTarget;
    requestAnimationFrame(() => list.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus());
  };
  return (
    <div role="listbox" aria-label="Computers" onKeyDown={onKeyDown} style={{ display: "flex", flexDirection: "column", gap: 1, maxHeight: TOP_PANE_MAX_ROWS * SIDEBAR_ROW_HEIGHT - 1, overflowY: scrolls ? "auto" : undefined }}>
      {showAll ? (
        <div id={optionId("all")} role="option" aria-selected={selection === "all"} tabIndex={current === "all" ? 0 : -1} className="st-row" onClick={() => onSelect("all")} onKeyDown={(e) => { if (e.key === "Enter") onSelect("all"); }}>
          <STUDIO_RAIL_ICONS.studio aria-hidden strokeWidth={1.75} />
          <span className="st-row-label" data-weight="medium">All computers</span>
          <span className="st-row-meta">{running > 0 ? `${running} running` : "idle"}</span>
        </div>
      ) : null}
      {computers.map((computer) => (
        <ComputerRow
          key={computer.id}
          id={optionId(computer.id)}
          role="option"
          label={computer.label}
          kind={computer.kind}
          connection={computer.connection}
          identity={identities?.get(computer.id)}
          meta={computerMeta(computer)}
          stale={computer.stale}
          selected={selection === computer.id || !showAll}
          focused={current === computer.id}
          onClick={() => onSelect(computer.id)}
          onKeyDown={(event) => { if (event.key === "Enter") onSelect(computer.id); }}
        />
      ))}
    </div>
  );
}

const PANE_DRAG_THRESHOLD_PX = 4;

function PaneDivider({ container, split, onPreview, onCommit, label = "Resize computers pane" }: { container: RefObject<HTMLDivElement | null>; split: number; onPreview: (split: number | null) => void; onCommit?: (split: number) => void; label?: string }) {
  const dragging = useRef<{ pointerId: number; clientY: number; height: number; split: number; next?: number } | null>(null);
  const stop = (pointerId: number, commit = false) => {
    const drag = dragging.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragging.current = null;
    onPreview(null);
    if (commit && drag.next !== undefined && drag.next !== drag.split) onCommit?.(drag.next);
  };
  return (
    <div
      className="st-pane-divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuemin={20}
      aria-valuemax={80}
      aria-valuenow={Math.round(split * 100)}
      tabIndex={0}
      onPointerDown={(event) => {
        const height = container.current?.getBoundingClientRect().height;
        if (event.button !== 0 || !height || dragging.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragging.current = { pointerId: event.pointerId, clientY: event.clientY, height, split };
      }}
      onPointerMove={(event) => {
        const drag = dragging.current;
        if (!drag || drag.pointerId !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const offset = event.clientY - drag.clientY;
        if (drag.next === undefined && Math.abs(offset) < PANE_DRAG_THRESHOLD_PX) return;
        drag.next = clampPaneSplit(drag.split + offset / drag.height);
        onPreview(drag.next);
      }}
      onDoubleClick={() => onCommit?.(STUDIO_PANE_SPLIT.default)}
      onPointerUp={(event) => stop(event.pointerId, true)}
      onPointerCancel={(event) => stop(event.pointerId)}
      onLostPointerCapture={(event) => stop(event.pointerId)}
      onKeyDown={(event) => {
        let next: number;
        switch (event.key) {
          case "ArrowUp": next = split - 0.05; break;
          case "ArrowDown": next = split + 0.05; break;
          case "Home": next = 0; break;
          case "End": next = 1; break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        onCommit?.(clampPaneSplit(next));
      }}
    />
  );
}

function SidebarAgentsEmpty({ search, onNew, onNewChat }: Pick<StudioSidebarProps, "search" | "onNew" | "onNewChat">) {
  if (search.trim()) return <p className="st-v1-empty">No matching sessions.</p>;
  const start = onNewChat ?? onNew;
  return (
    <EmptyState align="start" icon={STUDIO_RAIL_ICONS.agents} title="No agents here yet"
      description={onNewChat ? "Start a chat or run an agent in a terminal." : "Run an agent in a terminal to see it here."}
      actions={start ? <Button tone="studio" variant="outline" size="sm" onClick={start}>
        {onNewChat ? "Start a chat" : "Open a terminal"}
      </Button> : undefined} />
  );
}

function StudioSidebarV1(props: StudioSidebarProps & { v1: StudioSidebarV1Props }) {
  const {
    v1, onAddProject, computers, signedIn, selection: _selection, onSelect: _onSelect, rows: _rows,
    groupBy: _groupBy, onGroupByChange: _onGroupByChange, groupByOptions: _groupByOptions,
    thenBy: _thenBy, onThenByChange: _onThenByChange, onSignIn, onUseThisMac: _onUseThisMac,
    search, onSearch, split, onSplitChange, onAddComputer, onNew, onNewChat, notice, inlineCreate, inbox, scopeRowMenu, ...tree
  } = props;
  const library=useLibrary();
  const [browsing,setBrowsing]=useState(false);
  const container = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const inlineTrigger = useRef<HTMLButtonElement | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const rememberInlineTrigger = ({ target }: { target: EventTarget }) => {
    if (target instanceof Element) {
      const button = target.closest<HTMLButtonElement>(".st-row-menu-boundary button");
      if (button) inlineTrigger.current = button;
    }
  };
  const sessions = useMemo(() => library && (browsing || search)
    ? v1.model.browseSessions?.() ?? v1.model
    : v1.model, [library, browsing, search, v1.model]);
  const sessionTree=(
          <SidebarTree rows={sessions.rows} {...tree} label="Sessions" agentsPane statusDot inlineCreate={inlineSpec(computers, inlineCreate)}
            onInlineCreateClose={(result) => {
              tree.onInlineCreateClose?.(result);
              const trigger = inlineTrigger.current;
              inlineTrigger.current = null;
              if (!result && trigger?.isConnected) requestAnimationFrame(() => { if (trigger.isConnected) trigger.focus(); });
            }}
          />
  );
  const showTabs=library && !search && !inlineCreate;
  const allCount=library?.model.inventory?.().filter(row=>row.type==="chat"||row.type==="session").length ?? library?.model.sections.flatMap(section=>section.rows).find(row=>row.scope.kind==="all")?.count;
  const paneSplit=preview ?? (showTabs && !browsing && split===STUDIO_PANE_SPLIT.default ? 0.69 : split);
  return (
    <div className="st-sidebar st-sidebar-v1 ph-no-capture" data-library={library ? "" : undefined} onFocusCapture={rememberInlineTrigger} onPointerDownCapture={rememberInlineTrigger}>
      <SidebarSearch value={search} onChange={onSearch} inputRef={searchRef} onClick={library?.onSearchStudio} placeholder={library ? "Search Studio" : "Search"} ariaLabel="Search" />
      {library?<div className="st-library-index">
        <button type="button" data-studio-nav="" className="st-row st-library-all" aria-pressed={!!library.page && views.some(page=>page===library.page)} onClick={()=>{setBrowsing(false);library.show("All sessions");}}>
          <LayoutList aria-hidden/>All sessions<span className="st-v1-scope-spacer"/><span className="st-row-meta" aria-hidden>{allCount}</span>
        </button>
        {inbox && <InboxRow {...inbox}/>}
      </div>:inbox ? <InboxRow {...inbox} /> : null}
      <div className="st-v1-panes" ref={container}>
        <div className="st-sidebar-top" style={showTabs && !browsing && split===STUDIO_PANE_SPLIT.default && preview===null ? {maxHeight:"69%"} : {flexBasis:`${Math.round(paneSplit * 100)}%`}}>
          <SidebarScopePane {...v1} query={library ? search : ""} clearQuery={() => onSearch("")} onOpenScope={tree.onOpenScope} canOpenScope={tree.canOpenScope} onAddComputer={onAddComputer} onAddProject={onAddProject} rowMenu={scopeRowMenu}
            onOpenTerminalInTab={tree.onOpenTerminalInTab ?? tree.onOpen} wrapRow={tree.wrapRow}
            rowActions={({ scope, label }) => {
              if (scope.kind === "all" || scope.kind === "space") return null;
              const computerId = scope.kind === "computer" ? scope.id : scope.computerId;
              if (!computerId) return null;
              const project = scope.kind === "project" ? computers.find((computer) => computer.id === computerId)?.projects.find((item) => item.id === scope.id) : undefined;
              const sections = tree.newMenuFor?.(computerId, project);
              const chooser = scope.kind === "computer" ? tree.terminalChooserFor?.(computerId) : null;
              if (chooser) return <RowTerminalChooser chooser={chooser} sections={sections} label={`New in ${label}`} />;
              if (sections?.length) return <RowNewMenu sections={sections} label={`New in ${label}`} />;
              if (scope.kind === "computer" && tree.onNewInComputer) {
                return <IconButton icon={Plus} label={`New terminal on ${label}`} onClick={() => tree.onNewInComputer?.(computerId)} />;
              }
              return null;
            }}
          />
        </div>
        <PaneDivider container={container} split={paneSplit} onPreview={setPreview} onCommit={onSplitChange} label="Resize scopes pane" />
        <div className="st-sidebar-bottom">
          {showTabs ? <>
            {notice}
            {browsing && <div className="st-library-tree">
              <SectionHeader section="agents" label={`${library ? "Sessions" : "Agents"}${v1.selection.kind === "all" ? "" : ` · ${v1.model.label}`} · ${sessions.count}`}/>
              {sessionTree}
            </div>}
            <LibrarySessions browse={<IconButton icon={browsing?PanelTop:ListTree} label={browsing?"Show open tabs":"Browse sessions in sidebar"} onClick={()=>setBrowsing(!browsing)}/>}/>
          </> : <>
          <SectionHeader section="agents" label={`${library ? "Sessions" : "Agents"}${v1.selection.kind === "all" ? "" : ` · ${v1.model.label}`} · ${sessions.count}`}
            actions={library && !inlineCreate ? <IconButton icon={PanelTop} label="Show open tabs" onClick={()=>{onSearch("");setBrowsing(false);}}/>:onNewChat ? <IconButton className="st-agents-new-chat" icon={STUDIO_KIND_ICONS.chat} label="New chat" onClick={onNewChat} /> : undefined} />
          {notice}
          {sessionTree}
          {sessions.rows.length === 0 && !inlineCreate ? <SidebarAgentsEmpty search={search} onNew={onNew} onNewChat={onNewChat} /> : null}
          </>}
          {!signedIn && onSignIn ? (
            <EmptyState align="start" icon={Server} title="Add a Matrix computer"
              description="Sign in to run agents on a cloud computer that stays on when your computer sleeps."
              actions={<Button tone="studio" variant="outline" size="sm" onClick={onSignIn}>Sign in</Button>} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Figma Sidebar board `3097:50985`: two panes. Top: "Computers N", All computers, one row per computer.
 * Bottom: the tree for the selection. Variants: all, one computer (no All row), many (top scrolls),
 * no computers (card), signed out (This computer and SSH only + "Add a Matrix computer").
 */
export function StudioSidebar(props: StudioSidebarProps) {
  // The Archive row belongs to the lens list (GroupedSidebar); the older two-pane layout has no Live to end.
  const { v1, onAddProject: _onAddProject, computers, rows, selection, onSelect, signedIn, search, onSearch, split, onSplitChange,
    onAddComputer, onUseThisMac, onSignIn, onNew, onNewChat, notice, inlineCreate, inbox, onNewSpace: _onNewSpace,
    archivedCount: _archivedCount, onOpenArchive: _onOpenArchive, ...tree } = props;
  const container = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  // Computer identity (Figma section 89): the marks the tabs use (the owner's choice, else the default), shown only
  // with several computers. The sidebar publishes its computers so Settings, the computer page and the picker resolve
  // the same identities.
  // Each computer's DEVICE name (else its label): the store resolves the display names from them (Hamed 16:2x).
  const known = computers.map((computer) => `${computer.id}\t${computer.deviceName ?? computer.label}`).join("\n");
  useEffect(() => {
    computerIdentityStore.setKnown(known ? known.split("\n").map((line) => { const [id, name] = line.split("\t"); return { id: id!, name: name ?? id! }; }) : []);
  }, [known]);
  const computerIds = computers.map((computer) => computer.id).join("\n");
  const { entries } = useComputerIdentityState();
  const assigned = useMemo(() => {
    const ids = computerIds ? computerIds.split("\n") : [];
    return assignComputerIdentities(ids, computerIdentityStore.stored(ids, entries));
  }, [computerIds, entries]);
  const identities = computers.length > 1 ? assigned : null;
  // Hamed: computers rename; the sidebar shows the owner's name for each, else its default label.
  const named = useMemo(() => computers.map((computer) => {
    const name = computerIdentityStore.nameOf(computer.id, computer.label, { ...computerIdentityStore.getSnapshot(), entries });
    return name === computer.label ? computer : { ...computer, label: name };
  }), [computers, entries]);
  const [preview, setPreview] = useState<number | null>(null);
  if (v1) return <StudioSidebarV1 {...props} v1={v1} />;
  if (computers.length === 0) return <NoComputers search={search} onSearch={onSearch} onAddComputer={onAddComputer} onUseThisMac={onUseThisMac} />;
  if (props.groupBy) return <GroupedSidebar {...props} computers={!signedIn && onAddComputer ? named : computers} identities={identities} groupBy={props.groupBy} />;
  const selected = named.find((c) => c.id === selection);
  // Filter (Figma 3b.2, both headers) filters the sidebar through its search field.
  const focusSearch = () => searchRef.current?.focus();
  const firstSection = rows.findIndex((row) => row.type === "section");
  const treeRows = firstSection < 0 ? rows : rows.slice(0, firstSection);
  const dockRows = firstSection < 0 ? [] : rows.slice(firstSection);
  return (
    <div className="st-sidebar ph-no-capture" ref={container}>
      <SidebarSearch value={search} onChange={onSearch} inputRef={searchRef} />
      {inbox ? <InboxRow {...inbox} /> : null}
      <div className="st-sidebar-top" style={{ maxHeight: `${Math.round((preview ?? split) * 100)}%` }}>
        <SectionHeader label="Computers" count={computers.length} actions={<>
          <IconButton icon={ListFilter} label="Filter computers" onClick={focusSearch} />
          {onAddComputer ? <IconButton icon={Plus} label="Add a computer" onClick={onAddComputer} /> : null}
        </>} />
        <ComputersList computers={named} selection={selection} onSelect={onSelect} identities={identities} />
        {signedIn ? null : (
          <EmptyState align="start" icon={Server} title="Add a Matrix computer" description="Sign in to run agents on a cloud computer that stays on when your Mac sleeps." actions={<Button tone="studio" variant="outline" size="sm" onClick={onSignIn}>Sign in</Button>} />
        )}
      </div>
      <PaneDivider container={container} split={split} onPreview={setPreview} onCommit={onSplitChange} />
      <div className="st-sidebar-bottom">
        <SectionHeader
          label={selection === "all" ? "All computers" : (selected?.label ?? "Computer")}
          note={selection === "all" ? "grouped by computer" : undefined}
          emphasis="strong"
          actions={<IconButton icon={ListFilter} label="Filter sessions" onClick={focusSearch} />}
        />
        {notice}
        {/* Figma 3b.13: "+" sits on each computer row; a host without per-computer targeting gets its New there. */}
        <SidebarTree rows={treeRows} {...tree} label="Sessions by computer" onNewInComputer={tree.onNewInComputer ?? (onNew ? () => onNew() : undefined)} inlineCreate={inlineSpec(computers, inlineCreate)} />
        {/* Figma 3b.2: Pinned and Chats dock at the bottom with their own scroll, so chat history stays reachable. */}
        <div className="st-sidebar-dock">
          <SidebarTree rows={dockRows} {...tree} label="Chats" initialHeight={dockRows.length * SIDEBAR_ROW_HEIGHT} sectionActions={tree.sectionActions ?? ((section) => (section === "chats" ? <>
            <IconButton icon={ListFilter} label="Filter chats" onClick={focusSearch} />
            {onNewChat ? <IconButton icon={Plus} label="New chat" onClick={onNewChat} /> : null}
          </> : null))} />
        </div>
      </div>
    </div>
  );
}
