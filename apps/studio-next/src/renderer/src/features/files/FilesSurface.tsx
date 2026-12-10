import type { FileTag } from "@matrix-os/contracts/files-api";
import {
  ArrowLeft, ArrowRight, ChevronRight, Columns3, Copy, CopyPlus, Ellipsis, File, FileJson, Folder, FolderOpen, FolderPlus, GalleryVertical,
  LayoutGrid, List, PanelLeft, PanelRight, PenLine, RefreshCw, RotateCcw, Sparkles, SquareTerminal, Tag, Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  Button, ConfirmDialog, EmptyState, ErrorBanner, FileListHeader, FileRow, Icon, IconButton, IconSegmented, InfoTip, Input,
  Menu, MenuItem, MenuSeparator, SearchField, Spinner, type FileColumn,
} from "@matrix-os/studio-ui";
import type { SurfaceProps } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { filesApi, FilesApiError } from "./api";
import { COMPUTER_GLYPH, FilesSidebar } from "./FilesSidebar";
import { decodeLocation, encodeLocation, TAG_COLOR, TAG_LABEL, type FilesLocation } from "./locations";
import {
  baseName, breadcrumbs, extensionOf, formatModified, formatSize, historyBack, historyForward, historyPush, initialHistory, joinPath, kindOf,
  officeAppFor, parentPath, previewKindOf, validChildName, type History,
} from "./model";
import { openAppTab, openBrowserTab, openChatAbout, openTerminalIn } from "./open";
import { PreviewPane } from "./Preview";
import { useRows, type FileRowData } from "./use-rows";
import { formatKeys, IS_MAC } from "@/platform/keys";

type View = "icons" | "list" | "columns" | "gallery";
const VIEWS: ReadonlyArray<{ value: View; label: string; icon: typeof List }> = [
  { value: "icons", label: "Icons", icon: LayoutGrid },
  { value: "list", label: "List", icon: List },
  { value: "columns", label: "Columns", icon: Columns3 },
  { value: "gallery", label: "Gallery", icon: GalleryVertical },
];

const COLUMNS: readonly FileColumn[] = [
  { id: "kind", label: "Kind", width: 90 },
  { id: "size", label: "Size", width: 70 },
  { id: "modified", label: "Modified", width: 110 },
];
const TRASH_COLUMNS: readonly FileColumn[] = [
  { id: "from", label: "Original folder", width: 200 },
  { id: "deleted", label: "Deleted", width: 110 },
];
const SEARCH_COLUMNS: readonly FileColumn[] = [{ id: "where", label: "Folder", width: 260 }];
const TAGS: FileTag[] = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];

const iconFor = (row: Pick<FileRowData, "type" | "name">) =>
  row.type === "directory" ? Folder : extensionOf(row.name) === "json" ? FileJson : File;

function titleFor(location: FilesLocation, computerLabel: string): string {
  switch (location.kind) {
    case "folder": return location.path ? baseName(location.path) : computerLabel;
    case "recent": return "Recent files";
    case "trash": return "Trash";
    case "tag": return TAG_LABEL[location.tag];
    case "shared": return location.id === "org" ? "Org drive" : "Shared with me";
    case "computer": return "Files";
  }
}

const ERROR_COPY = {
  offline: "This computer is not answering. Check that it is online.",
  missing: "This folder is gone or was moved.",
  denied: "You don’t have access to this folder.",
  failed: "Files could not load. Try again.",
} as const;

