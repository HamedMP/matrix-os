import { useAppearance } from "./LibraryAppearance.js";
import { useLibraryProjects } from "./use-library-projects.js";
import { scopePageToken, STUDIO_COMPUTER_PAGE_PATH, STUDIO_SPACE_PAGE_PATH } from "./scope-page-open.js";
import { studioScopeToken } from "../model/scope-pages.js";
import { studioProjectPageId } from "../project-page/project-page-host.js";
import { folderPageTarget } from "../folder-page/folder-page-surface.js";
import { StudioFolderBrowserDialog } from "../folder-browser/StudioFolderBrowserDialog.js";
import { useLayoutEffect, useRef, useState } from "react";
import { MessageSquare, Plus, SquareTerminal } from "lucide-react";
import { studioSidebarV1ScopeKey, type StudioSidebarV1ScopeRow as ScopeRow } from "../model/sidebar-v1.js";
import {
  LibraryContext,
  sessionTab,
  useLibrary,
  type LibraryProps,
  type LibraryPage,
  type LibraryState,
} from "./LibraryContext.js";
import { arrange, moveTab, nextPreview, type Row } from "./library-navigation.js";
import { useLibraryBindings } from "./library-bindings.js";
import { useLibraryKeys } from "./use-library-keys.js";
import { TabBar, type TabView } from "./TabBar.js";
import { Menu } from "./Menu.js";
import { IconButton } from "../primitives/IconButton.js";

interface Trail {
  ids: string[];
  at: number;
}
function track(trail: Trail, id: string): Trail {
  if (trail.ids[trail.at] === id) return trail;
  const ids = [...trail.ids.slice(0, trail.at + 1), id].slice(-80);
  return { ids, at: ids.length - 1 };
}

