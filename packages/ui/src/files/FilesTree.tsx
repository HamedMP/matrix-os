"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, File as FileGlyph, Folder, ListFilter, RotateCw } from "lucide-react";
import type { FileEntry } from "@matrix-os/contracts";
import { DesktopContextMenu } from "../desktop/DesktopContextMenu";
import { IconButton } from "../studio/primitives/IconButton";
import { Input } from "../Input";
import { errorCopy, GitMarker } from "./FilesExplorer";
import { joinFilePath } from "./file-presentation";
import type { FilesComputer } from "./files-provider";
import { RenameInput } from "./RenameInput";
import { useFileActions } from "./use-file-actions";
import { cachedFilesListing, useFilesListing } from "./use-files-listing";

/** Rows rendered per folder, like the list's virtual window; the rest are counted, not drawn. */
export const FILES_TREE_FOLDER_LIMIT = 500;
/** Folders holding changes open by themselves down to this depth; deeper ones wait for a click. */
const REVEAL_DEPTH = 12;
/** Bounded memory of folders already opened for changes, so a folder the user closes stays closed. */
const REVEALED_LIMIT = 500;

interface TreeState {
  computer: FilesComputer;
  expanded: readonly string[];
  toggle: (path: string, open?: boolean) => void;
  filter: string;
  changedOnly: boolean;
  revealChanged: (paths: readonly string[]) => void;
  reloadKey: number;
  refresh: () => void;
  selected: string | null;
  onOpenFile: (computer: FilesComputer, path: string, entry: FileEntry) => void;
}

const matches = (name: string, filter: string) => name.toLowerCase().includes(filter);
/** A changed file, or a folder the gateway counts changes under. */
const isChanged = (entry: FileEntry) => (entry.type === "directory" ? (entry.changedCount ?? 0) > 0 : Boolean(entry.gitStatus));

/** A row stays visible while filtering when its name matches, or it is an open folder whose loaded contents lead to a match. */
function visibleWithFilter(tree: TreeState, folder: string, entry: FileEntry, seen = 0): boolean {
  if (tree.changedOnly && !isChanged(entry)) return false;
  if (!tree.filter || matches(entry.name, tree.filter)) return true;
  if (entry.type !== "directory" || seen > 32) return false;
  const path = joinFilePath(folder, entry.name);
  if (!tree.expanded.includes(path)) return false;
  return (cachedFilesListing(tree.computer.id, path) ?? []).some((child) => visibleWithFilter(tree, path, child, seen + 1));
}

function TreeRow({ tree, folder, entry, depth, actions }: {
  tree: TreeState;
  folder: string;
  entry: FileEntry;
  depth: number;
  actions: ReturnType<typeof useFileActions>;
}) {
  const path = joinFilePath(folder, entry.name);
  const directory = entry.type === "directory";
  const open = directory && tree.expanded.includes(path);
  const renaming = actions.renaming?.name === entry.name;
  const activate = () => (directory ? tree.toggle(path) : tree.onOpenFile(tree.computer, path, entry));
  return (
    <li role="none">
      <DesktopContextMenu items={actions.menuItems([entry])} label={entry.name} zIndex={1000}>
        <button
          type="button"
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={directory ? open : undefined}
          aria-selected={tree.selected === path}
          aria-label={entry.name}
          data-file-row={depth === 0 ? entry.name : undefined}
          data-tree-path={path}
          className="files-tree-row"
          style={{ paddingLeft: 12 + depth * 14 }}
          onClick={activate}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); activate(); }
            else if (event.key === "ArrowRight" && directory && !open) { event.preventDefault(); tree.toggle(path, true); }
            else if (event.key === "ArrowLeft" && directory && open) { event.preventDefault(); tree.toggle(path, false); }
          }}
        >
          <span className="files-tree-chevron" aria-hidden="true">
            {directory ? (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}
          </span>
          {directory ? <Folder size={14} aria-hidden="true" className="files-tree-icon" /> : <FileGlyph size={14} aria-hidden="true" className="files-tree-icon" />}
          {renaming
            ? <RenameInput name={entry.name} commit={(next) => actions.commitRename(entry.name, next)} cancel={actions.cancelRename} />
            : <span className="files-tree-name">{entry.name}</span>}
          <GitMarker status={entry.gitStatus} />
        </button>
      </DesktopContextMenu>
      {open ? <TreeFolder tree={tree} folder={path} depth={depth + 1} /> : null}
    </li>
  );
}

function TreeNote({ depth, children }: { depth: number; children: ReactNode }) {
  return <li role="none"><p role="status" className="files-tree-note" style={{ paddingLeft: 34 + depth * 14 }}>{children}</p></li>;
}