function useSearch(query: string) {
  const [state, setState] = useState<{ status: "idle" | "loading" | "ready" | "error"; rows: FileRowData[]; truncated: boolean }>({ status: "idle", rows: [], truncated: false });
  useEffect(() => {
    const text = query.trim();
    if (!text) { setState({ status: "idle", rows: [], truncated: false }); return; }
    const controller = new AbortController();
    setState((previous) => ({ ...previous, status: "loading" }));
    const timer = window.setTimeout(() => {
      filesApi.search(text, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return;
          setState({ status: "ready", truncated: result.truncated, rows: result.results.map((hit) => ({ key: hit.path, name: hit.name, path: hit.path, type: hit.type })) });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.warn("[files] search failed", error instanceof Error ? error.name : "UnknownError");
          setState({ status: "error", rows: [], truncated: false });
        },
      );
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);
  return state;
}

/**
 * Files (Figma 70 · 36.1 list view with preview pane) as a Studio tab: path bar with back/forward,
 * breadcrumbs, search, view switcher and panel toggles; the places sidebar; the list; the preview.
 * Real data from the computer's `/api/files/*` routes.
 */
export function FilesSurface({ tab, active }: SurfaceProps) {
  const updateTab = useWorkspace((state) => state.updateTab);
  const { computers } = useComputers();
  const localSlot = tab.computer ?? "primary";
  const computer = computers.find((candidate) => candidate.slot === localSlot) ?? computers[0];
  const computerLabel = computer?.label ?? "This computer";

  const [history, setHistory] = useState<History>(() => initialHistory(typeof tab.params.location === "string" ? tab.params.location : "folder:"));
  const location = useMemo(() => decodeLocation(history.stack[history.index]), [history]);
  const [view, setView] = useState<View>(tab.params.view === "icons" || tab.params.view === "columns" || tab.params.view === "gallery" ? tab.params.view : "list");
  const [showSidebar, setShowSidebar] = useState(true);
  const [showPreview, setShowPreview] = useState(true);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; row: FileRowData | null } | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [more, setMore] = useState(false);
  const menuAnchor = useRef<HTMLSpanElement>(null);
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const rowsState = useRows(location, reload);
  const search = useSearch(query);
  const searching = query.trim().length > 0;
  const rows = searching ? search.rows : rowsState.rows;
  const selected = rows.find((row) => row.key === selectedKey) ?? null;

  // Keep the tab title and params in step so the tab bar, palette and restore read the right place.
  useEffect(() => {
    updateTab(tab.id, { title: titleFor(location, computerLabel), params: { ...tab.params, location: encodeLocation(location), view } });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- params are written here, not read
  }, [location, view, computerLabel, tab.id, updateTab]);

  const go = useCallback((next: FilesLocation) => {
    setQuery("");
    setSelectedKey(null);
    setRenaming(null);
    setHistory((previous) => historyPush(previous, encodeLocation(next)));
  }, []);
  const refresh = () => setReload((value) => value + 1);
  const folder = location.kind === "folder" ? location.path : null;

  const fail = (title: string, error: unknown) => {
    console.warn("[files]", title, error instanceof Error ? error.name : "UnknownError");
    notify({ tone: "error", title, body: error instanceof FilesApiError && error.status === 409 ? "Something with that name is already there." : "Try again in a moment." });
  };

  const openRow = useCallback((row: FileRowData) => {
    if (row.trash) return;
    if (row.type === "directory") { go({ kind: "folder", path: row.path }); return; }
    void filesApi.markRecent(row.path).catch((error: unknown) => console.warn("[files] recent not saved", error instanceof Error ? error.name : "UnknownError"));
    const app = officeAppFor(row.name);
    if (app) { openAppTab(app, localSlot, row.path); return; }
    if (previewKindOf(row.name) === "pdf") {
      filesApi.imageUrl(row.path).then((url) => openBrowserTab(localSlot, url, row.name), (error: unknown) => fail("Couldn’t open the PDF", error));
      return;
    }
    setSelectedKey(row.key);
    setShowPreview(true);
  }, [go, localSlot]); // eslint-disable-line react-hooks/exhaustive-deps

  const newFolder = async () => {
    if (folder === null) return;
    const names = new Set(rows.map((row) => row.name));
    let name = "untitled folder";
    for (let n = 2; names.has(name) && n < 1000; n += 1) name = `untitled folder ${n}`;
    const path = joinPath(folder, name);
    try {
      await filesApi.mkdir(path);
      refresh();
      setSelectedKey(path);
      setRenaming({ key: path, value: name });
    } catch (error: unknown) { fail("Couldn’t make a folder", error); }
  };

  // Enter commits, then the input unmounts and blurs with the same (stale) state: commit once per edit.
  const committed = useRef<string | null>(null);
  const renamingKey = renaming?.key;
  useEffect(() => { if (renamingKey) committed.current = null; }, [renamingKey]);
  const commitRename = async () => {
    if (!renaming || committed.current === renaming.key) return;
    committed.current = renaming.key;
    const row = rows.find((candidate) => candidate.key === renaming.key);
    const value = renaming.value.trim();
    setRenaming(null);
    listRef.current?.focus({ preventScroll: true });
    if (!row || value === row.name) return;
    if (!validChildName(value)) { notify({ tone: "warning", title: "That name can’t be used", body: "Names can’t contain / or be empty." }); return; }
    const to = joinPath(parentPath(row.path), value);
    try {
      await filesApi.rename(row.path, to);
      setSelectedKey(to);
      refresh();
    } catch (error: unknown) { fail("Couldn’t rename", error); }
  };

  const trash = async (row: FileRowData) => {
    try {
      await filesApi.remove(row.path);
      notify({ tone: "info", title: `Moved “${row.name}” to Trash` });
      setSelectedKey(null);
      refresh();
    } catch (error: unknown) { fail("Couldn’t move to Trash", error); }
  };

  const restore = async (row: FileRowData) => {
    if (!row.trash) return;
    try {
      await filesApi.restore(row.trash.trashPath, row.trash.entryId);
      notify({ tone: "success", title: `Put back “${row.name}”` });
      refresh();
    } catch (error: unknown) { fail("Couldn’t put it back", error); }
  };

  const duplicate = async (row: FileRowData) => {
    try { await filesApi.duplicate(row.path); refresh(); } catch (error: unknown) { fail("Couldn’t duplicate", error); }
  };

  const toggleTag = async (row: FileRowData, tag: FileTag) => {
    try { await filesApi.setTag(row.path, tag, row.tag !== tag); refresh(); } catch (error: unknown) { fail("Couldn’t change the tag", error); }
  };

  const emptyTrash = async () => {
    setConfirmEmpty(false);
    try { await filesApi.emptyTrash(); notify({ tone: "info", title: "Trash emptied" }); refresh(); } catch (error: unknown) { fail("Couldn’t empty Trash", error); }
  };

  const copyPath = (row: FileRowData) => {
    navigator.clipboard.writeText(`~/${row.path}`).then(
      () => notify({ tone: "success", title: "Path copied" }),
      (error: unknown) => fail("Couldn’t copy the path", error),
    );
  };

  const terminalFor = (row: FileRowData | null) => openTerminalIn(localSlot, row ? (row.type === "directory" ? row.path : parentPath(row.path)) : folder ?? "");

  // Keyboard: the list owns arrows/Enter/rename/trash; the surface owns history, search and new folder.
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (renaming) return;
    const at = rows.findIndex((row) => row.key === selectedKey);
    const move = (index: number) => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
      if (row) { setSelectedKey(row.key); listRef.current?.querySelector(`[data-key="${CSS.escape(row.key)}"]`)?.scrollIntoView({ block: "nearest" }); }
    };
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "ArrowDown" && !mod) { event.preventDefault(); move(at + 1); }
    else if (event.key === "ArrowUp" && !mod) { event.preventDefault(); move(at - 1); }
    else if (event.key === "Home") { event.preventDefault(); move(0); }
    else if (event.key === "End") { event.preventDefault(); move(rows.length - 1); }
    else if (event.key === "Enter" && selected) { event.preventDefault(); openRow(selected); }
    else if (event.key === "F2" && selected && !selected.trash) { event.preventDefault(); setRenaming({ key: selected.key, value: selected.name }); }
    else if ((event.key === "Backspace" || event.key === "Delete") && mod && selected && !selected.trash) { event.preventDefault(); void trash(selected); }
    else if (event.key === " " && selected) { event.preventDefault(); setShowPreview((value) => !value); }
    else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = (listRef.current?.querySelector(`[data-key="${CSS.escape(selectedKey ?? "")}"]`) ?? listRef.current)?.getBoundingClientRect();
      if (rect) setMenu({ x: rect.left + 40, y: rect.top + 20, row: selected });
    }
  };

  const onSurfaceKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key === "[") { event.preventDefault(); setHistory(historyBack); }
    else if (mod && event.key === "]") { event.preventDefault(); setHistory(historyForward); }
    else if (mod && event.key === "ArrowUp" && folder) { event.preventDefault(); go({ kind: "folder", path: parentPath(folder) }); }
    else if (mod && event.key.toLowerCase() === "f") { event.preventDefault(); searchRef.current?.focus(); }
    else if (mod && event.shiftKey && event.key.toLowerCase() === "n") { event.preventDefault(); void newFolder(); }
  };

  // The active tab takes focus so arrows work at once.
  useEffect(() => { if (active) listRef.current?.focus({ preventScroll: true }); }, [active, location]);

  const openMenu = (event: MouseEvent, row: FileRowData | null) => {
    event.preventDefault();
    if (row) setSelectedKey(row.key);
    setMenu({ x: event.clientX, y: event.clientY, row });
  };

  const columns = location.kind === "trash" ? TRASH_COLUMNS : searching ? SEARCH_COLUMNS : COLUMNS;
  const cellsFor = (row: FileRowData): string[] => {
    if (location.kind === "trash") return [`~/${parentPath(row.path)}`, formatModified(row.modified)];
    if (searching) return [`~/${parentPath(row.path)}`];
    if (row.missing) return ["Missing", "—", ""];
    return [kindOf(row), row.type === "directory" ? "—" : formatSize(row.size), formatModified(row.modified)];
  };

  const crumbs = folder !== null ? breadcrumbs(folder) : [];
  const ComputerGlyph = computer ? COMPUTER_GLYPH[computer.kind] : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onSurfaceKey}>
      {/* Path bar (3151:102738) */}
      <div className="flex h-[37px] shrink-0 items-center gap-1 border-b border-border-default px-3">
        <IconButton icon={ArrowLeft} label="Back" disabled={history.index === 0} onClick={() => setHistory(historyBack)} />
        <IconButton icon={ArrowRight} label="Forward" disabled={history.index >= history.stack.length - 1} onClick={() => setHistory(historyForward)} />
        <nav aria-label="Path" className="flex min-w-0 items-center gap-1">
          <button type="button" onClick={() => go({ kind: "folder", path: "" })} className={`type-small-medium flex shrink-0 items-center gap-1 rounded-sm ${crumbs.length ? "text-text-muted hover:text-text-primary" : "text-text-primary"}`}>
            {ComputerGlyph ? <Icon icon={ComputerGlyph as typeof Folder} size={14} /> : null}
            {location.kind === "folder" || location.kind === "computer" ? computerLabel : titleFor(location, computerLabel)}
          </button>
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} className="flex min-w-0 items-center gap-1">
              <Icon icon={ChevronRight} size={12} className="shrink-0 text-text-faint" />
              <button
                type="button"
                aria-current={index === crumbs.length - 1 ? "page" : undefined}
                onClick={() => go({ kind: "folder", path: crumb.path })}
                className={`type-small-medium truncate rounded-sm ${index === crumbs.length - 1 ? "text-text-primary" : "text-text-muted hover:text-text-primary"}`}
              >
                {crumb.label}
              </button>
            </span>
          ))}
        </nav>
        <span className="min-w-4 flex-1" />
        <SearchField
          ref={searchRef}
          className="w-[236px]"
          placeholder="Search this computer"
          shortcut={formatKeys("mod+f", IS_MAC)}
          value={query}
          aria-label="Search files"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.stopPropagation(); setQuery(""); listRef.current?.focus(); }
            if (event.key === "ArrowDown") { event.preventDefault(); listRef.current?.focus(); }
          }}
        />
        <IconSegmented<View> label="View" value={view} onChange={setView} options={VIEWS} />
        <IconButton icon={PanelLeft} label={showSidebar ? "Hide sidebar" : "Show sidebar"} active={showSidebar} onClick={() => setShowSidebar((value) => !value)} />
        <IconButton icon={PanelRight} label={showPreview ? "Hide preview" : "Show preview"} active={showPreview} onClick={() => setShowPreview((value) => !value)} />
        <IconButton ref={moreAnchor} icon={Ellipsis} label="More" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((value) => !value)} />
        <Menu anchor={moreAnchor} open={more} onClose={() => setMore(false)} label="Files actions" align="end" width={220}>
          <MenuItem icon={FolderPlus} shortcut={formatKeys("mod+shift+n", IS_MAC)} disabled={folder === null} onSelect={() => { setMore(false); void newFolder(); }}>New folder</MenuItem>
          <MenuItem icon={SquareTerminal} onSelect={() => { setMore(false); terminalFor(null); }}>Open terminal here</MenuItem>
          <MenuItem icon={RefreshCw} onSelect={() => { setMore(false); refresh(); }}>Refresh</MenuItem>
          {location.kind === "trash" ? (
            <>
              <MenuSeparator />
              <MenuItem icon={Trash2} destructive disabled={rows.length === 0} onSelect={() => { setMore(false); setConfirmEmpty(true); }}>Empty Trash…</MenuItem>
            </>
          ) : null}
        </Menu>
      </div>

      <div className="flex min-h-0 flex-1">
        {showSidebar ? <FilesSidebar location={location} computers={computers} localSlot={localSlot} onGo={go} reload={reload} /> : null}

        <div
          ref={listRef}
          role="grid"
          aria-label={titleFor(location, computerLabel)}
          aria-busy={rowsState.status === "loading" || search.status === "loading"}
          tabIndex={0}
          onKeyDown={onListKey}
          onContextMenu={(event) => { if (event.target === event.currentTarget) openMenu(event, null); }}
          className="flex min-w-0 flex-1 flex-col overflow-y-auto outline-none"
        >
          <Body
            location={location}
            rowsState={rowsState}
            searching={searching}
            search={search}
            rows={rows}
            view={view}
            columns={columns}
            cellsFor={cellsFor}
            selectedKey={selectedKey}
            renaming={renaming}
            onSelect={setSelectedKey}
            onOpen={openRow}
            onMenu={openMenu}
            onRenameChange={(value) => setRenaming((current) => (current ? { ...current, value } : current))}
            onRenameCommit={() => void commitRename()}
            onRenameCancel={() => { setRenaming(null); listRef.current?.focus(); }}
            onRetry={refresh}
            onGoHome={() => go({ kind: "folder", path: "" })}
            onGoFolder={(path) => go({ kind: "folder", path })}
            onNewFolder={() => void newFolder()}
          />
        </div>

        {showPreview ? (
          <PreviewPane
            row={selected}
            computerLabel={computerLabel}
            onAsk={(row) => openChatAbout(localSlot, row.path)}
            onTerminal={(row) => terminalFor(row)}
            onOpen={openRow}
          />
        ) : null}
      </div>

      <span ref={menuAnchor} aria-hidden className="pointer-events-none fixed size-0" style={menu ? { left: menu.x, top: menu.y - 4 } : { left: 0, top: 0 }} />
      <Menu anchor={menuAnchor} open={menu !== null} onClose={() => setMenu(null)} label="File actions" width={232}>
        {menu?.row?.trash ? (
          <MenuItem icon={RotateCcw} onSelect={() => { const row = menu.row!; setMenu(null); void restore(row); }}>Put back</MenuItem>
        ) : menu?.row ? (
          <>
            <MenuItem icon={menu.row.type === "directory" ? FolderOpen : File} shortcut="↵" onSelect={() => { const row = menu.row!; setMenu(null); openRow(row); }}>Open</MenuItem>
            <MenuItem icon={Sparkles} onSelect={() => { const row = menu.row!; setMenu(null); openChatAbout(localSlot, row.path); }}>Ask agent about this</MenuItem>
            <MenuItem icon={SquareTerminal} onSelect={() => { const row = menu.row!; setMenu(null); terminalFor(row); }}>Open terminal here</MenuItem>
            <MenuSeparator />
            <MenuItem icon={PenLine} shortcut="F2" onSelect={() => { const row = menu.row!; setMenu(null); setRenaming({ key: row.key, value: row.name }); }}>Rename</MenuItem>
            <MenuItem icon={CopyPlus} onSelect={() => { const row = menu.row!; setMenu(null); void duplicate(row); }}>Duplicate</MenuItem>
            <MenuItem icon={Copy} onSelect={() => { const row = menu.row!; setMenu(null); copyPath(row); }}>Copy path</MenuItem>
            <MenuSeparator />
            <div className="flex items-center gap-1.5 px-2 py-1.5" role="group" aria-label="Tags">
              <Icon icon={Tag} size={14} className="text-text-muted" />
              {TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  aria-label={`Tag ${TAG_LABEL[tag]}`}
                  aria-pressed={menu.row?.tag === tag}
                  onClick={() => { const row = menu.row!; setMenu(null); void toggleTag(row, tag); }}
                  className="size-3.5 rounded-full aria-pressed:outline-1 aria-pressed:outline-offset-1 aria-pressed:outline-text-primary"
                  style={{ background: TAG_COLOR[tag] }}
                />
              ))}
            </div>
            <MenuSeparator />
            <MenuItem icon={Trash2} destructive shortcut={formatKeys("mod+backspace", IS_MAC)} onSelect={() => { const row = menu.row!; setMenu(null); void trash(row); }}>Move to Trash</MenuItem>
          </>
        ) : (
          <>
            <MenuItem icon={FolderPlus} disabled={folder === null} onSelect={() => { setMenu(null); void newFolder(); }}>New folder</MenuItem>
            <MenuItem icon={SquareTerminal} onSelect={() => { setMenu(null); terminalFor(null); }}>Open terminal here</MenuItem>
            <MenuItem icon={RefreshCw} onSelect={() => { setMenu(null); refresh(); }}>Refresh</MenuItem>
          </>
        )}
      </Menu>
      <ConfirmDialog
        open={confirmEmpty}
        title="Empty Trash?"
        description="Everything in Trash is deleted for good."
        confirmLabel="Empty Trash"
        onConfirm={() => void emptyTrash()}
        onCancel={() => setConfirmEmpty(false)}
      />
    </div>
  );
}

