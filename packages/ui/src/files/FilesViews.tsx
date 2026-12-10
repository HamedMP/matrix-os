"use client";

import { ChevronRight, File as FileGlyph, Folder, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import { fileKindLabel, filePathCrumbs, formatFileSize, joinFilePath } from "./file-presentation";
import type { FilesComputer } from "./files-provider";
import { FilePreviewBody } from "./FilePreviewBody";
import { applySelectionGesture, type FileSelection } from "./selection-model";
import { useFilesListing } from "./use-files-listing";
import { RenameInput, type FileRenameState } from "./RenameInput";
import { IconButton } from "../studio/primitives/IconButton";

export const ICON_VIEW_LIMIT = 2_000;
export const GALLERY_VIEW_LIMIT = 500;
export const COLUMN_VIEW_LIMIT = 2_000;

function LimitNotice({ shown, total }: { shown: number; total: number }) {
  if (total <= shown) return null;
  return <p role="status" className="px-2 py-1 text-[12px] opacity-60">Showing the first {shown.toLocaleString("en-US")} of {total.toLocaleString("en-US")} items. Switch to the list to see all.</p>;
}

function EntryGlyph({ entry, size }: { entry: FileEntry; size: number }) {
  return entry.type === "directory"
    ? <Folder size={size} aria-hidden="true" style={{ color: "var(--accent, #3b82f6)" }} />
    : <FileGlyph size={size} aria-hidden="true" className="opacity-60" />;
}

interface ViewProps {
  entries: FileEntry[];
  selection: FileSelection;
  onSelection: (next: FileSelection) => void;
  onOpen: (entry: FileEntry) => void;
  /** Inline rename for one entry of this folder (Rename, New folder). */
  renaming?: FileRenameState | null;
}

/** F-4 icon view (36.3). */
export function FilesIconView({ entries, selection, onSelection, onOpen, renaming }: ViewProps) {
  const order = entries.map((entry) => entry.name);
  const shown = entries.slice(0, ICON_VIEW_LIMIT);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3" data-files-view="icons">
      <div role="listbox" aria-label="Files" aria-multiselectable="true" data-files-icon-grid="" className="grid gap-2" style={{ gridTemplateColumns: "var(--files-icon-columns, repeat(auto-fill, minmax(96px, 1fr)))" }}>
        {shown.map((entry) => {
          const selected = selection.selected.includes(entry.name);
          return (
            <button
              key={entry.name}
              type="button"
              role="option"
              aria-selected={selected}
              data-file-tile={entry.name}
              className="flex flex-col items-center gap-1 rounded-lg p-2 text-[12px] outline-none focus-visible:ring-2"
              style={{ background: selected ? "var(--files-tile-selected-bg, var(--bg-selected, rgba(0,0,0,.08)))" : undefined }}
              onClick={(event) => onSelection(applySelectionGesture(selection, order, { kind: "click", name: entry.name, toggle: event.metaKey || event.ctrlKey, range: event.shiftKey }))}
              onDoubleClick={() => onOpen(entry)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onOpen(entry); } }}
            >
              <span data-file-thumb="" className="flex items-center justify-center"><EntryGlyph entry={entry} size={40} /></span>
              {renaming?.name === entry.name
                ? <RenameInput name={entry.name} commit={renaming.commit} cancel={renaming.cancel} />
                : <span data-file-tile-name="" className="line-clamp-2 max-w-full break-all text-center">{entry.name}</span>}
            </button>
          );
        })}
      </div>
      <LimitNotice shown={shown.length} total={entries.length} />
    </div>
  );
}

/** F-4 gallery view: the selected file large, with a strip of the folder below. */
export function FilesGalleryView({ entries, selection, onSelection, onOpen, renaming, computer, folder }: ViewProps & { computer: FilesComputer; folder: string }) {
  const order = entries.map((entry) => entry.name);
  const focused = entries.find((entry) => entry.name === selection.focus) ?? entries.find((entry) => entry.type === "file") ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-files-view="gallery">
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        {focused && focused.type === "file"
          ? <div className="w-full max-w-[720px]"><FilePreviewBody provider={computer.provider} path={joinFilePath(folder, focused.name)} name={focused.name} large /></div>
          : <p className="text-[13px] opacity-60">Select a file to preview it.</p>}
      </div>
      <div role="listbox" aria-label="Files" className="flex shrink-0 gap-2 overflow-x-auto border-t p-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
        {entries.slice(0, GALLERY_VIEW_LIMIT).map((entry) => (
          <button
            key={entry.name}
            type="button"
            role="option"
            data-file-tile={entry.name}
            aria-selected={selection.selected.includes(entry.name)}
            className="flex w-[84px] shrink-0 flex-col items-center gap-1 rounded-md p-1 text-[11px]"
            style={{ background: selection.selected.includes(entry.name) ? "var(--bg-selected, rgba(0,0,0,.08))" : undefined }}
            onClick={() => onSelection(applySelectionGesture(selection, order, { kind: "click", name: entry.name }))}
            onDoubleClick={() => onOpen(entry)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onOpen(entry); } }}
          >
            <EntryGlyph entry={entry} size={28} />
            {renaming?.name === entry.name
              ? <RenameInput name={entry.name} commit={renaming.commit} cancel={renaming.cancel} />
              : <span className="max-w-full truncate">{entry.name}</span>}
          </button>
        ))}
      </div>
      <LimitNotice shown={Math.min(entries.length, GALLERY_VIEW_LIMIT)} total={entries.length} />
    </div>
  );
}

