"use client";

import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  Columns3,
  File as FileGlyph,
  Folder,
  GalleryHorizontal,
  HardDrive,
  Lock,
  Home,
  LayoutGrid,
  Laptop,
  List as ListGlyph,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  RotateCw,
  Server,
  Trash2,
  WifiOff,
} from "lucide-react";
import { FilesTrashView } from "./FilesTrash";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFilesSidebarSlot } from "./files-sidebar-slot";
import { useMinuteClock } from "../chat/use-minute-clock";
import type { FileEntry } from "@matrix-os/contracts";
import { fileKindLabel, filePathCrumbs, formatFileSize, formatModified, formatRelativeDay, joinFilePath, parentFilePath } from "./file-presentation";
import type { FilesComputer, FilesErrorCode } from "./files-provider";
import { applySelectionGesture, EMPTY_SELECTION, reconcileSelection, type FileSelection } from "./selection-model";
import { cachedFilesListing, useFilesListing, type FilesListingState } from "./use-files-listing";
import { useNewFolderRequest, type FilesExplorerRequest } from "./use-new-folder-request";
import { virtualWindow } from "./virtual-window";
import { FilesPreviewPane } from "./FilesPreviewPane";
import { FilesColumnView, FilesGalleryView, FilesIconView, FilesQuickLook } from "./FilesViews";
import { createFilesViewPreferences, type FilesViewMode, type FilesViewPreferences } from "./view-preferences";
import { useFileActions, type FileActionsHost } from "./use-file-actions";
import { SearchAllResults } from "./SearchAllResults";
import { ConflictDialog, TransferPanel } from "./TransferPanel";
import { useTransfer } from "./use-transfer";
import { FILE_TAGS, FilesCollectionView, TAG_COLORS, TAG_LABELS, TagDot, useFolderTags, type FilesCollection } from "./FilesCollections";
import type { FileTag } from "@matrix-os/contracts";
import { DesktopContextMenu, DesktopDropdownMenu } from "../desktop/DesktopContextMenu";
import type { DesktopMenuItem } from "../desktop/desktop-menu-model";
import { DesktopUndoToast } from "../desktop/DesktopDialogs";
import { RenameInput } from "./RenameInput";
import { BatchRenameDialog } from "./BatchRenameDialog";
import { FilesWindowTopRow, useFolderTabs } from "./FilesWindowTopRow";
import { IconButton } from "../studio/primitives/IconButton";
import { SidebarSearch } from "../studio/primitives/SidebarSearch";
import { Button } from "../Button";

export const FILES_ROW_HEIGHT = 28;
/** Figma 36.1 list columns: name, Kind 90, Size 70, Modified 110. files.css drops Kind and Size when the list is narrow. */
const FILES_LIST_COLUMNS = "var(--files-list-columns, minmax(0,1fr) 90px 70px 110px)";
const FOLDER_PAGE_COLUMNS = "minmax(0,1fr) 110px 110px 70px";

/**
 * The list's look: the Files window (Figma 36.1: NAME, KIND, SIZE, MODIFIED) or the Folder page (Figma 99.1: Name,
 * Kind, Modified, Size, with "Today 10:12" dates). Read by the header and rows, set by FilesExplorer's listStyle.
 */
type FilesListStyle = "window" | "folder-page";
const FilesListStyleContext = createContext<FilesListStyle>("window");

export interface FilesLocation {
  computerId: string;
  path: string;
}

export interface FilesExplorerProps {
  computers: readonly FilesComputer[];
  initialLocation?: FilesLocation;
  /**
   * A folder another surface asked Files to show ("Open in Files", project
   * folders). Each new request object navigates once; the host clears its own request store.
   */
  request?: FilesExplorerRequest | null;
  /** Opens a file in its app (editor, preview window…). */
  onOpenFile?: (computer: FilesComputer, path: string, entry: FileEntry) => void;
  /** `panel` is the Studio right-panel variant (F-15): no sidebar, compact chrome. */
  variant?: "window" | "panel";
  /** The list's look: the Files window (default) or the Folder page (Figma 99.1). */
  listStyle?: FilesListStyle;
  /** Folder page root. The host owns its breadcrumb, and navigation stays inside this folder. */
  rootPath?: string;
  /** Wake/reconnect for an offline computer (F-13); hidden when absent. */
  onReconnect?: (computer: FilesComputer) => void;
  /** Starts a computer that isn't running (Electron's This computer: WS-3 startComputer('local')); no button without it. */
  onStartComputer?: (computer: FilesComputer) => void;
  /** Per-folder view memory (F-4, 500 folders); in-memory when absent. */
  viewPreferences?: FilesViewPreferences;
  /** `ws9_file_transfer_kill`: Copy/Move to another computer is not offered. */
  transfersDisabled?: boolean;
  /** WS-1 "Terminal here"; hidden when absent. */
  onOpenTerminal?: FileActionsHost["onOpenTerminal"];
  /** WS-5 "Ask agent"; hidden when absent. */
  onAskAgent?: FileActionsHost["onAskAgent"];
}

const VIEW_BUTTONS: Array<{ mode: FilesViewMode; label: string; Icon: typeof ListGlyph }> = [
  { mode: "icons", label: "Icons", Icon: LayoutGrid },
  { mode: "list", label: "List", Icon: ListGlyph },
  { mode: "columns", label: "Columns", Icon: Columns3 },
  { mode: "gallery", label: "Gallery", Icon: GalleryHorizontal },
];

const NO_COMPUTER: FilesComputer = { id: "", name: "", kind: "cloud", status: "offline", provider: null };

const STATUS_DOT: Record<FilesComputer["status"], string> = {
  online: "var(--success, #16a34a)",
  connecting: "var(--warning, #d97706)",
  offline: "var(--text-tertiary, #9ca3af)",
};