function Body(props: {
  location: FilesLocation;
  rowsState: ReturnType<typeof useRows>;
  searching: boolean;
  search: ReturnType<typeof useSearch>;
  rows: FileRowData[];
  view: View;
  columns: readonly FileColumn[];
  cellsFor(row: FileRowData): string[];
  selectedKey: string | null;
  renaming: { key: string; value: string } | null;
  onSelect(key: string): void;
  onOpen(row: FileRowData): void;
  onMenu(event: MouseEvent, row: FileRowData | null): void;
  onRenameChange(value: string): void;
  onRenameCommit(): void;
  onRenameCancel(): void;
  onRetry(): void;
  onGoHome(): void;
  onGoFolder(path: string): void;
  onNewFolder(): void;
}) {
  const { location, rowsState, searching, search, rows } = props;
  if (location.kind === "shared") {
    return (
      <EmptyState
        className="m-auto"
        icon={location.id === "org" ? Folder : FolderOpen}
        title={location.id === "org" ? "No org drive yet" : "Nothing shared with you"}
        description={<span className="inline-flex items-center gap-1">Shared folders show up here. <InfoTip label="About shared folders">Org drives and shares need a team workspace. They are not connected on this computer yet.</InfoTip></span>}
      />
    );
  }
  if (location.kind === "computer") {
    return (
      <EmptyState
        className="m-auto"
        icon={Folder}
        title="Can’t browse this computer here yet"
        description={<span className="inline-flex items-center gap-1">Open a terminal on it instead. <InfoTip label="Why">Studio reads files through each computer’s own gateway. Routing Files to other computers is not wired yet.</InfoTip></span>}
      />
    );
  }
  if (!searching && rowsState.status === "error") {
    return (
      <div className="flex flex-col gap-3 p-4">
        <ErrorBanner message={ERROR_COPY[rowsState.code]} action={<Button size="sm" variant="outline" onClick={rowsState.code === "missing" ? props.onGoHome : props.onRetry}>{rowsState.code === "missing" ? "Go home" : "Try again"}</Button>} />
      </div>
    );
  }
  if (searching && search.status === "error") {
    return <div className="p-4"><ErrorBanner message="Search could not run. Try again." /></div>;
  }
  const loading = searching ? search.status === "loading" && rows.length === 0 : rowsState.status === "loading" && rows.length === 0;
  if (loading) return <div className="flex flex-1 items-center justify-center"><Spinner size={16} /></div>;
  if (rows.length === 0) {
    const empty = searching
      ? { title: "No matches", description: "Try another name." }
      : location.kind === "trash" ? { title: "Trash is empty", description: "Things you delete wait here." }
      : location.kind === "recent" ? { title: "No recent files", description: "Files you open show up here." }
      : location.kind === "tag" ? { title: "Nothing tagged", description: "Right-click a file to tag it." }
      : { title: "This folder is empty", description: "Make a folder or drop files in from a terminal." };
    return (
      <EmptyState
        className="m-auto"
        icon={location.kind === "trash" ? Trash2 : Folder}
        title={empty.title}
        description={empty.description}
        actions={location.kind === "folder" && !searching ? <Button size="sm" variant="outline" icon={FolderPlus} onClick={props.onNewFolder}>New folder</Button> : undefined}
      />
    );
  }
  if (props.view === "icons" || props.view === "gallery") return <IconsView {...props} large={props.view === "gallery"} />;
  if (props.view === "columns" && location.kind === "folder" && !searching) return <ColumnsView {...props} path={location.path} />;
  return (
    <>
      <FileListHeader columns={props.columns} nameLabel={searching ? `Name · ${rows.length}${search.truncated ? "+" : ""} found` : "Name"} />
      {rows.map((row) => props.renaming?.key === row.key ? (
        <RenameRow key={row.key} row={row} value={props.renaming.value} onChange={props.onRenameChange} onCommit={props.onRenameCommit} onCancel={props.onRenameCancel} />
      ) : (
        <FileRow
          key={row.key}
          data-key={row.key}
          icon={iconFor(row)}
          name={row.name}
          columns={props.columns}
          cells={props.cellsFor(row)}
          selected={row.key === props.selectedKey}
          className={row.missing ? "opacity-50" : undefined}
          title={row.missing ? "Moved or deleted" : undefined}
          dot={row.tag ? <span role="img" aria-label={`${TAG_LABEL[row.tag]} tag`} className="inline-block size-[7px] shrink-0 rounded-full" style={{ background: TAG_COLOR[row.tag] }} /> : null}
          onClick={() => props.onSelect(row.key)}
          onDoubleClick={() => props.onOpen(row)}
          onContextMenu={(event) => props.onMenu(event, row)}
        />
      ))}
    </>
  );
}