/** One folder's children. Each folder loads (and caches) its own listing and keeps its own file actions. */
function TreeFolder({ tree, folder, depth }: { tree: TreeState; folder: string; depth: number }) {
  const listing = useFilesListing(tree.computer.id, tree.computer.status === "offline" ? null : tree.computer.provider, folder, tree.reloadKey);
  const entries = listing.status === "error" ? listing.cached ?? [] : listing.entries;
  const actions = useFileActions({
    computer: tree.computer,
    folder,
    existingNames: entries.map((entry) => entry.name),
    host: { onOpenFile: tree.onOpenFile },
    refresh: tree.refresh,
    showVersions: () => {},
    open: (entry) => (entry.type === "directory" ? tree.toggle(joinFilePath(folder, entry.name), true) : tree.onOpenFile(tree.computer, joinFilePath(folder, entry.name), entry)),
  });
  // Figma 3b.6 opens the tree down to the changed files: folders the listing counts changes under open once.
  const changedFolders = listing.status === "ready" && depth < REVEAL_DEPTH
    ? entries.filter((entry) => entry.type === "directory" && isChanged(entry)).map((entry) => joinFilePath(folder, entry.name)).join("\n")
    : "";
  const { revealChanged } = tree;
  useEffect(() => { if (changedFolders) revealChanged(changedFolders.split("\n")); }, [changedFolders, revealChanged]);
  const visible = entries.filter((entry) => visibleWithFilter(tree, folder, entry));
  const shown = visible.slice(0, FILES_TREE_FOLDER_LIMIT);
  const copy = listing.status === "error" ? errorCopy(listing.code, tree.computer) : null;
  return (
    <ul role="group" className="files-tree-group">
      {listing.status === "loading" && entries.length === 0 ? <TreeNote depth={depth}>Loading…</TreeNote> : null}
      {copy && entries.length === 0 ? <TreeNote depth={depth}>{copy.headline}. {copy.body}</TreeNote> : null}
      {shown.map((entry) => <TreeRow key={entry.name} tree={tree} folder={folder} entry={entry} depth={depth} actions={actions} />)}
      {visible.length > shown.length ? <TreeNote depth={depth}>{`${visible.length - shown.length} more in this folder. Open it in Files to see all.`}</TreeNote> : null}
      {listing.status === "ready" && entries.length === 0 && depth > 0 ? <TreeNote depth={depth}>Empty</TreeNote> : null}
      {actions.notice ? <TreeNote depth={depth}>{actions.notice}</TreeNote> : null}
    </ul>
  );
}

/** Up/Down move between visible rows, Left on a child goes to its folder (the rows handle Right/Left on folders). */
function onTreeKeyDown(event: KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (target.getAttribute("role") !== "treeitem") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[role='treeitem']")];
  const index = rows.indexOf(target);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  } else if (event.key === "ArrowLeft" && target.getAttribute("aria-expanded") !== "true") {
    const level = Number(target.getAttribute("aria-level"));
    const parent = rows.slice(0, index).reverse().find((row) => Number(row.getAttribute("aria-level")) === level - 1);
    if (parent) { event.preventDefault(); parent.focus(); }
  }
}

/**
 * Figma 3b.6 "Files · right panel" `3037:2100`: the active project as a tree. Folders open in place, files open
 * on click or Enter, git markers come from the listing, folders holding changes open by themselves, the filter
 * button keeps only changed files, and "Search files" filters the rows already loaded.
 */
export function FilesTree({ computer, root, onOpenFile }: {
  computer: FilesComputer;
  /** The project folder, home-relative. */
  root: string;
  onOpenFile: (computer: FilesComputer, path: string, entry: FileEntry) => void;
}) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const revealed = useRef(new Set<string>());
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const name = root.split("/").filter(Boolean).at(-1) ?? computer.name;
  const tree: TreeState = {
    computer,
    expanded,
    toggle: (path, open) => setExpanded((current) => {
      const isOpen = current.includes(path);
      const next = open ?? !isOpen;
      // Bounded: at most 200 open folders; the oldest closes first.
      return next ? (isOpen ? current : [...current, path].slice(-200)) : current.filter((entry) => entry !== path && !entry.startsWith(`${path}/`));
    }),
    filter: filter.trim().toLowerCase(),
    changedOnly,
    revealChanged: (paths) => {
      const fresh = paths.filter((path) => !revealed.current.has(path));
      if (fresh.length === 0) return;
      for (const path of fresh) {
        if (revealed.current.size >= REVEALED_LIMIT) revealed.current.delete(revealed.current.values().next().value!);
        revealed.current.add(path);
      }
      setExpanded((current) => [...current, ...fresh.filter((path) => !current.includes(path))].slice(-200));
    },
    reloadKey,
    refresh: () => setReloadKey((key) => key + 1),
    selected,
    onOpenFile: (target, path, entry) => { setSelected(path); onOpenFile(target, path, entry); },
  };
  return (
    <section className="files-tree ph-no-capture" data-files-explorer="panel" aria-label={`Files on ${computer.name}`}>
      <header className="files-tree-head">
        <span className="files-tree-root" title={root}>~/{root}</span>
        <IconButton icon={ListFilter} label="Show changed files only" active={changedOnly} aria-pressed={changedOnly} onClick={() => setChangedOnly((on) => !on)} />
        <IconButton icon={RotateCw} label="Refresh files" onClick={tree.refresh} />
      </header>
      <div className="files-tree-filter">
        <Input tone="studio" type="search" aria-label="Search files" placeholder="Search files" value={filter} className="files-tree-filter-input"
          onChange={(event) => setFilter(event.target.value.slice(0, 200))}
          onKeyDown={(event) => { if (event.key === "Escape") setFilter(""); }} />
      </div>
      <ul role="tree" aria-label={`Files in ${name}`} className="files-tree-body" onKeyDown={onTreeKeyDown}>
        <li role="none"><TreeFolder tree={tree} folder={root} depth={0} /></li>
      </ul>
    </section>
  );
}
