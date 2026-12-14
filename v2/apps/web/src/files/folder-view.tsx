import type { FileEntry } from "@mos/contracts";
import { FileContextMenu } from "@mos/ui/components/file-context-menu";
import { useRef, useState } from "react";

import { useArrangement } from "./arrange";
import { ColumnView } from "./column-view";
import { EntriesView, rowId } from "./entries-view";
import { FileQuickLook } from "./file-quick-look";
import { gridColumns, useFolderKeys } from "./folder-keys";
import { kindLabel } from "./format";
import { GalleryView } from "./gallery-view";
import { flatten, groupEntries } from "./group";
import { LoadingState } from "./loading";
import { FileProblem } from "./problem";
import { knownEntry } from "./query-cache";
import { moveSelection } from "./selection";
import { filterEntries, nextSort } from "./sort";
import { useDelayed, useListing } from "./use-files";
import { useFolderActions } from "./use-folder-actions";
import { layoutFor, rememberedSelection, rememberSelection, setSort, useFilesPrefs } from "./view-state";

const reveal = (path: string) => document.getElementById(rowId(path))?.scrollIntoView({ block: "nearest" });

type FolderViewProps = {
  readonly folder: FileEntry;
  readonly query: string;
  readonly onNavigate: (path: string) => void;
  readonly onOpenFile: (entry: FileEntry) => void;
  readonly onOpenInTab?: (entry: FileEntry) => void;
  readonly onSelected: (entry: FileEntry | undefined) => void;
  readonly onUp: () => void;
};

type Look = { readonly entry: FileEntry | null; readonly open: boolean };

export const FolderView = (props: FolderViewProps) => {
  const { folder, query, onNavigate, onOpenFile, onOpenInTab, onSelected, onUp } = props;
  const prefs = useFilesPrefs();
  const listing = useListing(folder.path, prefs.hidden);
  const slow = useDelayed(listing.result === undefined, 300);
  const [selectedPath, setSelectedPath] = useState(() => rememberedSelection(folder.path));
  const [look, setLook] = useState<Look>({ entry: null, open: false });
  const content = useRef<HTMLDivElement>(null);
  const all = listing.result?.ok ? listing.result.value.entries : [];
  const arrangement = useArrangement(folder.path);
  const groups = groupEntries(filterEntries(all, query), arrangement.sort, arrangement.group, kindLabel);
  const entries = flatten(groups);
  const selectedIndex = entries.findIndex((entry) => entry.path === selectedPath);
  const view = layoutFor(prefs, folder.path);
  const selected =
    entries[selectedIndex] ?? (view === "columns" && selectedPath ? knownEntry(selectedPath) : undefined);

  const attach = (node: HTMLDivElement | null) => {
    content.current = node;
    if (node === null || document.activeElement instanceof HTMLInputElement) return;
    if (node.contains(document.activeElement)) return;
    node.focus({ preventScroll: true });
    if (selectedPath) reveal(selectedPath);
  };

  const select = (entry: FileEntry | undefined) => {
    const path = entry?.path ?? null;
    setSelectedPath(path);
    if (path) requestAnimationFrame(() => reveal(path));
    rememberSelection(folder.path, path);
    onSelected(entry);
    if (look.open && entry?.kind === "file") setLook({ entry, open: true });
  };
  const open = (entry: FileEntry) => {
    if (entry.kind === "symlink") return;
    setLook((current) => ({ ...current, open: false }));
    if (entry.kind === "file") onOpenFile(entry);
    else onNavigate(entry.path);
  };
  const quickLook = (entry: FileEntry) => {
    if (entry.kind === "file") setLook((current) => ({ entry, open: !current.open || current.entry !== entry }));
  };
  const actions = useFolderActions({
    folder,
    selected,
    select,
    open,
    ...(onOpenInTab ? { openInTab: onOpenInTab } : {}),
    quickLook,
  });
  const countColumns = () => (view === "icons" || view === "gallery" ? gridColumns(content.current) : 1);
  const onKeyDown = useFolderKeys({
    entries,
    selectedIndex,
    columns: countColumns,
    select,
    open,
    quickLook,
    rename: actions.startRename,
    up: onUp,
  });

  if (listing.result === undefined) return slow ? <LoadingState /> : <div className="flex-1" />;
  if (!listing.result.ok) return <FileProblem code={listing.result.error} subject="folder" onRetry={listing.reload} />;

  const label = `Files in ${folder.name}`;
  const shared = {
    entries,
    groups,
    selectedPath,
    dropTarget: actions.drop.target,
    dragHandlers: actions.drop.handlers,
    onSelect: select,
    onOpen: open,
    onKeyDown,
  };

  return (
    <div className="@container/folder flex min-h-0 min-w-0 flex-1" onKeyDown={actions.onKeyDown}>
      <FileContextMenu groups={actions.menu.groups} onTarget={actions.menu.onTarget}>
        {view === "columns" ? (
          <ColumnView
            folder={folder}
            groups={groups}
            arrangement={arrangement}
            onOpen={open}
            onQuickLook={quickLook}
            onRename={actions.startRename}
            onUp={onUp}
            onSelected={(entry) => {
              setSelectedPath(entry?.path ?? null);
              onSelected(entry);
            }}
            editorFor={actions.editorFor}
            dropTarget={actions.drop.target}
            dragHandlers={actions.drop.handlers}
          />
        ) : view === "gallery" ? (
          <GalleryView ref={attach} label={label} {...shared} />
        ) : (
          <EntriesView
            ref={attach}
            layout={view}
            label={label}
            query={query}
            sort={arrangement.sort}
            onSort={(key) => setSort(folder.path, nextSort(arrangement.sort, key))}
            editorFor={actions.editorFor}
            {...shared}
          />
        )}
      </FileContextMenu>
      <FileQuickLook
        entry={look.entry}
        open={look.open}
        onClose={() => setLook((current) => ({ ...current, open: false }))}
        onOpen={open}
        {...(view === "columns"
          ? {}
          : {
              onMove: (key: string) => {
                const moved = moveSelection(key, selectedIndex, { count: entries.length, columns: countColumns() });
                if (moved !== undefined) select(entries[moved]);
              },
            })}
      />
      {actions.dialog}
    </div>
  );
};