function ComputerGlyph({ computer }: { computer: FilesComputer }) {
  if (computer.kind === "this_mac") return <Laptop size={14} aria-hidden="true" />;
  if (computer.kind === "ssh") return <Server size={14} aria-hidden="true" />;
  return <Cloud size={14} aria-hidden="true" />;
}

const sidebarRow = "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none hover:bg-[var(--bg-hover,rgba(0,0,0,.05))] focus-visible:bg-[var(--bg-hover,rgba(0,0,0,.05))] data-[active]:bg-[var(--bg-selected,rgba(0,0,0,.08))]";

function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-2" data-files-section="">
      <p data-files-section-title="" className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide opacity-55">{title}</p>
      {children}
    </div>
  );
}

/** Figma 36.8 states: a 40 px tinted badge, heading, one muted line, an optional small button. */
function FilesState({ icon, headline, body, action, tone = "neutral" }: { icon: ReactNode; headline: string; body?: string; action?: ReactNode; tone?: "neutral" | "info" | "warning" | "danger" }) {
  return (
    <div role="status" data-files-state={tone} className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <span data-files-state-badge="" className="opacity-50">{icon}</span>
      <p data-files-state-title="" className="text-[14px] font-medium">{headline}</p>
      {body ? <p data-files-state-body="" className="max-w-[320px] text-[13px] opacity-60">{body}</p> : null}
      {action}
    </div>
  );
}

function Skeleton() {
  return (
    <div aria-label="Loading files" role="status" className="space-y-1 p-2">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="h-6 animate-pulse rounded" style={{ background: "var(--bg-hover, rgba(0,0,0,.05))", opacity: 1 - index * 0.1 }} />
      ))}
    </div>
  );
}


const GIT_MARKERS: Readonly<Record<string, { letter: string; label: string; color: string }>> = {
  modified: { letter: "M", label: "Modified", color: "var(--warning-text, #775622)" },
  added: { letter: "A", label: "Added", color: "var(--success-text, #13492f)" },
  untracked: { letter: "U", label: "Untracked", color: "var(--success-text, #13492f)" },
  renamed: { letter: "R", label: "Renamed", color: "var(--accent, #2563eb)" },
  deleted: { letter: "D", label: "Deleted", color: "var(--danger-text, #8f432d)" },
};

/** F-15: git M/A markers for changed files of the active project. */
export function GitMarker({ status }: { status: string | null | undefined }) {
  const marker = status ? GIT_MARKERS[status] : undefined;
  if (!marker) return null;
  return <span data-git-marker={marker.letter} aria-label={marker.label} title={marker.label} className="ml-auto shrink-0 font-mono text-[11px] font-semibold" style={{ color: marker.color }}>{marker.letter}</span>;
}

function FileRow({
  entry,
  selected,
  focused,
  dimmed,
  onClick,
  onOpen,
  rename,
  tags,
  now,
}: {
  entry: FileEntry;
  selected: boolean;
  focused: boolean;
  dimmed: boolean;
  onClick: (event: React.MouseEvent) => void;
  onOpen: () => void;
  rename?: { commit: (next: string) => void; cancel: () => void } | null;
  tags?: readonly FileTag[];
  /** The list's shared clock (Folder page relative dates). */
  now?: number;
}) {
  const folderPage = useContext(FilesListStyleContext) === "folder-page";
  return (
    <div
      role="row"
      aria-selected={selected}
      data-file-row={entry.name}
      data-focused={focused || undefined}
      className="grid cursor-default select-none items-center px-3 text-[13px]"
      style={{
        height: FILES_ROW_HEIGHT,
        gridTemplateColumns: folderPage ? FOLDER_PAGE_COLUMNS : FILES_LIST_COLUMNS,
        background: selected ? "var(--bg-selected, rgba(0,0,0,.08))" : undefined,
        opacity: dimmed ? 0.5 : 1,
      }}
      onClick={onClick}
      onDoubleClick={onOpen}
    >
      <span role="gridcell" data-file-name="" className="flex min-w-0 items-center gap-2">
        {entry.type === "directory"
          ? <Folder size={15} aria-hidden="true" style={{ color: "var(--accent, #3b82f6)" }} />
          : <FileGlyph size={15} aria-hidden="true" className="opacity-60" />}
        {rename ? <RenameInput name={entry.name} commit={rename.commit} cancel={rename.cancel} /> : <span className="truncate">{entry.name}</span>}
        {tags && tags.length > 0 ? <span className="flex shrink-0 gap-0.5" data-file-tags={tags.join(",")}>{tags.map((tag) => <TagDot key={tag} tag={tag} />)}</span> : null}
        <GitMarker status={entry.gitStatus} />
      </span>
      <span role="gridcell" data-file-meta="" className="truncate opacity-65">{fileKindLabel(entry)}</span>
      {folderPage ? <>
        <span role="gridcell" data-file-meta="" className="truncate opacity-65">{formatRelativeDay(entry.modified, now)}</span>
        <span role="gridcell" data-file-meta="" className="truncate opacity-65">{formatFileSize(entry.size, entry.type)}</span>
      </> : <>
        <span role="gridcell" data-file-meta="" className="truncate opacity-65">{formatFileSize(entry.size, entry.type)}</span>
        <span role="gridcell" data-file-meta="" className="truncate opacity-65">{formatModified(entry.modified)}</span>
      </>}
    </div>
  );
}