function RenameRow({ row, value, onChange, onCommit, onCancel }: { row: FileRowData; value: string; onChange(value: string): void; onCommit(): void; onCancel(): void }) {
  return (
    <div role="row" aria-selected className="flex h-7 shrink-0 items-center gap-2.5 bg-sidebar-selected px-3">
      <Icon icon={iconFor(row)} size={16} className="text-text-muted" />
      <Input
        autoFocus
        aria-label={`Rename ${row.name}`}
        value={value}
        className="h-[22px] w-[240px]"
        onFocus={(event) => { const dot = row.type === "file" ? event.target.value.lastIndexOf(".") : -1; event.target.setSelectionRange(0, dot > 0 ? dot : event.target.value.length); }}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onCommit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") onCommit();
          if (event.key === "Escape") onCancel();
        }}
      />
    </div>
  );
}

function IconsView(props: Parameters<typeof Body>[0] & { large: boolean }) {
  return (
    <div className={`grid content-start gap-2 p-3 ${props.large ? "grid-cols-[repeat(auto-fill,minmax(180px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(104px,1fr))]"}`}>
      {props.rows.map((row) => {
        const selected = row.key === props.selectedKey;
        return (
          <div
            key={row.key}
            data-key={row.key}
            role="row"
            aria-selected={selected}
            onClick={() => props.onSelect(row.key)}
            onDoubleClick={() => props.onOpen(row)}
            onContextMenu={(event) => props.onMenu(event, row)}
            className="flex cursor-default flex-col items-center gap-1.5 rounded-lg p-2 hover:bg-sidebar-hover aria-selected:bg-sidebar-selected"
          >
            <span role="gridcell" className={`flex items-center justify-center rounded-md bg-surface-sunken text-text-muted ${props.large ? "h-[120px] w-full" : "size-14"}`}>
              <Icon icon={iconFor(row)} size={props.large ? 40 : 28} />
            </span>
            <span className="type-small-medium w-full truncate text-center text-text-primary">{row.name}</span>
            {props.large ? <span className="type-caption text-text-muted">{kindOf(row)}</span> : null}
          </div>
        );
      })}
    </div>
  );
}