export function StudioLibrary(host: LibraryProps) {
  const { props, places, project } = useLibraryProjects(host);
  const { tabs, activeId, model } = props;
  const keys = useLibraryBindings();
  const [order, setOrder] = useState<string[]>([]);
  const [pinned, setPins] = useState<string[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [page, setPage] = useState<LibraryPage | null>(null);
  const [quick, setQuick] = useState(false);
  const [hint, setHint] = useState<Row>();
  const [trail, setTrail] = useState<Trail>({ ids: [], at: -1 });
  const jump = useRef<Array<() => void>>([]);
  const pending = useRef<{ row: ScopeRow; existing: string[]; expires: number } | null>(null);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const section = (name: string) => model.sections.find((s) => s.id === name)?.rows ?? [];
  const scopes = {
    Computers: section("computers").filter((r) => r.scope.kind === "computer"),
    Projects: section("projects"),
    Spaces: model.spaces ?? [],
  };
  const rows = Object.values(scopes).flat();
  const scopeKey = studioSidebarV1ScopeKey(props.selection);
  // Native restore and Web window reuse can supply an existing tab without a sidebar click.
  // Resolve its live reference before falling back to the place that opened the session.
  const placeById = new Map(places);
  for (const tab of tabs) {
    if (sessionTab(tab)) continue;
    const ref = props.tabRef?.(tab.id);
    if (!ref || ref.kind === "shared") continue;
    const space = scopePageToken(ref, STUDIO_SPACE_PAGE_PATH, "space");
    const computer = scopePageToken(ref, STUDIO_COMPUTER_PAGE_PATH, "computer");
    const project = ref.kind === "project" ? ref.projectId : studioProjectPageId(ref);
    const folder = folderPageTarget(ref);
    const row = space
      ? scopes.Spaces.find((item) => studioScopeToken(item.scope.id) === space)
      : computer
        ? scopes.Computers.find((item) => studioScopeToken(item.scope.id) === computer)
        : scopes.Projects.find(
            (item) =>
              item.scope.kind === "project" &&
              item.scope.computerId === ref.computerId &&
              (project ? item.scope.id === project : folder && item.path === folder.path),
          );
    if (row) placeById.set(tab.id, row);
  }
  const owner = (id: string) => placeById.get(id) ?? rows.find((r) => studioSidebarV1ScopeKey(r.scope) === owners[id]);
  const placeKey = (id: string) => {
    const place = placeById.get(id);
    return place ? studioSidebarV1ScopeKey(place.scope) : owners[id];
  };
  const sorted = arrange(
    tabs.map((t) => t.id),
    order,
    pinned,
  ).map((id) => byId.get(id)!);
  const top = sorted
    .filter((tab) => !sessionTab(tab))
    .map((tab) => {
      const place = placeById.get(tab.id);
      return place ? { ...tab, title: place.label } : tab;
    });
  const left = sorted.filter((tab) => {
    if (!sessionTab(tab)) return false;
    if (props.selection.kind === "all" || tab.id === activeId) return true;
    const key = props.sessionKey?.(tab.id);
    return (
      owners[tab.id] === scopeKey ||
      Boolean(
        key &&
          [...model.rows, ...model.terminalRows].some(
            (row) => row.key === key || (row.type === "session" && row.terminalKey === key),
          ),
      )
    );
  });
  const mostRecent = (list: TabView[]) =>
    trail.ids
      .slice(0, trail.at + 1)
      .reverse()
      .find((id) => list.some((t) => t.id === id)) ?? null;
  const activeTop =
    top.find((t) => t.id === activeId)?.id ?? top.find((t) => placeKey(t.id) === scopeKey)?.id ?? mostRecent(top);
  const activeLeft = left.find((t) => t.id === activeId)?.id ?? mostRecent(left);
  const previous = useRef(activeId);
  const visibleKey = JSON.stringify(tabs.map((t) => t.id));
  useLayoutEffect(() => {
    setPins((p) => p.filter((id) => byId.has(id)));
    setOrder((o) => o.filter((id) => byId.has(id)));
    setOwners((o) => Object.fromEntries(Object.entries(o).filter(([id]) => byId.has(id))));
    if (preview && !byId.has(preview)) setPreview(null);
  }, [visibleKey]);
  useLayoutEffect(() => {
    if (activeId == null || props.disabled) {
      previous.current = null;
      return;
    }
    setTrail((t) => track(t, activeId));
    if (activeId === previous.current) return;
    previous.current = activeId;
    setPage(null);
    setQuick(false);
    const current = byId.get(activeId);
    const request = pending.current;
    pending.current = null;
    if (!current) return;
    if (request && Date.now() < request.expires && !sessionTab(current)) {
      const key = studioSidebarV1ScopeKey(request.row.scope);
      setOwners((o) => ({ ...o, [activeId]: key }));
      if (!owners[activeId] && !request.existing.includes(activeId) && !pinned.includes(activeId)) {
        const next = nextPreview(preview, activeId, !!preview && byId.get(preview)?.badge === "dirty", pinned);
        setPreview(next.preview);
        if (next.close && byId.has(next.close)) props.onClose(next.close);
      }
    } else if (sessionTab(current) && !owners[activeId]) {
      setOwners((o) => ({ ...o, [activeId]: scopeKey }));
    } else if (owner(activeId) && placeKey(activeId) !== scopeKey) props.onSelect(owner(activeId)!.scope);
  }, [activeId, props.disabled]);
  function show(next: LibraryPage | null, number = false) {
    pending.current = null;
    if (props.folder?.controller.request) props.folder.controller.close();
    setPage(next);
    setQuick(number);
    if (next && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  function keep() {
    setPreview(null);
  }
  useLayoutEffect(() => {
    if (!preview || activeId !== preview || page) return;
    const interact = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".st-tab-panels, .st-library-project") &&
        !(
          event instanceof KeyboardEvent &&
          (event.metaKey || event.ctrlKey || event.altKey || ["Meta", "Control", "Alt", "Shift"].includes(event.key))
        )
      )
        keep();
    };
    window.addEventListener("pointerdown", interact, true);
    window.addEventListener("keydown", interact, true);
    return () => {
      window.removeEventListener("pointerdown", interact, true);
      window.removeEventListener("keydown", interact, true);
    };
  }, [preview, activeId, page]);
  function activate(id: string) {
    show(null);
    if (id === preview) keep();
    const row = owner(id);
    if (row) props.onSelect(row.scope);
    props.onActivate(id);
  }
  function choose(row: ScopeRow) {
    show(null);
    const scope = row.scope;
    if (scope.kind === "all" || !props.canOpen(scope) || row.unavailable) {
      props.onSelect(scope);
      return;
    }
    const id = top.find((t) => placeKey(t.id) === studioSidebarV1ScopeKey(scope))?.id;
    if (id) {
      activate(id);
      return;
    }
    props.onSelect(scope);
    pending.current = { row, existing: top.map((t) => t.id), expires: Date.now() + 2000 };
    props.openScope(scope);
  }
  function destination(delta: number) {
    let at = trail.at + delta;
    while (at >= 0 && at < trail.ids.length) {
      if (byId.has(trail.ids[at]!)) return at;
      at += delta;
    }
    return -1;
  }
  const {editor, appearance, editPlace, scopeMenu} = useAppearance(props, keep);
  const lib: LibraryState = {
    ...props,
    project,
    keys,
    top,
    left,
    activeTop,
    activeLeft,
    preview,
    pinned,
    hint,
    page,
    quick,
    jump,
    scopes, appearance, editPlace, scopeMenu,
    owner,
    show,
    choose,
    keep,
    onActivate: activate,
    appsVisible: Boolean(activeId && props.isAppsTab?.(activeId) && !page && !project && !props.folder?.controller.request),
    returnFromApps() {
      const candidates = sorted.filter(tab => !props.isAppsTab?.(tab.id));
      const id = mostRecent(candidates) ?? candidates[0]?.id;
      if (id) activate(id);
      else show("All sessions");
    },
    onNew: () => {
      keep();
      show(null);
      props.onNew();
    },
    onNewChat: () => {
      keep();
      show(null);
      props.onNewChat();
    },
    backward: destination(-1) >= 0,
    forward: destination(1) >= 0,
    history(delta) {
      if (page && delta < 0) {
        show(null);
        return;
      }
      const at = destination(delta);
      if (at >= 0) {
        setTrail({ ...trail, at });
        activate(trail.ids[at]!);
      }
    },
    pin(id) {
      if (preview === id) keep();
      setPins((p) => (p.includes(id) ? p.filter((item) => item !== id) : [...p, id]));
    },
    move(id, to) {
      if (preview === id) keep();
      const group = (left.some((t) => t.id === id) ? left : top).map((t) => t.id);
      const moved = moveTab(group, id, to, pinned);
      let i = 0;
      const updated = sorted.map((tab) => (group.includes(tab.id) ? moved[i++]! : tab.id));
      setOrder(updated);
      props.reorder?.(updated);
    },
  };
  useLibraryKeys(lib, setHint, () => setQuick(false));
  return (
    <LibraryContext.Provider value={lib.disabled ? null : lib}>
      {props.children}
      {editor}
      {lib.disabled && props.folder && <StudioFolderBrowserDialog {...props.folder} />}
    </LibraryContext.Provider>
  );
}