function FilesList({
  entries,
  selection,
  dimmed,
  onSelection,
  onOpen,
  renaming = null,
  tagsByName = {},
}: {
  entries: FileEntry[];
  selection: FileSelection;
  dimmed: boolean;
  onSelection: (next: FileSelection) => void;
  onOpen: (entry: FileEntry) => void;
  renaming?: { name: string; commit: (next: string) => void; cancel: () => void } | null;
  tagsByName?: Readonly<Record<string, FileTag[]>>;
}) {
  const folderPage = useContext(FilesListStyleContext) === "folder-page";
  // One clock per list (ticks each minute only on the Folder page), so rows never read Date.now() while rendering.
  const now = useMinuteClock(folderPage);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  const order = useMemo(() => entries.map((entry) => entry.name), [entries]);
  const range = virtualWindow({ count: entries.length, rowHeight: FILES_ROW_HEIGHT, scrollTop: scroll.top, viewportHeight: scroll.height });

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setScroll({ top: element.scrollTop, height: element.clientHeight || 600 });
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);

  // Keep the focused row in view when the keyboard moves it.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !selection.focus) return;
    const index = order.indexOf(selection.focus);
    if (index === -1) return;
    const top = index * FILES_ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + FILES_ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + FILES_ROW_HEIGHT - element.clientHeight;
  }, [order, selection.focus]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Command-Up belongs to the explorer (parent folder): let it bubble untouched.
    if (event.key === "ArrowUp" && (event.metaKey || event.ctrlKey)) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.metaKey) {
      event.preventDefault();
      onSelection(applySelectionGesture(selection, order, { kind: "move", delta: event.key === "ArrowDown" ? 1 : -1, extend: event.shiftKey }));
    } else if (event.key === "a" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSelection(applySelectionGesture(selection, order, { kind: "all" }));
    } else if (event.key === "Enter" || (event.key === "ArrowDown" && event.metaKey)) {
      const focused = entries.find((entry) => entry.name === selection.focus);
      if (focused) {
        event.preventDefault();
        onOpen(focused);
      }
    } else if (event.key === "Escape") {
      onSelection(EMPTY_SELECTION);
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      // ⇧F10 / the context-menu key open the file menu at the focused row (D-23).
      const row = event.currentTarget.querySelector<HTMLElement>(`[data-file-row="${CSS.escape(selection.focus ?? "")}"]`);
      if (!row) return;
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 24, clientY: rect.top + rect.height / 2 }));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-files-list="" role="grid" aria-label="Files" aria-rowcount={entries.length} aria-multiselectable="true">
      <div role="row" data-files-list-header="" className={`grid shrink-0 items-center border-b px-3 text-[11px] font-medium opacity-55 ${folderPage ? "" : "uppercase tracking-wide"}`}
        style={{ height: 26, gridTemplateColumns: folderPage ? FOLDER_PAGE_COLUMNS : FILES_LIST_COLUMNS, borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        <span role="columnheader">Name</span><span role="columnheader">Kind</span>
        {folderPage ? <><span role="columnheader">Modified</span><span role="columnheader">Size</span></>
          : <><span role="columnheader">Size</span><span role="columnheader">Modified</span></>}
      </div>
      <div
        ref={scrollRef}
        tabIndex={0}
        data-files-scroll
        className="min-h-0 flex-1 overflow-auto outline-none"
        onScroll={(event) => setScroll({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight || 600 })}
        onKeyDown={onKeyDown}
      >
        <div style={{ height: range.totalHeight, position: "relative" }}>
          <div style={{ position: "absolute", top: range.offsetTop, left: 0, right: 0 }}>
            {entries.slice(range.start, range.end).map((entry) => (
              <FileRow
                key={entry.name}
                entry={entry}
                now={now}
                dimmed={dimmed}
                selected={selection.selected.includes(entry.name)}
                focused={selection.focus === entry.name}
                onClick={(event) => onSelection(applySelectionGesture(selection, order, {
                  kind: "click", name: entry.name, toggle: event.metaKey || event.ctrlKey, range: event.shiftKey,
                }))}
                onOpen={() => onOpen(entry)}
                rename={renaming?.name === entry.name ? renaming : null}
                tags={tagsByName[entry.name]}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Shared folder-error copy for the window and the right-panel tree. */
export function errorCopy(code: FilesErrorCode, computer: FilesComputer): { headline: string; body: string } {
  switch (code) {
    case "excluded":
      return { headline: "Files doesn't show this folder", body: `It's one of the private folders Files leaves out on ${computer.name}, like keys and passwords.` };
    case "offline":
      return { headline: `${computer.name} is offline`, body: "Showing the last files we saw. They may be out of date." };
    case "no_access":
      return { headline: "You don't have access", body: `This folder on ${computer.name} can't be opened with your account.` };
    case "not_found":
      return { headline: "This folder isn't there anymore", body: `It may have been moved or deleted on ${computer.name}.` };
    case "unavailable":
      return { headline: `Files on ${computer.name} didn't load`, body: "Try again in a moment." };
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

function ListingBody({
  listing,
  computer,
  selection,
  onSelection,
  onOpen,
  onRetry,
  onReconnect,
  mode,
  folder,
  renaming,
  tagsByName,
}: {
  listing: FilesListingState;
  computer: FilesComputer;
  selection: FileSelection;
  onSelection: (next: FileSelection) => void;
  onOpen: (entry: FileEntry) => void;
  onRetry: () => void;
  onReconnect?: (computer: FilesComputer) => void;
  mode: FilesViewMode;
  folder: string;
  renaming?: { name: string; commit: (next: string) => void; cancel: () => void } | null;
  tagsByName?: Readonly<Record<string, FileTag[]>>;
}) {
  if (listing.status === "loading" && listing.entries.length === 0) {
    return listing.showSkeleton ? <Skeleton /> : <div className="flex-1" aria-busy="true" />;
  }
  if (listing.status === "error") {
    const copy = errorCopy(listing.code, computer);
    const action = (
      <div className="flex gap-2">
        <Button tone="studio" variant="outline" size="sm" onClick={onRetry}><RotateCw size={12} aria-hidden="true" />Try again</Button>
        {listing.code === "offline" && onReconnect ? <Button tone="studio" variant="outline" size="sm" onClick={() => onReconnect(computer)}>Reconnect</Button> : null}
      </div>
    );
    if (listing.code === "offline" && listing.cached && listing.cached.length > 0) {
      return (
        <div className="flex min-h-0 flex-1 flex-col" data-files-offline>
          <div role="status" className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[12px]" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
            <span><WifiOff size={12} aria-hidden="true" className="mr-1 inline" />{copy.headline}. {copy.body}</span>
            {action}
          </div>
          <FilesList entries={listing.cached} selection={selection} dimmed onSelection={onSelection} onOpen={() => {}} />
        </div>
      );
    }
    const tone = listing.code === "offline" ? "warning" : listing.code === "no_access" ? "danger" : "neutral";
    const glyph = listing.code === "offline" ? <WifiOff size={28} /> : listing.code === "no_access" ? <Lock size={28} /> : <Folder size={28} />;
    return <FilesState tone={tone} icon={glyph} headline={copy.headline} body={copy.body} action={action} />;
  }
  if (listing.entries.length === 0) {
    return <FilesState icon={<Folder size={28} />} headline="This folder is empty" body="Drop files here, or ask an agent to create some." />;
  }
  if (mode === "icons") return <FilesIconView entries={listing.entries} selection={selection} onSelection={onSelection} onOpen={onOpen} renaming={renaming} />;
  if (mode === "gallery") return <FilesGalleryView entries={listing.entries} selection={selection} onSelection={onSelection} onOpen={onOpen} renaming={renaming} computer={computer} folder={folder} />;
  return (
    <>
      <FilesList entries={listing.entries} selection={selection} dimmed={false} onSelection={onSelection} onOpen={onOpen} renaming={renaming} tagsByName={tagsByName} />
      {listing.status === "ready" && listing.truncated ? <p role="status" className="border-t px-3 py-1 text-[12px] opacity-60">Showing the first 10,000 items.</p> : null}
    </>
  );
}

/**
 * One Files explorer for every surface (F-1): Web Desktop, Web Canvas, Electron
 * Desktop and WS-3's Studio right panel. Every request goes to the selected
 * computer's own provider; switching computers never re-binds the app's runtime.
 */
export function FilesExplorer({ computers, initialLocation, request, transfersDisabled = false, onOpenFile, variant = "window", listStyle = "window", rootPath, onReconnect, onStartComputer, viewPreferences, onOpenTerminal, onAskAgent }: FilesExplorerProps) {
  const [fallbackPreferences] = useState(() => createFilesViewPreferences());
  const preferences = viewPreferences ?? fallbackPreferences;
  // The view picked in this folder. Held in state (not only in the preferences store) so the React
  // Compiler, which memoizes `preferences.get(...)` on its arguments, still re-renders the new view.
  const [viewChoice, setViewChoice] = useState<{ key: string; mode: FilesViewMode } | null>(null);
  const [quickLook, setQuickLook] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchContent, setSearchContent] = useState(false);
  const [collection, setCollection] = useState<FilesCollection | null>(null);
  const [collectionRevision, setCollectionRevision] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(searchInput.trim().slice(0, 500)), 250);
    return () => clearTimeout(timer);
  }, [searchInput]);
  const firstComputer = computers.find((computer) => computer.id === initialLocation?.computerId) ?? computers[0];
  const [location, setLocation] = useState<FilesLocation>(() => ({ computerId: firstComputer?.id ?? "", path: initialLocation?.path ?? "" }));
  const [history, setHistory] = useState<{ back: FilesLocation[]; forward: FilesLocation[] }>({ back: [], forward: [] });
  const [selection, setSelection] = useState<FileSelection>(EMPTY_SELECTION);
  const [reloadKey, setReloadKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(variant === "window");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // In Studio the Files rail's sidebar pane hosts the places (one sidebar); elsewhere Files keeps its own.
  const sidebarSlot = useFilesSidebarSlot();
  const hostedSidebar = variant === "window" && sidebarSlot !== null;
  const computer = computers.find((candidate) => candidate.id === location.computerId) ?? firstComputer;
  const listing = useFilesListing(computer?.id ?? "", computer?.status === "offline" ? null : computer?.provider ?? null, location.path, reloadKey);
  const offlineCached = computer?.status === "offline" ? listingForOffline(computer.id, location.path) : null;
  const effectiveListing: FilesListingState = offlineCached ?? listing;

  const entries = effectiveListing.status === "error" ? effectiveListing.cached ?? [] : effectiveListing.entries;
  const order = useMemo(() => entries.map((entry) => entry.name), [entries]);
  const visibleSelection = useMemo(() => reconcileSelection(selection, order), [order, selection]);
  const selectedEntry = visibleSelection.selected.length === 1 ? entries.find((entry) => entry.name === visibleSelection.selected[0]) ?? null : null;

  // A home folder page ('' root) is unbounded below; any other root bounds to itself and what it holds.
  const insideRoot = (path: string) => !rootPath || path === rootPath || path.startsWith(`${rootPath}/`);
  const go = (next: FilesLocation) => {
    if (!insideRoot(next.path)) return;
    setCollection(null);
    if (next.computerId === location.computerId && next.path === location.path) return;
    setHistory((current) => ({ back: [...current.back.slice(-49), location], forward: [] }));
    setLocation(next);
    setSelection(EMPTY_SELECTION);
  };
  const back = () => {
    const previous = history.back.at(-1);
    if (!previous) return;
    setHistory((current) => ({ back: current.back.slice(0, -1), forward: [location, ...current.forward].slice(0, 50) }));
    setLocation(previous);
    setSelection(EMPTY_SELECTION);
  };
  const forward = () => {
    const next = history.forward[0];
    if (!next) return;
    setHistory((current) => ({ back: [...current.back, location].slice(-50), forward: current.forward.slice(1) }));
    setLocation(next);
    setSelection(EMPTY_SELECTION);
  };
  // Folder tabs (F-1): each tab keeps its own folder and back/forward history.
  const folderTabs = useFolderTabs({ location, history }, (tabLocation, tabHistory) => {
    setCollection(null);
    setLocation(tabLocation);
    setHistory(tabHistory);
    setSelection(EMPTY_SELECTION);
  });
  const open = (entry: FileEntry) => {
    if (!computer) return;
    if (entry.type === "directory") go({ computerId: computer.id, path: joinFilePath(location.path, entry.name) });
    else {
      const path = joinFilePath(location.path, entry.name);
      void computer.provider?.recents?.record(path).then(() => setCollectionRevision((revision) => revision + 1), (error: unknown) => {
        console.warn("[files] Recent not recorded:", error instanceof Error ? error.name : "UnknownError");
      });
      onOpenFile?.(computer, path, entry);
    }
  };
  const folderTags = useFolderTags(computer, location.path, reloadKey);
  const tagItems = (selected: FileEntry[], paths: string[]) => {
    const tags = computer?.provider?.tags;
    if (!tags) return [];
    return FILE_TAGS.map((tag) => {
      const on = selected.every((entry) => folderTags[entry.name]?.includes(tag));
      return {
        kind: "radio" as const,
        id: `tag-${tag}`,
        label: TAG_LABELS[tag],
        checked: on,
        onSelect: () => {
          void Promise.all(paths.map((path) => tags.set(path, tag, !on))).then(
            () => { setReloadKey((key) => key + 1); setCollectionRevision((revision) => revision + 1); },
            (error: unknown) => console.warn("[files] Tag not saved:", error instanceof Error ? error.name : "UnknownError"),
          );
        },
      };
    });
  };
  const transfer = useTransfer(() => setReloadKey((key) => key + 1));
  // The kill switch also stops a transfer that is already running, not only new ones.
  const { running: transferRunning, cancel: cancelTransfer } = transfer;
  useEffect(() => {
    if (transfersDisabled && transferRunning) cancelTransfer();
  }, [cancelTransfer, transferRunning, transfersDisabled]);
  const transferItems = (selected: FileEntry[], paths: string[]) => {
    const targets = computers.filter((candidate) => candidate.id !== computer?.id && candidate.status !== "offline" && candidate.provider?.mutate);
    if (transfersDisabled || !computer?.provider?.read || targets.length === 0 || transfer.running) return { copyTo: [], moveTo: [] };
    const entriesFor = () => selected.map((entry, index) => ({ path: paths[index]!, entry }));
    const items = (move: boolean) => targets.map((target) => ({
      kind: "action" as const,
      id: `${move ? "move" : "copy"}-to-${target.id}`,
      label: target.name,
      onSelect: () => transfer.start(computer, target, entriesFor(), location.path, move),
    }));
    return { copyTo: items(false), moveTo: computer.provider.mutate ? items(true) : [] };
  };
  const actions = useFileActions({
    computer: computer ?? NO_COMPUTER,
    folder: location.path,
    existingNames: order,
    host: { onOpenFile, onOpenTerminal, onAskAgent, transferItems, tagItems },
    refresh: () => setReloadKey((key) => key + 1),
    showVersions: (name) => {
      setSelection(applySelectionGesture(EMPTY_SELECTION, order, { kind: "click", name }));
      setPreviewOpen(true);
    },
    open,
  });
  const startNewFolder = useNewFolderRequest({
    computers, location, listing, go, newFolder: actions.newFolder,
    onFail: actions.showNotice,
  });
  // A new request is handled once (adjusting state while rendering, not in an effect): it navigates, or
  // for New folder resolves the project's folder first and then starts the inline New folder there.
  const [handledRequest, setHandledRequest] = useState<FilesExplorerRequest | null>(null);
  if (request && request !== handledRequest) {
    setHandledRequest(request);
    if (computers.some((candidate) => candidate.id === request.location.computerId)) {
      if (request.action === "new-folder") startNewFolder(request);
      else go(request.location);
    } else {
      // Not one of this Files' computers: say so (This computer's provider is Phase 2), never open somewhere else.
      actions.showNotice(request.location.computerId === "local" ? "This computer's files aren't in Files yet." : "That computer isn't available in Files.");
    }
  }
  const selectedEntries = entries.filter((entry) => visibleSelection.selected.includes(entry.name));
  const menuItems = selectedEntries.length > 0 ? actions.menuItems(selectedEntries) : actions.backgroundItems;
  // The path row's `…` acts on the shown folder, like right-clicking its background.
  const folderMenuItems: DesktopMenuItem[] = [
    ...actions.backgroundItems,
    ...(onOpenTerminal && computer ? [{ kind: "action" as const, id: "folder-terminal-here", label: "Terminal here", onSelect: () => onOpenTerminal(computer, location.path) }] : []),
    ...(onAskAgent && computer && location.path ? [{ kind: "action" as const, id: "folder-ask-agent", label: "Ask agent about this folder", onSelect: () => onAskAgent(computer, [location.path]) }] : []),
  ];

  if (!computer) {
    return <FilesState icon={<HardDrive size={28} />} headline="No computers yet" body="Add a computer to browse its files." />;
  }

  const crumbs = filePathCrumbs(location.path);
  const folderKey = `${computer.id}\u0000${location.path}`;
  const mode: FilesViewMode = variant === "panel" ? "list"
    : viewChoice?.key === folderKey ? viewChoice.mode : preferences.get(computer.id, location.path);
  const setMode = (next: FilesViewMode) => {
    preferences.set(computer.id, location.path, next);
    setViewChoice({ key: folderKey, mode: next });
  };
  const focusedEntry = entries.find((entry) => entry.name === visibleSelection.focus) ?? null;
  const searchBox = (
    <div className="flex shrink-0 items-center gap-1" data-files-search="">
      <SidebarSearch
        placeholder="Search all computers"
        shortcut=""
        value={searchInput}
        onChange={setSearchInput}
        onKeyDown={(event) => { if (event.key === "Escape") setSearchInput(""); }}
      />
      {searchInput ? (
        <button type="button" aria-pressed={searchContent} onClick={() => setSearchContent((value) => !value)} className="rounded px-1.5 text-[11px]"
          style={{ background: searchContent ? "var(--bg-selected, rgba(0,0,0,.08))" : undefined }}>
          Contents
        </button>
      ) : null}
    </div>
  );
  // Figma 36.1: back/forward, the path from the computer, the view switcher and the preview toggle.
  const pathRow = (
    <div data-files-pathbar="" className="flex h-10 shrink-0 items-center gap-1 border-b px-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      <IconButton icon={ArrowLeft} label="Back" disabled={history.back.length === 0} onClick={back} />
      <IconButton icon={ArrowRight} label="Forward" disabled={history.forward.length === 0} onClick={forward} />
      <nav aria-label="Path" className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        <button type="button" data-files-crumb="" aria-current={crumbs.length === 0 ? "page" : undefined} className="flex shrink-0 items-center gap-1 rounded px-1 opacity-70 hover:opacity-100" onClick={() => go({ computerId: computer.id, path: "" })}>
          <ComputerGlyph computer={computer} />{computer.name}
        </button>
        {crumbs.map((crumb, index) => (
          <span key={crumb.path} className="flex min-w-0 items-center gap-1">
            <span aria-hidden="true" data-files-crumb-sep="" className="opacity-40"><ChevronRight size={12} /></span>
            <button
              type="button"
              data-files-crumb=""
              aria-current={index === crumbs.length - 1 ? "page" : undefined}
              className="truncate rounded px-1 hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]"
              onClick={() => go({ computerId: computer.id, path: crumb.path })}
            >
              {crumb.label}
            </button>
          </span>
        ))}
      </nav>
      {variant === "window" ? (
        <div role="group" aria-label="View" data-files-views="" className="flex items-center">
          {VIEW_BUTTONS.map(({ mode: buttonMode, label, Icon }) => (
            <button key={buttonMode} type="button" aria-label={label} aria-pressed={mode === buttonMode} onClick={() => setMode(buttonMode)}
              className="rounded p-1" style={{ background: mode === buttonMode ? "var(--bg-selected, rgba(0,0,0,.08))" : undefined }}>
              <Icon size={15} />
            </button>
          ))}
        </div>
      ) : null}
      {variant === "window" ? (
        <>
          {hostedSidebar ? null : <IconButton icon={PanelLeft} label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} aria-pressed={sidebarOpen} onClick={() => setSidebarOpen((open) => !open)} />}
          <IconButton icon={PanelRight} label={previewOpen ? "Hide preview" : "Show preview"} aria-pressed={previewOpen} onClick={() => setPreviewOpen((open) => !open)} />
          <DesktopDropdownMenu items={folderMenuItems} label="Folder actions" zIndex={1000}>
            <IconButton icon={MoreHorizontal} label="More folder actions" />
          </DesktopDropdownMenu>
        </>
      ) : null}
    </div>
  );
  const subfolder = rootPath !== undefined && location.path !== rootPath
    ? location.path.slice(rootPath ? rootPath.length + 1 : 0)
    : null;
  return (
    <FilesListStyleContext.Provider value={listStyle}>
    <div
      className={`flex h-full min-h-0 w-full text-[13px] ${variant === "window" ? "flex-col" : ""}`}
      data-files-explorer={variant}
      style={{ background: "var(--bg-surface, var(--background, #fff))", color: "var(--text-primary, var(--foreground, #111))" }}
      onKeyDown={(event) => {
        const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
        if (event.key === " " && !typing && (quickLook || focusedEntry)) {
          event.preventDefault();
          setQuickLook((open) => !open);
          return;
        }
        if (quickLook && event.key === "Escape") { event.preventDefault(); setQuickLook(false); return; }
        if (quickLook && (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "ArrowRight" || event.key === "ArrowLeft")) {
          event.preventDefault();
          setSelection(applySelectionGesture(visibleSelection, order, { kind: "move", delta: event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1 }));
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key === "[") { event.preventDefault(); back(); }
        else if ((event.metaKey || event.ctrlKey) && event.key === "]") { event.preventDefault(); forward(); }
        else if ((event.metaKey || event.ctrlKey) && event.key === "ArrowUp" && location.path && location.path !== rootPath) {
          event.preventDefault();
          go({ computerId: computer.id, path: parentFilePath(location.path) });
        }
      }}
    >
      {variant === "window" ? (
        <FilesWindowTopRow tabs={{ ...folderTabs, onNew: () => folderTabs.open({ computerId: computer.id, path: "" }) }} search={searchBox} />
      ) : null}
      {variant === "window" ? pathRow : null}
      <div className="flex min-h-0 min-w-0 flex-1">
      {variant === "window" && sidebarOpen && !hostedSidebar ? (
        <nav aria-label="Files sidebar" data-files-sidebar="" className="w-[200px] shrink-0 overflow-y-auto border-r p-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "var(--bg-sidebar, transparent)" }}>
          <SidebarSection title="Favorites">
            <button type="button" data-files-side-row="" className={sidebarRow} data-active={location.path === "" || undefined} onClick={() => go({ computerId: computer.id, path: "" })}>
              <Home size={14} aria-hidden="true" />Home
            </button>
          </SidebarSection>
          {computer.provider?.recents ? (
            <SidebarSection title="Recent">
              <button type="button" data-files-side-row="" className={sidebarRow} data-active={collection?.kind === "recents" || undefined} onClick={() => setCollection({ kind: "recents" })}>
                <Clock size={14} aria-hidden="true" />Recent files
              </button>
            </SidebarSection>
          ) : null}
          <SidebarSection title="Computers">
            {computers.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                data-files-side-row="" className={sidebarRow}
                data-active={candidate.id === computer.id || undefined}
                aria-label={`${candidate.name}, ${candidate.status}`}
                onClick={() => go({ computerId: candidate.id, path: "" })}
              >
                <ComputerGlyph computer={candidate} />
                <span className="flex-1 truncate">{candidate.name}</span>
                <span aria-hidden="true" className="size-1.5 rounded-full" style={{ background: STATUS_DOT[candidate.status] }} />
              </button>
            ))}
          </SidebarSection>
          {computer.provider?.tags ? (
            <SidebarSection title="Tags">
              {FILE_TAGS.map((tag) => (
                <button key={tag} type="button" data-files-side-row="" className={sidebarRow} data-active={(collection?.kind === "tag" && collection.tag === tag) || undefined} onClick={() => setCollection({ kind: "tag", tag })}>
                  <span aria-hidden="true" className="inline-block size-2 rounded-full" style={{ background: TAG_COLORS[tag] }} />{TAG_LABELS[tag]}
                </button>
              ))}
            </SidebarSection>
          ) : null}
          {computer.provider?.trash ? (
            <button type="button" data-files-side-row="" className={sidebarRow} data-active={collection?.kind === "trash" || undefined} onClick={() => setCollection({ kind: "trash" })}>
              <Trash2 size={14} aria-hidden="true" />Trash
            </button>
          ) : null}
        </nav>
      ) : null}
      {hostedSidebar && sidebarSlot ? createPortal(
        <nav aria-label="Files sidebar" data-files-sidebar="" data-files-hosted="" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
          <DesktopDropdownMenu label="Choose computer" zIndex={1000} items={computers.map((candidate) => ({
            kind: "radio" as const, id: candidate.id, label: candidate.name, checked: candidate.id === computer.id,
            onSelect: () => go({ computerId: candidate.id, path: "" }),
          }))}>
            <button type="button" aria-label={`Computer: ${computer.name}`} data-files-computer-switch="" className={`${sidebarRow} mb-2 h-8`}>
              <ComputerGlyph computer={computer} />
              <span className="flex-1 truncate font-medium">{computer.name}</span>
              <span aria-hidden="true" className="size-1.5 rounded-full" style={{ background: STATUS_DOT[computer.status] }} />
              <ChevronDown size={14} aria-hidden="true" className="opacity-60" />
            </button>
          </DesktopDropdownMenu>
          <SidebarSection title="Favorites">
            <button type="button" data-files-side-row="" className={sidebarRow} data-active={location.path === "" || undefined} onClick={() => go({ computerId: computer.id, path: "" })}>
              <Home size={14} aria-hidden="true" />Home
            </button>
          </SidebarSection>
          {computer.provider?.recents ? (
            <SidebarSection title="Recent">
              <button type="button" data-files-side-row="" className={sidebarRow} data-active={collection?.kind === "recents" || undefined} onClick={() => setCollection({ kind: "recents" })}>
                <Clock size={14} aria-hidden="true" />Recent files
              </button>
            </SidebarSection>
          ) : null}
          {computer.provider?.tags ? (
            <SidebarSection title="Tags">
              {FILE_TAGS.map((tag) => (
                <button key={tag} type="button" data-files-side-row="" className={sidebarRow} data-active={(collection?.kind === "tag" && collection.tag === tag) || undefined} onClick={() => setCollection({ kind: "tag", tag })}>
                  <span aria-hidden="true" className="inline-block size-2 rounded-full" style={{ background: TAG_COLORS[tag] }} />{TAG_LABELS[tag]}
                </button>
              ))}
            </SidebarSection>
          ) : null}
          {computer.provider?.trash ? (
            <button type="button" data-files-side-row="" className={sidebarRow} data-active={collection?.kind === "trash" || undefined} onClick={() => setCollection({ kind: "trash" })}>
              <Trash2 size={14} aria-hidden="true" />Trash
            </button>
          ) : null}
        </nav>,
        sidebarSlot,
      ) : null}
      <section className="relative flex min-w-0 flex-1 flex-col" aria-label={`Files on ${computer.name}`}>
        {variant === "panel" && rootPath === undefined ? pathRow : null}
        {variant === "panel" && subfolder ? (
          <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2" style={{ borderColor: "var(--studio-border-default)" }}>
            <IconButton icon={ArrowUp} label="Up one folder" onClick={() => go({ computerId: computer.id, path: parentFilePath(location.path) })} />
            <span className="truncate" title={subfolder}>{subfolder}</span>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1">
          <DesktopContextMenu items={menuItems} label="Files" zIndex={1000}>
          <div
            className="flex min-w-0 flex-1 flex-col"
            data-files-menu-target
            onContextMenuCapture={(event) => {
              // The menu acts on what was right-clicked: select it first, or clear for the folder background.
              const target = (event.target as HTMLElement).closest<HTMLElement>("[data-file-row],[data-file-tile]");
              const name = target?.dataset.fileRow ?? target?.dataset.fileTile ?? null;
              if (!name) setSelection(EMPTY_SELECTION);
              else if (!visibleSelection.selected.includes(name)) setSelection(applySelectionGesture(visibleSelection, order, { kind: "click", name }));
            }}
          >
            {collection?.kind === "trash" && !searchQuery ? (
              <FilesTrashView computer={computer} onRestored={() => setReloadKey((key) => key + 1)} />
            ) : collection && collection.kind !== "trash" && !searchQuery ? (
              <FilesCollectionView
                computer={computer}
                collection={collection}
                revision={collectionRevision}
                onOpen={(folder, name) => {
                  go({ computerId: computer.id, path: folder });
                  setSelection({ selected: [name], anchor: name, focus: name });
                }}
              />
            ) : searchQuery ? (
              <SearchAllResults
                computers={computers}
                query={searchQuery}
                content={searchContent}
                onOpen={(target, folder, name, type) => {
                  setSearchInput("");
                  setSearchQuery("");
                  go({ computerId: target.id, path: type === "directory" ? (folder ? `${folder}/${name}` : name) : folder });
                  if (type === "file") setSelection({ selected: [name], anchor: name, focus: name });
                }}
              />
            ) : computer.provider === null && computer.kind === "this_mac" ? (
              // This computer reads through its local gateway; when that isn't running, say so (never show another computer).
              <FilesState icon={<Server size={28} />} headline="This computer isn't running" body="Start This computer to browse its files here."
                action={onStartComputer ? <Button tone="studio" variant="outline" size="sm" onClick={() => onStartComputer(computer)}>Start This computer</Button> : undefined} />
            ) : computer.provider === null && computer.kind === "cloud" ? (
              <FilesState icon={<Server size={28} />} headline="Switch to this computer to browse its files" body={`Files can read ${computer.name} while it is your active computer.`} />
            ) : computer.provider === null ? (
              <FilesState icon={<Server size={28} />} headline="Files aren't available on this computer yet" body={`${computer.name} is connected over SSH only. Its files will appear here once Matrix can read them.`} />
            ) : mode === "columns" && effectiveListing.status !== "error" ? (
              <FilesColumnView
                computer={computer}
                folder={location.path}
                selectedFile={selectedEntry && selectedEntry.type === "file" ? selectedEntry : null}
                renaming={actions.renaming ? {
                  name: actions.renaming.name,
                  commit: (next) => actions.commitRename(actions.renaming!.name, next),
                  cancel: actions.cancelRename,
                } : null}
                onNavigate={(path) => go({ computerId: computer.id, path })}
                onSelectFile={(entry, columnFolder) => {
                  // A file in an earlier column opens that column's folder, then selects the file there.
                  if (columnFolder !== location.path) go({ computerId: computer.id, path: columnFolder });
                  setSelection({ selected: [entry.name], anchor: entry.name, focus: entry.name });
                }}
              />
            ) : (
              <ListingBody
                listing={effectiveListing}
                computer={computer}
                selection={visibleSelection}
                onSelection={setSelection}
                onOpen={open}
                onRetry={() => setReloadKey((key) => key + 1)}
                onReconnect={onReconnect}
                mode={mode}
                folder={location.path}
                tagsByName={folderTags}
                renaming={actions.renaming ? {
                  name: actions.renaming.name,
                  commit: (next) => actions.commitRename(actions.renaming!.name, next),
                  cancel: actions.cancelRename,
                } : null}
              />
            )}
          </div>
          </DesktopContextMenu>
          {previewOpen && variant === "window" && selectedEntry && mode !== "gallery" && mode !== "columns" ? (
            <FilesPreviewPane
              computer={computer}
              path={joinFilePath(location.path, selectedEntry.name)}
              entry={selectedEntry}
              onOpen={() => open(selectedEntry)}
              onAskAgent={onAskAgent ? () => onAskAgent(computer, [joinFilePath(location.path, selectedEntry.name)]) : undefined}
              onOpenTerminal={onOpenTerminal
                ? () => onOpenTerminal(computer, selectedEntry.type === "directory" ? joinFilePath(location.path, selectedEntry.name) : location.path)
                : undefined}
            />
          ) : null}
        </div>
        <DesktopUndoToast pending={actions.trashUndo ? { id: 0, message: actions.trashUndo.message, undo: actions.trashUndo.undo } : null} onDismiss={actions.dismissTrashUndo} />
        {actions.notice ? (
          <div role="status" className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border px-3 py-1.5 text-[12px] shadow" style={{ background: "var(--bg-surface, #fff)", borderColor: "var(--border-subtle, rgba(0,0,0,.1))" }}>
            {actions.notice}
            <button type="button" aria-label="Dismiss" onClick={actions.dismissNotice}>×</button>
          </div>
        ) : null}
        {transfer.state ? (
          <TransferPanel
            from={transfer.state.from.name}
            to={transfer.state.to.name}
            move={transfer.state.move}
            progress={transfer.state.progress}
            result={transfer.state.result}
            onCancel={transfer.cancel}
            onDismiss={transfer.dismiss}
          />
        ) : null}
        <BatchRenameDialog names={actions.batchRenaming} onApply={actions.applyBatchRename} onClose={actions.closeBatchRename} />
        {transfer.state?.question ? <ConflictDialog question={transfer.state.question} destName={transfer.state.to.name} onAnswer={transfer.answer} /> : null}
        {quickLook && focusedEntry ? <FilesQuickLook computer={computer} folder={location.path} entry={focusedEntry} onClose={() => setQuickLook(false)} /> : null}
      </section>
      </div>
    </div>
    </FilesListStyleContext.Provider>
  );
}

/** An offline computer is never asked; its last good listing shows dimmed (F-13). */
function listingForOffline(computerId: string, path: string): FilesListingState {
  return { status: "error", code: "offline", cached: cachedFilesListing(computerId, path) };
}
