"use client";

import { Bell, ChevronLeft, ChevronRight, GitBranch, Layers, List, MessageSquare, PanelLeft, Pencil, Pin, Plus, Settings2, SquareTerminal, Terminal } from "lucide-react";
import { toast } from "sonner";
import { cloneElement, useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey } from "../../model/sidebar-v1";
import type { SidebarRow } from "../../model/session-tree";
import { STUDIO_COMPUTER_ICONS, STUDIO_KIND_ICONS } from "../../icon-map";
import { LibraryContext, directories, type LibraryPage, type LibraryProps, type LibraryState } from "../../shell/LibraryContext";
import type { MenuEntry } from "../../shell/Menu";
import type { TabView } from "../../shell/TabBar";
import type { TerminalChooserSource } from "../../shell/SourcedTerminalChooser";
import { LibraryKeyFlyout, modifierLabel, saveWindowTabs, useLibraryKeys, type LibraryAction, type LibraryMode, type NumberTarget } from "../keys";
import { LibraryFind, LibraryPicker, LibrarySessionsPage, SessionMark, sessionEntries, type DraftPlacement, type LibraryChatDraft } from "../sessions";
import { Flyout, Icon, Machine, Row, Sheet, State, moveTab, orderedTabs, pin, type TabItem, type TabOrder } from "../ui";
import { useLibraryMotion } from "../ui/motion";
import { libraryRailPages, LibraryRailPageContext, type LibraryRailPage } from "./railPages";
import { draftPlaces, initialDraft, type LibraryDraftState } from "./ChatDraft";
import { LibraryAgentChoices } from "./AgentLaunch";
import { Frame } from "./Frame";
import { Library } from "./Library";
import { domain, initialNavigation, loc, stepHistory, visit, type Directory, type LibraryLocation } from "./nav";
import { closePlace, keepPlace, movePlace, openPlace, overview, pinPlace, previewPlace, type PlaceState } from "./placeTabs";
import { readLibraryLayout, writeLibraryLayout } from "./preferences";
import { PlaceMark, placeId, placeKind, type PlaceRow } from "./Places";
import { NoOpenTabs, Workspace } from "./Workspace";
import { closeSession, openFocus, reopenSession, setWindowTabs } from "./windowModel";
import "./library.css";

type SessionRow = Extract<SidebarRow, { type: "session" | "chat" }>;
type FlyoutKind = "new" | "agent" | "find";
type PlaceDialog =
  | { kind: "edit"; row?: PlaceRow; anchor: HTMLElement }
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

export { saveDraftSpace, type LibraryDraftState } from "./ChatDraft";

export interface LibraryShellProps extends Omit<LibraryProps, "children"> {
  brand: ReactNode;
  rail: ReactNode;
  main: ReactNode;
  footer?: ReactNode;
  overlay?: ReactNode;
  inline?: ReactNode;
  statusActions?: ReactNode;
  sidebarExtra?: ReactNode;
  railPage?: { id: LibraryRailPage; sidebar: ReactNode; content?: ReactNode; details?: ReactNode; onSearch?: () => void };
  rightPanel?: ReactNode;
  sidebarWidth?: number;
  onSidebarWidthChange?: (width: number) => void;
  nativeLights?: boolean;
  onToggleSidebar: () => void;
  onCloseWindow?: () => void;
  onSplit?: () => void;
  onDetach?: (place: PlaceRow) => void;
  focusedPlace?: string;
  chatDraft?: { id: string; placement: DraftPlacement; render(state: LibraryDraftState): ReactNode };
  agentSource?: () => TerminalChooserSource | null;
  wrapSessionRow?: (row: SessionRow, content: ReactElement, revealWorkspace: () => void) => ReactElement;
  renderPage?: (state: LibraryRenderState) => ReactNode;
  renderDialogs?: (state: LibraryRenderState) => ReactNode;
}