function Column({ computer, path, activeChild, current, renaming, onNavigate, onOpenFile }: {
  computer: FilesComputer;
  path: string;
  activeChild: string | null;
  /** The open folder's column: its entries take the file menu and inline rename. */
  current: boolean;
  renaming?: FileRenameState | null;
  onNavigate: (path: string) => void;
  onOpenFile: (entry: FileEntry, path: string) => void;
}) {
  const listing = useFilesListing(computer.id, computer.provider, path);
  const entries = listing.status === "error" ? listing.cached ?? [] : listing.entries;
  return (
    <ul aria-label={path || computer.name} data-files-column="" className="w-[220px] shrink-0 overflow-y-auto border-r py-1" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
      {entries.slice(0, COLUMN_VIEW_LIMIT).map((entry) => (
        <li key={entry.name}>
          <button
            type="button"
            data-column-entry={joinFilePath(path, entry.name)}
            {...(current ? { "data-file-tile": entry.name } : {})}
            data-active={activeChild === entry.name || undefined}
            className="flex h-7 w-full items-center gap-2 px-2 text-left text-[13px]"
            style={{ background: activeChild === entry.name ? "var(--bg-selected, rgba(0,0,0,.08))" : undefined }}
            onClick={() => entry.type === "directory" ? onNavigate(joinFilePath(path, entry.name)) : onOpenFile(entry, path)}
          >
            <EntryGlyph entry={entry} size={14} />
            {current && renaming?.name === entry.name
              ? <RenameInput name={entry.name} commit={renaming.commit} cancel={renaming.cancel} />
              : <span className="min-w-0 flex-1 truncate">{entry.name}</span>}
            {entry.type === "directory" ? <ChevronRight size={12} aria-hidden="true" className="shrink-0 opacity-40" /> : null}
          </button>
        </li>
      ))}
      {entries.length > COLUMN_VIEW_LIMIT ? <li><LimitNotice shown={COLUMN_VIEW_LIMIT} total={entries.length} /></li> : null}
    </ul>
  );
}

/** F-4 column view (36.2): one column per folder on the path, newest on the right. */
export function FilesColumnView({ computer, folder, selectedFile, renaming, onNavigate, onSelectFile }: {
  computer: FilesComputer;
  folder: string;
  selectedFile: FileEntry | null;
  renaming?: FileRenameState | null;
  onNavigate: (path: string) => void;
  /** A file was clicked in the column for `folder` (which may be an earlier column than the open one). */
  onSelectFile: (entry: FileEntry, folder: string) => void;
}) {
  const crumbs = filePathCrumbs(folder);
  const chain = ["", ...crumbs.map((crumb) => crumb.path)];
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
  }, [folder]);
  return (
    <div ref={scrollRef} className="flex min-h-0 flex-1 overflow-x-auto" data-files-view="columns">
      {chain.map((path, index) => (
        <Column
          key={path || "/"}
          computer={computer}
          path={path}
          activeChild={index < crumbs.length ? crumbs[index]!.label : selectedFile?.name ?? null}
          current={path === folder}
          renaming={renaming}
          onNavigate={onNavigate}
          onOpenFile={(entry, columnPath) => onSelectFile(entry, columnPath)}
        />
      ))}
      {selectedFile ? (
        <div data-files-column-preview="" className="w-[300px] shrink-0 p-3">
          <p className="truncate text-[13px] font-semibold">{selectedFile.name}</p>
          <p className="mb-2 text-[12px] opacity-60">{fileKindLabel(selectedFile)} · {formatFileSize(selectedFile.size, selectedFile.type)}</p>
          <FilePreviewBody provider={computer.provider} path={joinFilePath(folder, selectedFile.name)} name={selectedFile.name} />
        </div>
      ) : null}
    </div>
  );
}

/** F-5 Quick Look: Space opens and closes it; the arrow keys move through the folder. */
export function FilesQuickLook({ computer, folder, entry, onClose }: { computer: FilesComputer; folder: string; entry: FileEntry; onClose: () => void }) {
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center p-6" style={{ background: "rgba(0,0,0,.35)" }} data-files-quick-look>
      <div role="dialog" aria-label={`Quick Look: ${entry.name}`} data-quick-look-panel="" className="flex max-h-full w-full max-w-[860px] flex-col overflow-hidden rounded-xl shadow-2xl" style={{ background: "var(--bg-surface, #fff)" }}>
        <div className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}>
          <span data-quick-look-title="" className="min-w-0 truncate text-[13px] font-medium">{entry.name}</span>
          <span data-quick-look-hint="" className="min-w-0 flex-1 truncate text-[12px] opacity-60">{fileKindLabel(entry)} · {formatFileSize(entry.size, entry.type)} · Space to close</span>
          <IconButton icon={X} label="Close Quick Look" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {entry.type === "file"
            ? <FilePreviewBody provider={computer.provider} path={joinFilePath(folder, entry.name)} name={entry.name} large />
            : <p className="text-[13px] opacity-60">{entry.name} is a folder.</p>}
        </div>
      </div>
    </div>
  );
}