// An in-memory project preview or directory may sit over the same live Apps tab.
export function LibrarySidebarSlot({ apps, children }: { apps: React.ReactNode; children: React.ReactNode }) {
  const lib = useLibrary();
  return lib?.appsVisible ? apps : children;
}

export function LibrarySessions({ browse }: { browse?: React.ReactNode } = {}) {
  const lib = useLibrary();
  if (!lib) return null;
  return (
    <div className="st-library-sessions">
      <div className="st-v1-section-header">
        <button
          type="button"
          title={lib.model.label}
          onClick={() => (lib.activeTop ? lib.onActivate(lib.activeTop) : lib.show("All sessions"))}
        >
          Tabs · {lib.model.label}
        </button>
        <small>{lib.left.length}</small>
        <span className="st-tabbar-spacer" />
        {browse}
        {lib.newMenu?.length ? (
          <Menu label="New session" sections={lib.newMenu} trigger={<IconButton icon={Plus} label="New session" data-testid="studio-new-menu" />} />
        ) : null}
      </div>
      <TabBar
        vertical
        tabs={lib.left}
        activeId={lib.page ? null : lib.activeId}
        onActivate={lib.onActivate}
        onClose={lib.onClose}
      />
      {!lib.left.length && (
        <button type="button" className="st-row" onClick={() => lib.show("All sessions")}>
          Open a session…
        </button>
      )}
      <div className="st-library-start">
        <button type="button" onClick={lib.onNewChat}>
          <MessageSquare />
          New chat <kbd>{lib.browser ? "⌥⇧" : "⌘"}N</kbd>
        </button>
        <button type="button" onClick={lib.onNew}>
          <SquareTerminal />
          New terminal <kbd>{lib.browser ? "⌥⇧" : "⌘"}T</kbd>
        </button>
      </div>
    </div>
  );
}