const ALL: PlaceRow = { key: "all", scope: STUDIO_SIDEBAR_ALL, label: "All computers" };
const EMPTY_ORDER: TabOrder = { order: [], pins: [] };
const isSession = (tab: TabView) => tab.kind === "terminal" || tab.kind === "chat";
const sessionBadge = { working: "Working", "needs-you": "Needs you", done: "Done", none: null, dirty: null } as const;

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
  const [mode, setMode] = useState<LibraryMode>();
  const [drafts, setDrafts] = useState<Record<string, LibraryChatDraft>>({});
  const [placesVisible, setPlacesVisible] = useState(true);
  const [detached, setDetached] = useState(() => host.focusedPlace ? openFocus(host.focusedPlace) : undefined);
  const [flyout, setFlyout] = useState<{ kind: FlyoutKind; anchor: HTMLElement; open: boolean; status?: string; agent?: TerminalChooserSource | null }>();
  const [dialog, onDialog] = useState<PlaceDialog | null>(null);
  const [keyPanel, setKeyPanel] = useState<{ panel: "keys" | "settings"; anchor: HTMLElement; open: boolean }>();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const shortcutsButton = useRef<HTMLButtonElement>(null);
  const [restoredLayout, setRestoredLayout] = useState(false);
  const [sessionOrders, setSessionOrders] = useState<Record<string, TabOrder>>({});
  const jump = useRef<Array<() => void>>([]);
  const search = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const pendingOverview = useRef(false);
  const previous = useRef(activeId);
  const computers = (model.sections.find(section => section.id === "computers")?.rows ?? []).filter(row => row.scope.kind === "computer")
    .map(row => row.label === "This Mac" ? { ...row, label: machineName(row.label) } : row);
  const scopes = {
    Computers: computers,
    Projects: model.sections.find(section => section.id === "projects")?.rows ?? [],
    Spaces: [...(model.spaces ?? []), ...computers.flatMap(computer => (computer.children ?? [])
      .filter(row => row.scope.kind === "space" && !row.scope.id.startsWith("user:") && !row.scope.id.startsWith("unsorted:"))
      .map(row => ({ ...row, computer: computer.computer })))],
  };
  const places = [ALL, ...scopes.Computers, ...scopes.Projects, ...scopes.Spaces];
  const selection = studioSidebarV1ScopeKey(host.selection);
  const initialPlace = detached?.place ?? selection;
  const [placeState, setPlaceState] = useState<PlaceState>(() => ({
    active: initialPlace, tabs: [{ id: initialPlace, preview: false, location: overview(initialPlace) }],
  }));
  const [nav, setNav] = useState(() => initialNavigation(activeId ? { kind: "host", tab: activeId } : overview(initialPlace)));
  const route = loc(nav) ?? overview(initialPlace);
  const railPageId = host.railPage?.id;
  const railPage = route.kind === "host" || route.kind === "session" && activeId && host.isAppsTab?.(activeId) ? host.railPage : undefined;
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
  const openKeys = new Set(sessionTabs.map(tab => host.sessionKey?.(tab.id)));
  const unmounted = place.scope.kind === "computer" ? sessionEntries({ model, scopes }, place.scope)
    .filter(({ row, computerId }) => computerId === place.scope.id && !openKeys.has(row.key)
      && (row.type === "chat" || !openKeys.has(row.terminalKey ?? row.key)))
    .map(entry => ({ ...entry, tabId: `inventory:${entry.row.key}` })) : [];
  const inventoryTabs = new Map(unmounted.map(entry => [entry.tabId, entry]));
  const sessionRow = (id: string) => {
    const available = inventoryTabs.get(id);
    if (available) return available.row;
    const key = host.sessionKey?.(id);
    return key ? sessions.find(row => row.key === key || (row.type === "session" && row.terminalKey === key)) : undefined;
  };
  const placeRow = (id: string) => places.find(row => placeId(row) === id);
  const placeIds = placeState.tabs.filter(tab => Boolean(placeRow(tab.id))).map(tab => tab.id);
  const hostTabs = railPage ? [] : host.tabs.filter(tab => !isSession(tab));
  const closeKeyPanel = useCallback(() => setKeyPanel(current => current?.open ? { ...current, open: false } : current), []);
  const dropTransient = useCallback(() => {
    setFlyout(current => current?.open ? { ...current, open: false } : current);
    closeKeyPanel();
    onDialog(null);
  }, [closeKeyPanel]);
  const railVisible = Boolean(railPage);
  const railContext = useMemo(() => ({ visible: railVisible, reveal: () => {
    dropTransient();
    setNav(current => visit(current, { kind: "host" }));
  } }), [railVisible, dropTransient]);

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

  useEffect(() => {
    if (railPageId) setNav(current => visit(current, { kind: "host", tab: activeId ?? undefined }));
    // An app selection restores the host workspace once. Place navigation is still available from the bar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railPageId]);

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
  function choose(row: PlaceRow, toOverview = false) {
    const id = placeId(row);
    const next = previewPlace(placeState, id);
    if (next.active !== id) return;
    const saved = next.tabs.find(tab => tab.id === id)?.location;
    setPlaceState(next);
    navigate(!toOverview && saved?.kind === "session" && host.tabs.some(tab => tab.id === saved.tab) ? saved : overview(id));
  }
  function activate(id: string) {
    const available = inventoryTabs.get(id);
    if (available) {
      if (available.row.type === "chat" || !available.row.inert) newSession(() => host.onOpen(available.row));
      return;
    }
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
  function revealWorkspace() {
    dropTransient();
    setPlaceState(current => keepPlace(current));
    const active = host.tabs.find(tab => tab.id === activeId);
    if (active) {
      const location = isSession(active) ? { kind: "session", place: currentPlace, tab: active.id } as const
        : { kind: "host", tab: active.id } as const;
      setNav(current => visit(current, location));
    } else setNav(current => visit(current, { kind: "host" }));
  }
  function newSession(action: () => void) {
    revealWorkspace();
    action();
  }
  function show(page: LibraryPage | null) {
    if (!page) showOverview();
    else if (directories.some(name => name === page)) navigate({ kind: "directory", directory: page as Directory });
    else navigate({ kind: "sessions", view: page as Extract<LibraryLocation, { kind: "sessions" }>["view"] });
  }
  const sessionSelected = route.kind === "session" || route.kind === "host" ? activeId : null;
  const activePlaceTab = "place" in route ? placeState.active : undefined;
  const selectedTop = route.kind === "host" ? hostTabs.find(tab => tab.id === activeId)?.id : activePlaceTab;
  const top = [...placeState.tabs.flatMap(tab => {
    const row = placeRow(tab.id);
    if (!row) return [];
    return [{ id: tab.id, title: row.label, kind: row.scope.kind === "project" ? "project" : "computer", computer: entriesFor(row) } satisfies TabView];
  }), ...hostTabs];
  const left = [...sessionIds.flatMap(id => sessionView(id) ?? []), ...unmounted.map(entry => ({
    id: entry.tabId, title: entry.title, kind: entry.kind === "Chats" ? "chat" : "terminal",
    computer: entriesFor(place), agent: entry.driver,
    badge: entry.status === "Working" ? "working" : entry.status === "Needs you" ? "needs-you" : entry.status === "Done" ? "done" : undefined,
  } satisfies TabView))];
  function showKeyPanel(panel: "keys" | "settings") {
    const anchor = (panel === "keys" ? shortcutsButton : settingsButton).current;
    if (anchor) setKeyPanel(current => ({ panel, anchor, open: !(current?.open && current.panel === panel) }));
  }
  function showFlyout(kind: FlyoutKind, anchor: HTMLElement, status?: string) {
    setFlyout(current => ({ kind, anchor, status, open: !(current?.open && current.kind === kind && current.anchor === anchor && current.status === status) }));
  }
  const onSearch = (anchor: HTMLElement) => showFlyout("find", anchor);
  const pickPlaceAnchor = () => frame.current?.querySelector<HTMLButtonElement>('[aria-label="Open place"]') ?? search.current;
  const bindings = useLibraryKeys({ browser, detached: Boolean(detached), directoryShortcuts: !railPage, onAction: runShortcut, onChoice(index) {
    const choice = jump.current[index];
    if (!choice) return false;
    choice();
    return true;
  } });
  const { bindings: keys, hint, quick, windowPosition } = bindings;
  const lib: LibraryState = {
    ...host, children: null, keys: { ...keys, directory: keys.directory === "Meta+Shift" ? "Alt" : keys.directory }, top: detached ? [] : top, left, activeTop: selectedTop ?? null, activeLeft: sessionSelected,
    preview: placeState.tabs.find(tab => tab.preview)?.id ?? null,
    pinned: [...placeState.tabs.filter(tab => tab.pinned).map(tab => tab.id), ...sessionOrder.pins],
    scopes, page: route.kind === "directory" ? route.directory : route.kind === "sessions" ? route.view ?? "All sessions" : null,
    quick: Boolean(quick), hint: hint === "place" ? "top" : hint === "session" ? "left" : undefined, jump, show, choose, onClose: close, onActivate: activate,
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
    appsVisible: Boolean(railPage),
    returnFromApps() {
      const earlier = nav.entries.slice(0, nav.at).reverse().find(item => {
        if (item.kind === "host" && !item.tab) return false;
        return !("tab" in item) || item.tab && host.tabs.some(tab => tab.id === item.tab) && !host.isAppsTab?.(item.tab);
      });
      if (earlier) navigate(earlier);
      else showOverview();
    },
  };
  const meter = sessionEntries(lib);
  const working = meter.filter(session => session.status === "Working").length;
  const attention = meter.filter(session => session.status === "Needs you").length;
  const pickerHost = {
    ...lib, placeMark: (row: PlaceRow) => <PlaceMark row={row} />,
    create: Object.fromEntries(domain.map(directory => [directory, (anchor: HTMLElement) => create(directory, anchor)])),
  };
  const views = ["All sessions", "Agents", "Terminals", "Chats"] as const;
  const toggle = () => {
    if (!detached) { host.onToggleSidebar(); return; }
    const edge = detached.edge === "top" ? "left" : "top";
    saveWindowTabs(edge);
    setDetached(setWindowTabs(detached, edge));
  };
  function jumpTo(target: NumberTarget) {
    if (target.type === "place" || target.type === "tab") {
      const row = (target.type === "place" ? top : left)[target.i];
      if (row) activate(row.id);
      return;
    }
    const row = target.i === -1 && target.type === "machine" ? ALL : (target.type === "machine" ? scopes.Computers : scopes.Spaces)[target.i];
    if (row) choose(row);
  }
  function runShortcut(action: LibraryAction) {
    switch (action.type) {
      case "view": {
        const view = "kind" in action.target ? views[action.target.kind + 1] : domain[action.target.section];
        if (view) show(view);
        break;
      }
      case "history": travel(action.delta); break;
      case "overview": showOverview(); break;
      case "chat": lib.onNewChat(); break;
      case "terminal": lib.onNew(); break;
      case "toggle": toggle(); break;
      case "find": {
        if (railPage?.onSearch) { railPage.onSearch(); break; }
        const anchor = collapsed ? pickPlaceAnchor() : search.current;
        if (anchor) onSearch(anchor);
        break;
      }
      case "settings": showKeyPanel("settings"); break;
      case "keys": showKeyPanel("keys"); break;
      case "close": {
        if (keyPanel?.open || flyout?.open || dialog) dropTransient();
        else if (action.row === "top" && lib.page) { if (lib.backward) travel(-1); else showOverview(); }
        else if (action.row === "top" && !detached && selectedTop) close(selectedTop);
        else if (sessionSelected) close(sessionSelected);
        break;
      }
      case "escape": dropTransient(); break;
      default: jumpTo(action);
    }
  }

  function placeEdit(place: PlaceRow) {
    if (host.renderDialogs) lib.editPlace(place);
    else host.scopeMenu?.(place)?.flatMap(section => section.items).find(item => item.id === "space-rename")?.onSelect();
  }
  function sidebarScopeMenu(row: PlaceRow) {
    if (row.scope.kind === "all" || !host.renderDialogs) return [];
    const edit = {
      id: "edit-place", label: row.scope.kind === "space" ? "Edit Space" : row.scope.kind === "project" ? "Edit project" : "Edit computer",
      icon: Pencil, onSelect: () => lib.editPlace(row, Array.from(frame.current?.querySelectorAll<HTMLButtonElement>("[data-place-key]") ?? [])
        .find(el => el.dataset.placeKey === placeId(row))),
    };
    const items: MenuEntry[] = [edit];
    if (row.scope.kind === "project") {
      items.push({ id: "add-project", label: "Add to Space", icon: Layers, onSelect: () => startMembership(row) });
    } else if (row.scope.kind === "space") {
      const controller = host.spacesController;
      const snapshot = controller?.getSnapshot();
      const record = snapshot?.status === "ready" && snapshot.spaces.find(({ id }) => `user:${id}` === row.scope.id);
      const authority = controller?.captureAuthority();
      if (controller && record && authority) {
        items.push({ id: "pin-space", label: record.pinned ? "Unpin Space" : "Pin Space", icon: Pin, onSelect() {
          const canDispatch = () => controller.captureAuthority() === authority;
          if (!canDispatch()) return;
          void controller.update({ id: record.id, baseRevision: record.revision, pinned: !record.pinned }, { canDispatch })
            .catch((error: unknown) => {
              if (!canDispatch()) return;
              console.warn("[studio] Space pin update failed", error instanceof Error ? error.name : "UnknownError");
              toast.error("Could not update the Space pin.");
            });
        } });
      }
    }
    return [{ id: "place", items }];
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
    const pinnedIds = new Set(lib.pinned);
    return rows.map((tab, index) => {
      const row = kind === "place" ? placeRow(tab.id) : undefined;
      const session = kind === "session" ? sessionRow(tab.id) : undefined;
      const available = kind === "session" ? inventoryTabs.get(tab.id) : undefined;
      const branch = session?.type === "session" ? session.session.git?.branch : session?.chat.git?.branch;
      const MachineIcon = STUDIO_COMPUTER_ICONS[tab.computer.kind];
      const Mark = tab.icon ?? (tab.kind === "chat" ? MessageSquare : STUDIO_KIND_ICONS[tab.kind === "project" ? "project" : "file"]);
      const pinned = pinnedIds.has(tab.id);
      const badge = available?.status === "No status" ? undefined : available?.status ?? (tab.badge && sessionBadge[tab.badge]);
      const move = kind === "place" ? moveTop : moveSession;
      const action = (id: string | undefined) => id && !available && !inventoryTabs.has(id)
        && pinned === pinnedIds.has(id) ? () => move(tab.id, id) : undefined;
      return {
        id: tab.id, title: tab.title, focusId: row ? undefined : `st-tab-${tab.id}`, label: row ? `${placeKind(row)} · ${row.label}` : tab.title,
        privateTitle: tab.kind === "project" || row?.scope.kind === "project",
        description: kind === "session" ? machineName(tab.computer.name) : undefined,
        preview: lib.preview === tab.id, selected: tab.id === (kind === "place" ? selectedTop : sessionSelected), pinned,
        disabled: available?.row.type === "session" && available.row.inert || undefined,
        mark: row ? <PlaceMark row={row} /> : tab.kind === "terminal" ? <SessionMark driver={tab.agent} label={tab.agent ?? "Terminal"} terminal={!tab.agent} size={16} /> : <Mark size={16} aria-hidden />,
        detail: branch && <small className="st-lib-session-branch"><GitBranch size={11} />{branch}</small>,
        accessory: kind === "session" && <>
          {badge && <State status={badge} />}
          <Machine icon={MachineIcon} label={machineName(tab.computer.name)} />
        </>,
        onSelect: () => activate(tab.id), onClose: available ? undefined : () => close(tab.id),
        onPin: row || kind === "session" && !available ? () => lib.pin(tab.id) : undefined,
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
    else if (directory === "Spaces" && host.renderDialogs) onDialog({ kind: "edit", anchor });
    else host.create?.[directory]?.();
    if (!anchor.isConnected) search.current?.focus();
  }
  function renderChatDraft() {
    const source = host.chatDraft;
    if (!source) return null;
    const draft = drafts[source.id] ?? initialDraft(source.id, source.placement);
    function openPlaceMatch(kind: PlaceRow["scope"]["kind"], id: string, computerId?: string) {
      const row = places.find(c => c.scope.kind === kind && c.scope.id === id
        && (c.scope.kind !== "project" || c.scope.computerId === computerId));
      if (row) choose(row);
    }
    return source.render({
      draft, places: draftPlaces(scopes), activeSpace: place.scope.kind === "space" ? place.scope.id : undefined,
      onChange(next) {
        setDrafts(current => Object.fromEntries([...Object.entries(current).filter(([id]) => id !== next.id).slice(-49), [next.id, next]]));
      },
      openComputer: id => openPlaceMatch("computer", id),
      openProject: (id, computerId) => openPlaceMatch("project", id, computerId),
      openSpace: id => openPlaceMatch("space", id),
    });
  }
  const slots: LibraryRenderState = { route, place, lib, dialog, onDialog, onRoute: navigate, onSearch };
  const page = route.kind === "sessions" ? <LibrarySessionsPage key={mode?.name} lib={{ ...lib,
    wrapRow: host.wrapSessionRow && ((row, content) => {
      const current = activeId ? host.sessionKey?.(activeId) : undefined;
      const trigger = cloneElement(content as ReactElement<{ "aria-current"?: boolean }>, {
        "aria-current": current === row.key || (row.type === "session" && current != null && current === row.terminalKey) || undefined,
      });
      return host.wrapSessionRow!(row, trigger, revealWorkspace);
    }),
    onNewSession: anchor => showFlyout("new", anchor),
  }} />
    : host.renderPage?.(slots) ?? (route.kind === "directory" ? <div className="st-lib-empty"><h2>{route.directory}</h2></div> : null);
  const openNew = (anchor: HTMLElement) => showFlyout("new", anchor);
  const topLabel = detached ? "⌘" : modifierLabel(keys.top);
  const leftLabel = detached ? "⌘" : modifierLabel(keys.left);
  const activeSession = activeId && sessionRow(activeId);
  const location: PlaceRow[] = [];
  if (activeSession && (route.kind === "host" || route.kind === "session")) {
    const computerId = activeSession.type === "chat" ? activeSession.chat.computerId : activeSession.computerId;
    const projectId = activeSession.type === "chat" ? activeSession.chat.projectId : activeSession.projectId;
    const computer = scopes.Computers.find(row => row.scope.id === computerId);
    const project = scopes.Projects.find(row => row.scope.kind === "project" && row.scope.id === projectId && row.scope.computerId === computerId);
    if (computer) location.push(computer);
    if (project) location.push(project);
    if (place.scope.kind === "space" && sessionIdSet.has(activeSession.key)) location.push(place);
  }

  return <LibraryContext.Provider value={lib}>
    <Frame frameRef={frame} collapsed={collapsed} native={!browser} nativeLights={host.nativeLights}
      sidebarWidth={host.sidebarWidth} onWidthChange={host.onSidebarWidthChange}
      brand={<>{host.brand}<span className="st-lib-spacer" />
        <Icon icon={ChevronLeft} label="Back" disabled={!lib.backward} action={() => travel(-1)} />
        <Icon icon={ChevronRight} label="Forward" disabled={!lib.forward} action={() => travel(1)} />
        <Icon icon={PanelLeft} label="Toggle sidebar" action={toggle} />
      </>} rail={<LibraryRailPageContext.Provider value={railContext}>
        {host.rail}
      </LibraryRailPageContext.Provider>}
      footer={<>
        {quick ? <strong role="status">1–9 to open · Esc to cancel</strong> : host.footer}
        <span className="st-lib-spacer" />
        {host.statusActions}
        <Icon ref={settingsButton} icon={Settings2} label="Studio settings" action={() => showKeyPanel("settings")} />
        <Row ref={shortcutsButton} onClick={() => showKeyPanel("keys")}>Shortcuts <kbd>?</kbd></Row>
        <Row onClick={event => showFlyout("find", event.currentTarget, "Working")}><State status="Working" />{working} working</Row>
        <Row onClick={event => showFlyout("find", event.currentTarget, "Needs you")}><Bell />{attention} need you</Row>
      </>}
      sidebarLabel={railPage ? `${libraryRailPages[railPage.id]} sidebar` : undefined}
      sidebar={railPage ? railPage.sidebar :
        <Library scopes={{ ...scopes, Computers: [ALL, ...scopes.Computers] }} activePlace={place} selected={currentPlace}
          allSessions={route.kind === "sessions"} sessionCount={meter.length} detached={Boolean(detached)} browser={browser}
          onAllSessions={() => show("All sessions")} onChoose={row => choose(row, row.scope.kind === "computer")}
          onCreate={create} onSearch={onSearch} onDirectory={show}
          onNewSession={openNew} onNewChat={lib.onNewChat} onNewTerminal={lib.onNew} onOverview={showOverview} searchRef={search}
          sessionTabs={items(left, "session")} modifier={leftLabel} showHints={hint === (detached ? "place" : "session")}
          onMoveSession={moveSession} sidebarExtra={host.sidebarExtra} scopeMenu={sidebarScopeMenu} />
      }>
      <Workspace main={host.main ?? <NoOpenTabs onSearch={onSearch} onNew={openNew} />} page={page ?? renderChatDraft()} inline={host.inline} rightPanel={host.rightPanel}
        onEngage={lib.keep} location={railPage ? [] : location} onPlace={row => choose(row, true)} appContent={railPage?.content} appDetails={railPage?.details} bar={{
          tabs: top.length ? items(top, "place") : [], sessionTabs: detached?.edge === "top" ? items(left, "session") : undefined,
          toggleSidebar: toggle, collapsed, onMoveTab: detached ? moveSession : moveTop, placePicker: <LibraryPicker lib={pickerHost} />,
          onNewSession: openNew, onSearch, onSplit: page == null ? host.onSplit : undefined,
          onTogglePlaces: detached ? toggle : () => setPlacesVisible(current => !current),
          placesVisible: placesVisible && !detached, overviewLabel: place.label, onOverview: showOverview, detached: Boolean(detached),
          pageLabel: railPage ? libraryRailPages[railPage.id] : route.kind === "sessions" ? route.view ?? "All sessions"
            : route.kind === "directory" ? route.directory : route.kind === "new-project" ? "New project" : undefined,
          modifier: topLabel, showHints: hint === "place",
          chrome: collapsed && host.onCloseWindow ? <button className="st-lib-window-close" type="button" aria-label="Close Studio window" title="Close window" onClick={host.onCloseWindow} /> : undefined,
        }} />
    </Frame>
    {flyout?.kind === "find" && flyout.open && <LibraryFind lib={pickerHost} anchor={flyout.anchor} status={flyout.status} onClose={dropTransient} />}
    {flyout && flyout.kind !== "find" && <Flyout key={flyout.kind} anchor={flyout.anchor} open={flyout.open}
      label={flyout.kind === "agent" ? "New agent" : "New session"} onClose={dropTransient}>
      {flyout.kind === "agent" ? <LibraryAgentChoices source={flyout.agent ?? null} shell={lib.onNew}
        shortcut={browser ? "⌥⇧T" : "⌘T"} close={dropTransient} reportError={message => toast.error(message)} /> : <div className="st-lib-new-menu">
        <Row onClick={lib.onNewChat}><MessageSquare />New chat <kbd>⌘N</kbd></Row>
        {host.agentSource && <Row onClick={() => setFlyout({ kind: "agent", anchor: flyout.anchor, open: true, agent: host.agentSource?.() })}><Terminal />New agent</Row>}
        <Row onClick={lib.onNew}><SquareTerminal />New terminal <kbd>⌘T</kbd></Row>
        <Row onClick={() => onSearch(flyout.anchor)}><List />Open existing session</Row>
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
    {keyPanel && <LibraryKeyFlyout panel={keyPanel.panel} anchor={keyPanel.anchor} open={keyPanel.open}
      bindings={keys} windowPosition={windowPosition} browser={browser} detached={Boolean(detached)}
      rows={{ place: top, tab: left, machine: scopes.Computers.map(row => ({ id: placeId(row), title: row.label })),
        space: scopes.Spaces.map(row => ({ id: placeId(row), title: row.label })) }}
      onClose={closeKeyPanel} onJump={jumpTo} onCustomize={() => showKeyPanel("settings")}
      onApplyMode={next => { setMode(next); show(next.view); }} />}
    {host.overlay}
    {host.renderDialogs?.(slots)}
  </LibraryContext.Provider>;
}

export { libraryPageSlots } from "./PageSlots";
export { useLibraryAgentLaunch } from "./AgentLaunch";
export { LibrarySessionRowMenu } from "./SessionRowMenu";
export { focusLibraryRabbitSearch, libraryBuiltinRail, libraryRailPage } from "./railPages";
export { LibraryRabbitDetails, LibraryRabbitSidebar, LibraryRabbitWelcome, type OpenLibraryRabbit } from "./Rabbits";
