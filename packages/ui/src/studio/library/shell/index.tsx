"use client";

import { ChevronLeft, ChevronRight, GitBranch, List, MessageSquare, PanelLeft, Plus, Settings2, SquareTerminal, Terminal } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey } from "../../model/sidebar-v1";
import type { SidebarRow } from "../../model/session-tree";
import { STUDIO_COMPUTER_ICONS, STUDIO_KIND_ICONS } from "../../icon-map";
import { HerdrAgentMark } from "../../../terminal/HerdrAgentMark";
import { LibraryContext, directories, type LibraryPage, type LibraryProps, type LibraryState } from "../../shell/LibraryContext";
import { modifierLabel, useLibraryBindings } from "../../shell/library-bindings";
import type { Row as KeyRow } from "../../shell/library-navigation";
import type { MenuEntry } from "../../shell/Menu";
import type { TabView } from "../../shell/TabBar";
import { useLibraryKeys } from "../../shell/use-library-keys";
import { Flyout, Icon, Machine, Row, Sheet, moveTab, orderedTabs, pin, type TabItem, type TabOrder } from "../ui";
import { useLibraryMotion } from "../ui/motion";
import { Frame } from "./Frame";
import { Library } from "./Library";
import { domain, initialNavigation, loc, stepHistory, visit, type Directory, type LibraryLocation } from "./nav";
import { closePlace, keepPlace, movePlace, openPlace, overview, pinPlace, previewPlace, type PlaceState } from "./placeTabs";
import { readLibraryLayout, writeLibraryLayout } from "./preferences";
import { Places, PlaceMark, placeDirectory, placeId, placeKind, type PlaceRow } from "./Places";
import { NoOpenTabs, Workspace } from "./Workspace";
import { closeSession, openFocus, reopenSession, setWindowTabs } from "./windowModel";
import "./library.css";

type SessionRow = Extract<SidebarRow, { type: "session" | "chat" }>;
type FlyoutKind = "places" | "new" | "agent";
type PlaceDialog =
  | { kind: "edit"; row: PlaceRow; anchor: HTMLElement }
  | { kind: "membership"; resource: "project"; place: PlaceRow; anchor: HTMLElement }
  | { kind: "membership"; resource: "tab"; tab: SessionRow; anchor: HTMLElement };
export interface LibraryRenderState {
  route: LibraryLocation;
  place?: PlaceRow;
  lib: LibraryState;
  dialog: PlaceDialog | null;
  onDialog: (dialog: PlaceDialog | null) => void;
  onRoute: (route: LibraryLocation) => void;
  onSearch: (anchor: HTMLElement) => void;
}

export interface LibraryShellProps extends Omit<LibraryProps, "children"> {
  brand: ReactNode;
  rail: ReactNode;
  main: ReactNode;
  footer?: ReactNode;
  overlay?: ReactNode;
  statusActions?: ReactNode;
  sidebarExtra?: ReactNode;
  rightPanel?: ReactNode;
  sidebarWidth?: number;
  onSidebarWidthChange?: (width: number) => void;
  nativeLights?: boolean;
  onToggleSidebar: () => void;
  onCloseWindow?: () => void;
  onSplit?: () => void;
  onSettings?: (anchor: HTMLElement) => void;
  onShortcuts?: () => void;
  onDetach?: (place: PlaceRow) => void;
  focusedPlace?: string;
  renderPage?: (state: LibraryRenderState) => ReactNode;
  renderDialogs?: (state: LibraryRenderState) => ReactNode;
}

const ALL: PlaceRow = { key: "all", scope: STUDIO_SIDEBAR_ALL, label: "All computers" };
const EMPTY_ORDER: TabOrder = { order: [], pins: [] };
const isSession = (tab: TabView) => tab.kind === "terminal" || tab.kind === "chat";

function entriesFor(row: PlaceRow | undefined): TabView["computer"] {
  return row?.computer ? { ...row.computer, name: row.label } : { name: row?.label ?? "", kind: "matrix", connection: "unavailable" };
}

function machineName(name: string) {
  return name === "This Mac" ? "This computer" : name;
}

export function LibraryShell(props: LibraryShellProps) {
  return <LibraryRoot key={props.account ?? "local"} {...props} />;
}