/** Columns view: the parent folders to the left, the current folder on the right (36.2 column view). */
function ColumnsView(props: Parameters<typeof Body>[0] & { path: string }) {
  const parents = useMemo(() => {
    const crumbs = breadcrumbs(props.path);
    return [{ label: "", path: "" }, ...crumbs].slice(0, -1).slice(-2);
  }, [props.path]);
  return (
    <div className="flex min-h-0 flex-1">
      {parents.map((parent, index) => (
        <ParentColumn key={parent.path || "root"} path={parent.path} child={(index === parents.length - 1 ? props.path : parents[index + 1]!.path)} onGo={props.onGoFolder} />
      ))}
      <div className="flex w-[260px] shrink-0 flex-col overflow-y-auto border-r border-border-default py-1">
        {props.rows.map((row) => (
          <div
            key={row.key}
            data-key={row.key}
            role="row"
            aria-selected={row.key === props.selectedKey}
            onClick={() => props.onSelect(row.key)}
            onDoubleClick={() => props.onOpen(row)}
            onContextMenu={(event) => props.onMenu(event, row)}
            className="mx-1 flex h-7 shrink-0 cursor-default items-center gap-2 rounded-md px-2 hover:bg-sidebar-hover aria-selected:bg-sidebar-selected"
          >
            <Icon icon={iconFor(row)} size={14} className="text-text-muted" />
            <span role="gridcell" className="type-small min-w-0 flex-1 truncate text-text-primary">{row.name}</span>
            {row.type === "directory" ? <Icon icon={ChevronRight} size={12} className="text-text-faint" /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function ParentColumn({ path, child, onGo }: { path: string; child: string; onGo(path: string): void }) {
  const state = useRows({ kind: "folder", path }, 0);
  return (
    <div className="flex w-[200px] shrink-0 flex-col overflow-y-auto border-r border-border-default py-1" aria-label={path || "Home"}>
      {state.rows.filter((row) => row.type === "directory").map((row) => (
        <button
          type="button"
          tabIndex={-1}
          key={row.key}
          aria-current={row.path === child || undefined}
          onClick={() => onGo(row.path)}
          className="mx-1 flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-left hover:bg-sidebar-hover aria-[current=true]:bg-sidebar-selected"
        >
          <Icon icon={Folder} size={14} className="text-text-muted" />
          <span className="type-small min-w-0 flex-1 truncate text-text-muted">{row.name}</span>
          <Icon icon={ChevronRight} size={12} className="text-text-faint" />
        </button>
      ))}
    </div>
  );
}
