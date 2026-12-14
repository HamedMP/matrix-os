import type { FileEntry } from "@mos/contracts";
import { ResizeHandle } from "@mos/ui/components/resize-handle";
import { useRef, useState } from "react";

import { ColumnView } from "./column-view";
import { EntriesView, rowId } from "./entries-view";
import { FileQuickLook } from "./file-quick-look";
import { gridColumns, useFolderKeys } from "./folder-keys";
import { kindLabel } from "./format";
import { LoadingState } from "./loading";
import { PreviewPane } from "./preview-pane";
import { FileProblem } from "./problem";
import { moveSelection } from "./selection";
import { filterEntries, nextSort, sortEntries } from "./sort";
import { useDelayed, useFileQuery, useFiles } from "./use-files";
import {
  previewWidthLimits,
  rememberedSelection,
  rememberSelection,
  setPreviewWidth,
  setSort,
  useFilesPrefs,
} from "./view-state";

const reveal = (path: string) => document.getElementById(rowId(path))?.scrollIntoView({ block: "nearest" });

type FolderViewProps = {
  readonly folder: FileEntry;
  readonly query: string;
  readonly onNavigate: (path: string) => void;
  readonly onOpenFile?: (entry: FileEntry) => void;
  readonly onUp: () => void;
};

export const FolderView = ({ folder, query, onNavigate, onOpenFile, onUp }: FolderViewProps) => {
  const files = useFiles();
  const prefs = useFilesPrefs();
  const listing = useFileQuery(`list:${folder.path}`, () => files.list({ path: folder.path }));
  const slow = useDelayed(listing.result === undefined, 200);
  const [selectedPath, setSelectedPath] = useState(() => rememberedSelection(folder.path));
  const [look, setLook] = useState<{ readonly entry: FileEntry | null; readonly open: boolean }>({
    entry: null,
    open: false,
  });
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const all = listing.result?.ok ? listing.result.value.entries : [];
  const entries = sortEntries(filterEntries(all, query), prefs.sort, kindLabel);
  const selectedIndex = entries.findIndex((entry) => entry.path === selectedPath);
  const selected = entries[selectedIndex];
  const columns = prefs.view === "columns";

  const attach = (node: HTMLDivElement | null) => {
    content.current = node;
    if (node === null || document.activeElement instanceof HTMLInputElement) return;
    node.focus({ preventScroll: true });
    if (selectedPath) reveal(selectedPath);
  };

  const select = (entry: FileEntry | undefined) => {
    const path = entry?.path ?? null;
    setSelectedPath(path);
    if (path) requestAnimationFrame(() => reveal(path));
    rememberSelection(folder.path, path);
    if (look.open && entry?.kind === "file") setLook({ entry, open: true });
  };
  const open = (entry: FileEntry) => {
    if (entry.kind === "symlink") return;
    setLook((current) => ({ ...current, open: false }));
    if (entry.kind === "file" && onOpenFile) onOpenFile(entry);
    else onNavigate(entry.path);
  };
  const quickLook = (entry: FileEntry) => {
    if (entry.kind === "file") setLook((current) => ({ entry, open: !current.open || current.entry !== entry }));
  };
  const countColumns = () => (prefs.view === "icons" ? gridColumns(content.current) : 1);
  const onKeyDown = useFolderKeys({ entries, selectedIndex, columns: countColumns, select, open, quickLook, up: onUp });

  if (listing.result === undefined) return slow ? <LoadingState /> : null;
  if (!listing.result.ok) return <FileProblem code={listing.result.error} subject="folder" onRetry={listing.reload} />;

  const total = listing.result.value.total;
  const width = paneWidth ?? prefs.previewWidth;

  return (
    <div className="@container/folder flex min-h-0 flex-1">
      {columns ? (
        <ColumnView
          folder={folder}
          entries={entries}
          opensInTab={onOpenFile !== undefined}
          onOpen={open}
          onQuickLook={quickLook}
          onUp={onUp}
        />
      ) : (
        <EntriesView
          ref={attach}
          layout={prefs.view === "icons" ? "icons" : "list"}
          label={`Files in ${folder.name}`}
          entries={entries}
          query={query}
          selectedPath={selectedPath}
          sort={prefs.sort}
          onSort={(key) => setSort(nextSort(prefs.sort, key))}
          onSelect={select}
          onOpen={open}
          onKeyDown={onKeyDown}
        />
      )}
      {prefs.preview && !columns ? (
        <div className="relative hidden shrink-0 @2xl/folder:flex" style={{ width }}>
          <div className="absolute inset-y-0 -left-1 z-10 flex">
            <ResizeHandle
              label="Resize preview"
              value={-width}
              min={-previewWidthLimits.max}
              max={-previewWidthLimits.min}
              onPreview={(next) => setPaneWidth(-next)}
              onCommit={(next) => {
                setPaneWidth(null);
                setPreviewWidth(-next);
              }}
              onReset={() => setPreviewWidth(previewWidthLimits.initial)}
            />
          </div>
          <PreviewPane
            key={selected?.path ?? folder.path}
            subject={selected ?? folder}
            {...(selected ? {} : { summary: `${total} ${total === 1 ? "item" : "items"} · This folder` })}
            opensInTab={onOpenFile !== undefined}
            onOpen={open}
          />
        </div>
      ) : null}
      <FileQuickLook
        entry={look.entry}
        open={look.open}
        opensInTab={onOpenFile !== undefined}
        onClose={() => setLook((current) => ({ ...current, open: false }))}
        onOpen={open}
        {...(columns
          ? {}
          : {
              onMove: (key: string) => {
                const moved = moveSelection(key, selectedIndex, { count: entries.length, columns: countColumns() });
                if (moved !== undefined) select(entries[moved]);
              },
            })}
      />
    </div>
  );
};