function LibraryRoot(host: LibraryShellProps) {
  const { activeId, model } = host;
  useLibraryMotion();
  const keys = useLibraryBindings();
  const [hint, setHint] = useState<KeyRow>();
  const [quick, setQuick] = useState(false);
  const [placesVisible, setPlacesVisible] = useState(true);
  const [detached, setDetached] = useState(() => host.focusedPlace ? openFocus(host.focusedPlace) : undefined);
  const [flyout, setFlyout] = useState<{ kind: FlyoutKind; anchor: HTMLElement; open: boolean }>();
  const [dialog, onDialog] = useState<PlaceDialog | null>(null);
  const [restoredLayout, setRestoredLayout] = useState(false);
  const [sessionOrders, setSessionOrders] = useState<Record<string, TabOrder>>({});
  const jump = useRef<Array<() => void>>([]);
  const search = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const pendingOverview = useRef(false);
  const previous = useRef(activeId);
  const scopes = {
    Computers: (model.sections.find(section => section.id === "computers")?.rows ?? []).filter(row => row.scope.kind === "computer")
      .map(row => row.label === "This Mac" ? { ...row, label: machineName(row.label) } : row),
    Projects: model.sections.find(section => section.id === "projects")?.rows ?? [],
    Spaces: model.spaces ?? [],
  };
  const places = [ALL, ...scopes.Computers, ...scopes.Projects, ...scopes.Spaces];
  const selection = studioSidebarV1ScopeKey(host.selection);
  const initialPlace = detached?.place ?? selection;
  const [placeState, setPlaceState] = useState<PlaceState>(() => ({
    active: initialPlace, tabs: [{ id: initialPlace, preview: false, location: overview(initialPlace) }],
  }));
  const [nav, setNav] = useState(() => initialNavigation(activeId ? { kind: "host", tab: activeId } : overview(initialPlace)));
  const route = loc(nav) ?? overview(initialPlace);
  const currentPlace = "place" in route ? route.place : selection;
  const place = places.find(row => placeId(row) === currentPlace) ?? ALL;
  const browser = Boolean(host.browser);
  const collapsed = detached ? detached.edge === "top" : Boolean(host.collapsed);
  const sessions = (host.inventory?.() ?? model.inventory?.(STUDIO_SIDEBAR_ALL) ?? [...model.rows, ...model.terminalRows])
    .filter((row): row is SessionRow => row.type === "session" || row.type === "chat");
  const sessionIdSet = new Set((model.inventory?.(place.scope) ?? [...model.rows, ...model.terminalRows]).flatMap(row => {
    return row.type === "session" && row.terminalKey ? [row.key, row.terminalKey] : [row.key];
  }));
  const [owners, setOwners] = useState<Record<string, string>>({});
  const sessionTabs = host.tabs.filter(tab => {
    if (!isSession(tab) || detached?.closed.includes(tab.id)) return false;
    const key = host.sessionKey?.(tab.id);
    return place.scope.kind === "all" || owners[tab.id] === currentPlace || route.kind === "session" && route.tab === tab.id
      || Boolean(key && sessionIdSet.has(key));
  });
  const sessionOrder = sessionOrders[currentPlace] ?? EMPTY_ORDER;
  const sessionIds = orderedTabs(sessionTabs.map(tab => tab.id), sessionOrder);
  const sessionView = (id: string) => sessionTabs.find(tab => tab.id === id);
  const sessionRow = (id: string) => {
    const key = host.sessionKey?.(id);
    return key ? sessions.find(row => row.key === key || (row.type === "session" && row.terminalKey === key)) : undefined;
  };
  const placeRow = (id: string) => places.find(row => placeId(row) === id);
  const placeIds = placeState.tabs.filter(tab => Boolean(placeRow(tab.id))).map(tab => tab.id);
  const hostTabs = host.tabs.filter(tab => !isSession(tab));
  const dropTransient = () => { setFlyout(current => current?.open ? { ...current, open: false } : current); onDialog(null); setQuick(false); };

  const storageKey = `studio.library.layout.v1:${host.account ?? "local"}`;
  useEffect(() => {
    if (detached) return;
    try {
      const layout = readLibraryLayout(window.localStorage.getItem(storageKey));
      if (layout) {
        setPlacesVisible(layout.placesVisible);
        if (layout.places.tabs.length) setPlaceState(layout.places);
        setSessionOrders(layout.sessions);
      }
    } catch (error) {
      console.warn("Could not read the Studio Library layout", error instanceof Error ? error.name : "StorageError");
    }
    setRestoredLayout(true);
  }, [storageKey, Boolean(detached)]);
  useEffect(() => {
    if (!restoredLayout || detached) return;
    try {
      const value = writeLibraryLayout({ placesVisible, places: placeState, sessions: sessionOrders });
      window.localStorage.setItem(storageKey, value);
    } catch (error) {
      console.warn("Could not save the Studio Library layout", error instanceof Error ? error.name : "StorageError");
    }
  }, [restoredLayout, storageKey, placesVisible, placeState, sessionOrders, detached]);

  useEffect(() => {
    if (previous.current === activeId) return;
    previous.current = activeId;
    const tab = host.tabs.find(item => item.id === activeId);
    if (!tab) return;
    const keepOverview = pendingOverview.current;
    pendingOverview.current = false;
    if (isSession(tab)) {
      setOwners(current => Object.fromEntries([...Object.entries(current).filter(([id]) => id !== tab.id).slice(-499), [tab.id, currentPlace]]));
      const next = { kind: "session", place: currentPlace, tab: tab.id } as const;
      setPlaceState(current => keepPlace(current, next));
      setNav(current => visit(current, next));
    } else if (!keepOverview) setNav(current => visit(current, { kind: "host", tab: tab.id }));
  }, [activeId]);

  function apply(next: LibraryLocation) {
    dropTransient();
    if ("place" in next) {
      const row = placeRow(next.place);
      if (row) host.onSelect(row.scope);
      if (next.kind === "session") host.onActivate(next.tab);
      else if (!host.renderPage && row && row.scope.kind !== "all" && host.canOpen(row.scope) && !row.unavailable) {
        pendingOverview.current = true;
        host.openScope(row.scope);
      }
    } else if (next.kind === "host" && next.tab) host.onActivate(next.tab);
  }
  function navigate(next: LibraryLocation) {
    setNav(current => visit(current, next));
    apply(next);
  }
  function showOverview() {
    navigate(overview(placeState.active ?? currentPlace));
  }
  function choose(row: PlaceRow) {
    const id = placeId(row);
    const next = previewPlace(placeState, id);
    if (next.active !== id) return;
    const saved = next.tabs.find(tab => tab.id === id)?.location;
    setPlaceState(next);
    navigate(saved && saved.kind === "session" && host.tabs.some(tab => tab.id === saved.tab) ? saved : overview(id));
  }
  function activate(id: string) {
    if (placeIds.includes(id)) {
      const opened = openPlace(placeState, id);
      setPlaceState(opened.state);
      const next = opened.location;
      const showingPlace = "place" in route && route.place === id;
      navigate(showingPlace || (next.kind === "session" && !host.tabs.some(tab => tab.id === next.tab)) ? overview(id) : next);
      return;
    }
    const selected = host.tabs.find(tab => tab.id === id);
    if (selected && isSession(selected)) {
      if (detached) setDetached(reopenSession(detached, id));
      const next = { kind: "session", place: currentPlace, tab: id } as const;
      setPlaceState(current => keepPlace(current, next));
      navigate(next);
    } else navigate({ kind: "host", tab: id });
  }
  function close(id: string) {
    if (placeIds.includes(id)) {
      const result = closePlace(placeState, id);
      setPlaceState(result.state);
      if (result.location) navigate(result.location);
      return;
    }
    if (detached) {
      setDetached(closeSession(detached, id));
      if (id === activeId) {
        const next = sessionIds.find(candidate => candidate !== id);
        if (next) activate(next);
        else showOverview();
      }
      return;
    }
    host.onClose(id);
    if (id === activeId && sessionIds.length <= 1) showOverview();
  }
  function changeOrder(change: (ids: string[], order: TabOrder) => TabOrder) {
    setSessionOrders(current => Object.fromEntries([
      ...Object.entries(current).filter(([id]) => id !== currentPlace).slice(-99),
      [currentPlace, change(sessionIds, current[currentPlace] ?? EMPTY_ORDER)],
    ]));
  }
  function moveSession(id: string, dest: string) {
    changeOrder((ids, order) => moveTab(ids, order, id, dest));
  }
  function moveTop(id: string, dest: string) {
    if (placeIds.includes(id) && placeIds.includes(dest)) setPlaceState(current => movePlace(current, id, dest));
  }
  function seek(delta: -1 | 1) {
    return stepHistory(nav, delta, next => {
      if ("place" in next && !placeRow(next.place)) return false;
      return !("tab" in next) || next.tab == null || host.tabs.some(tab => tab.id === next.tab);
    });
  }
  function travel(delta: -1 | 1) {
    const next = seek(delta);
    const target = loc(next);
    if (!target || next === nav) return;
    if ("place" in target) setPlaceState(current => previewPlace(current, target.place));
    setNav(next);
    apply(target);
  }
  function newSession(action: () => void) {
    dropTransient();
    setPlaceState(current => keepPlace(current));
    action();
  }
  function show(page: LibraryPage | null, jumpMode = false) {
    if (!page) showOverview();
    else if (directories.some(name => name === page)) navigate({ kind: "directory", directory: page as Directory });
    else navigate({ kind: "sessions", view: page as Extract<LibraryLocation, { kind: "sessions" }>["view"] });
    setQuick(jumpMode);
  }
  const sessionSelected = route.kind === "session" || route.kind === "host" ? activeId : null;
  const activePlaceTab = "place" in route ? placeState.active : undefined;
  const selectedTop = route.kind === "host" ? hostTabs.find(tab => tab.id === activeId)?.id : activePlaceTab;
  const top = [...placeState.tabs.flatMap(tab => {
    const row = placeRow(tab.id);
    if (!row) return [];
    return [{ id: tab.id, title: row.label, kind: row.scope.kind === "project" ? "project" : "computer", computer: entriesFor(row) } satisfies TabView];
  }), ...hostTabs];
  const left = sessionIds.flatMap(id => sessionView(id) ?? []);
  const searchStudio = () => host.onSearchStudio?.();
  function showFlyout(kind: FlyoutKind, anchor: HTMLElement) {
    setFlyout(current => ({ kind, anchor, open: !(current?.open && current.kind === kind && current.anchor === anchor) }));
  }
  const onSearch = () => searchStudio();
  const pickPlaceAnchor = () => frame.current?.querySelector<HTMLButtonElement>('[aria-label="Open place"]') ?? search.current;
  const lib: LibraryState = {
    ...host, children: null, keys, top: detached ? [] : top, left, activeTop: selectedTop ?? null, activeLeft: sessionSelected,
    preview: placeState.tabs.find(tab => tab.preview)?.id ?? null,
    pinned: [...placeState.tabs.filter(tab => tab.pinned).map(tab => tab.id), ...sessionOrder.pins],
    scopes, page: route.kind === "directory" ? route.directory : route.kind === "sessions" ? route.view ?? "All sessions" : null,
    quick, hint, jump, show, choose, onClose: close, onActivate: activate,
    onOpen(row) { newSession(() => host.onOpen(row)); },
    onNew() { newSession(host.onNew); },
    onNewChat() { newSession(host.onNewChat); },
    keep() { setPlaceState(current => keepPlace(current)); },
    move(id, index) { const dest = (placeIds.includes(id) ? placeIds : sessionIds)[index]; if (dest) (placeIds.includes(id) ? moveTop : moveSession)(id, dest); },
    pin(id) { if (placeIds.includes(id)) setPlaceState(current => pinPlace(current, id)); else changeOrder((ids, order) => pin(ids, order, id)); },
    history(delta) { travel(delta < 0 ? -1 : 1); },
    backward: seek(-1) !== nav, forward: seek(1) !== nav,
    editPlace(row, anchor = pickPlaceAnchor() ?? undefined) { if (anchor) onDialog({ kind: "edit", row, anchor }); },
    appearance: () => undefined,
    owner: id => placeRow(id),
    appsVisible: Boolean(activeId && host.isAppsTab?.(activeId)),
    returnFromApps() {
      const earlier = nav.entries.slice(0, nav.at).reverse().find(item => !("tab" in item) || item.tab && host.tabs.some(tab => tab.id === item.tab) && !host.isAppsTab?.(item.tab));
      if (earlier) navigate(earlier);
      else showOverview();
    },
  };
  useLibraryKeys(lib, setHint, () => setQuick(false));

  function placeEdit(place: PlaceRow) {
    if (host.renderDialogs) lib.editPlace(place);
    else host.scopeMenu?.(place)?.flatMap(section => section.items).find(item => item.id === "space-rename")?.onSelect();
  }
  function membership(anchor: HTMLElement, entry: MenuEntry) {
    dropTransient();
    setMembershipMenu({ anchor, entry });
  }
  const [membershipMenu, setMembershipMenu] = useState<{ anchor: HTMLElement; entry: MenuEntry }>();
  function startMembership(item: PlaceRow | SessionRow) {
    const anchor = pickPlaceAnchor();
    if (!anchor) return;
    if (host.renderDialogs) {
      onDialog("scope" in item ? { kind: "membership", resource: "project", place: item, anchor }
        : { kind: "membership", resource: "tab", tab: item, anchor });
      return;
    }
    const menus = "scope" in item ? host.scopeMenu?.(item) : host.rowMenu?.(item);
    const entry = menus?.flatMap(section => section.items).find(row => row.id === ("scope" in item ? "link-space" : "space-add"));
    if (entry?.children?.length) membership(anchor, entry);
  }
  function items(rows: TabView[], kind: "place" | "session"): TabItem[] {
    return rows.map((tab, index) => {
      const row = kind === "place" ? placeRow(tab.id) : undefined;
      const session = kind === "session" ? sessionRow(tab.id) : undefined;
      const branch = session?.type === "session" ? session.session.git?.branch : session?.chat.git?.branch;
      const MachineIcon = STUDIO_COMPUTER_ICONS[tab.computer.kind];
      const Mark = tab.icon ?? (tab.kind === "chat" ? MessageSquare : STUDIO_KIND_ICONS[tab.kind === "project" ? "project" : "file"]);
      const pinned = lib.pinned.includes(tab.id);
      const move = kind === "place" ? moveTop : moveSession;
      const action = (id: string | undefined) => id && pinned === lib.pinned.includes(id) ? () => move(tab.id, id) : undefined;
      return {
        id: tab.id, title: tab.title, focusId: row ? undefined : `st-tab-${tab.id}`, label: row ? `${placeKind(row)} · ${row.label}` : tab.title,
        preview: lib.preview === tab.id, selected: tab.id === (kind === "place" ? selectedTop : sessionSelected), pinned,
        mark: row ? <PlaceMark row={row} /> : tab.kind === "terminal" ? <HerdrAgentMark agent={tab.agent} decorative /> : <Mark size={16} aria-hidden />,
        detail: branch && <small className="st-lib-session-branch"><GitBranch size={11} />{branch}</small>,
        accessory: kind === "session" && <Machine icon={MachineIcon} label={machineName(tab.computer.name)} />,
        onSelect: () => activate(tab.id), onClose: () => close(tab.id), onPin: row || kind === "session" ? () => lib.pin(tab.id) : undefined,
        onMoveBefore: action(rows[index - 1]?.id), onMoveAfter: action(rows[index + 1]?.id),
        onEdit: row && row.scope.kind !== "computer" && row.scope.kind !== "all" ? { label: row.scope.kind === "space" ? "Edit Space" : "Edit project", select: () => placeEdit(row) } : undefined,
        onDetach: host.onDetach && row && (row.scope.kind === "project" || row.scope.kind === "space") ? () => host.onDetach?.(row) : undefined,
        onAddToSpace: row?.scope.kind === "project" ? () => startMembership(row) : session ? () => startMembership(session) : undefined,
      };
    });
  }
  function create(directory: Directory, anchor: HTMLElement) {
    dropTransient();
    if (directory === "Projects" && host.renderPage) navigate({ kind: "new-project" });
    else host.create?.[directory]?.();
    if (!anchor.isConnected) search.current?.focus();
  }
  const slots: LibraryRenderState = { route, place, lib, dialog, onDialog, onRoute: navigate, onSearch };
  const page = host.renderPage?.(slots) ?? (route.kind === "sessions" || route.kind === "directory" ? (
    <div className="st-lib-empty"><h2>{route.kind === "directory" ? route.directory : route.view ?? "All sessions"}</h2></div>
  ) : null);
  const openNew = (anchor: HTMLElement) => showFlyout("new", anchor);
  const agentChooser = host.newMenu?.flatMap(section => section.items).find(entry => entry.id === "new-terminal")?.panel;
  const toggle = () => detached ? setDetached(setWindowTabs(detached, detached.edge === "top" ? "left" : "top")) : host.onToggleSidebar();
  const topLabel = detached ? "⌘" : modifierLabel(keys.top);
  const leftLabel = detached ? "⌘" : modifierLabel(keys.left);

  return <LibraryContext.Provider value={lib}>
    <Frame frameRef={frame} collapsed={collapsed} native={!browser} nativeLights={host.nativeLights}
      sidebarWidth={host.sidebarWidth} onWidthChange={host.onSidebarWidthChange}
      brand={<>{host.brand}<span className="st-lib-spacer" />
        <Icon icon={ChevronLeft} label="Back" disabled={!lib.backward} action={() => travel(-1)} />
        <Icon icon={ChevronRight} label="Forward" disabled={!lib.forward} action={() => travel(1)} />
        <Icon icon={PanelLeft} label="Toggle sidebar" action={toggle} />
      </>} rail={host.rail}
      footer={<>
        {quick ? <strong role="status">1–9 to open · Esc to cancel</strong> : host.footer}
        <span className="st-lib-spacer" />
        {host.statusActions}
        {host.onSettings && <Icon icon={Settings2} label="Studio settings" onClick={event => host.onSettings?.(event.currentTarget)} />}
        {host.onShortcuts && <Row onClick={host.onShortcuts}>Shortcuts <kbd>?</kbd></Row>}
      </>}
      sidebar={
        <Library scopes={{ ...scopes, Computers: [ALL, ...scopes.Computers] }} activePlace={place} selected={currentPlace}
          allSessions={route.kind === "sessions"} sessionCount={sessions.length} detached={Boolean(detached)} browser={browser}
          onAllSessions={() => show("All sessions")} onChoose={choose} onCreate={create} onSearch={onSearch} onDirectory={show}
          onNewSession={openNew} onNewChat={lib.onNewChat} onNewTerminal={lib.onNew} onOverview={showOverview} searchRef={search}
          sessionTabs={items(left, "session")} modifier={leftLabel} showHints={hint === (detached ? "top" : "left")}
          onMoveSession={moveSession} sidebarExtra={host.sidebarExtra} />
      }>
      <Workspace main={host.main ?? <NoOpenTabs onSearch={onSearch} onNew={openNew} />} page={page} rightPanel={host.rightPanel}
        onEngage={lib.keep} bar={{
          tabs: top.length ? items(top, "place") : [], sessionTabs: detached?.edge === "top" ? items(left, "session") : undefined,
          toggleSidebar: toggle, collapsed, onMoveTab: detached ? moveSession : moveTop, onOpenPlace: anchor => showFlyout("places", anchor),
          onNewSession: openNew, onSearch, onSplit: page == null ? host.onSplit : undefined,
          onTogglePlaces: detached ? toggle : () => setPlacesVisible(current => !current),
          placesVisible: placesVisible && !detached, overviewLabel: place.label, onOverview: showOverview, detached: Boolean(detached),
          pageLabel: route.kind === "sessions" ? route.view ?? "All sessions" : route.kind === "directory" ? route.directory : route.kind === "new-project" ? "New project" : undefined,
          modifier: topLabel, showHints: hint === "top",
          chrome: collapsed && host.onCloseWindow ? <button className="st-lib-window-close" type="button" aria-label="Close Studio window" title="Close window" onClick={host.onCloseWindow} /> : undefined,
        }} />
    </Frame>
    {flyout && <Flyout key={flyout.kind} anchor={flyout.anchor} open={flyout.open} label={flyout.kind === "places" ? "Go to" : "New session"} onClose={dropTransient}>
      {flyout.kind === "places" ? <Places scopes={{ ...scopes, Computers: [ALL, ...scopes.Computers] }} initial={placeDirectory(place)}
        onChoose={choose} onDirectory={directory => show(directory)} onClose={dropTransient}
        onCreate={directory => create(directory, flyout.anchor)} /> : flyout.kind === "agent" ? agentChooser?.() : <div className="st-lib-new-menu">
        <Row onClick={lib.onNewChat}><MessageSquare />New chat <kbd>⌘N</kbd></Row>
        {agentChooser && <Row onClick={() => showFlyout("agent", flyout.anchor)}><Terminal />New agent</Row>}
        <Row onClick={lib.onNew}><SquareTerminal />New terminal <kbd>⌘T</kbd></Row>
        <Row onClick={() => { dropTransient(); searchStudio(); }}><List />Open existing session</Row>
        <Row onClick={() => create("Projects", flyout.anchor)}><Plus />New project</Row>
        {host.create?.Spaces && <Row onClick={() => create("Spaces", flyout.anchor)}><Plus />New Space</Row>}
      </div>}
    </Flyout>}
    {membershipMenu && <Flyout anchor={membershipMenu.anchor} label="Add to Space" onClose={() => setMembershipMenu(undefined)}>
      <Sheet title="Add to Space" onClose={() => setMembershipMenu(undefined)}>
        {membershipMenu.entry.children?.map(item => <Row key={item.id} disabled={item.disabled} onClick={() => {
          item.onSelect();
          setMembershipMenu(undefined);
        }}>{item.label}</Row>)}
      </Sheet>
    </Flyout>}
    {host.overlay}
    {host.renderDialogs?.(slots)}
  </LibraryContext.Provider>;
}
