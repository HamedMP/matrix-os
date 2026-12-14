import { viewerFor, type FileEntry } from "@mos/contracts";
import { FileGrid, FileTile } from "@mos/ui/components/file-grid";
import { FileList, FileRow, type FileColumnKey } from "@mos/ui/components/file-list";
import { StateMessage } from "@mos/ui/components/state-message";
import { FolderOpen, SearchX } from "lucide-react";
import type { DragEvent, KeyboardEvent, ReactNode, Ref } from "react";

import { isGrouped, Sections } from "./arrange";
import { EntryIcon, formatModified, formatSize, kindLabel } from "./format";
import type { EntryGroup } from "./group";
import type { Sort } from "./sort";
import { useFileQuery, useFiles } from "./use-files";

export const rowId = (path: string) => `file-${encodeURIComponent(path).replace(/%/g, "_")}`;

const Thumbnail = ({ entry }: { readonly entry: FileEntry }) => {
  const files = useFiles();
  const media = useFileQuery(`thumb:${entry.path}:${entry.modifiedAt}`, () => files.mediaUrl({ path: entry.path }));
  if (!media.result?.ok) return <EntryIcon entry={entry} />;
  return (
    <img
      src={media.result.value.url}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      className="max-h-full max-w-full object-contain"
    />
  );
};

type EntriesViewProps = {
  readonly layout: "list" | "icons";
  readonly label: string;
  readonly entries: readonly FileEntry[];
  readonly groups: readonly EntryGroup[];
  readonly query: string;
  readonly selectedPath: string | null;
  readonly sort: Sort;
  readonly onSort: (key: FileColumnKey) => void;
  readonly onSelect: (entry: FileEntry) => void;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly ref: Ref<HTMLDivElement>;
  readonly editorFor: (entry: FileEntry, layout: "row" | "tile") => ReactNode;
  readonly dropTarget: string | null;
  readonly dragHandlers: { readonly [K in DragHandlerName]: (event: DragEvent<HTMLElement>) => void };
};

type DragHandlerName = "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop";

export const EntriesView = (props: EntriesViewProps) => {
  const { layout, label, entries, groups, query, selectedPath, sort, onSort, onSelect, onOpen, onKeyDown, ref } = props;
  const { editorFor, dropTarget, dragHandlers } = props;
  if (entries.length === 0) {
    const searching = query.trim() !== "";
    return (
      <div
        ref={ref}
        tabIndex={-1}
        data-files-focus=""
        onKeyDown={onKeyDown}
        {...dragHandlers}
        className="grid min-w-0 flex-1 place-items-center outline-none"
      >
        <StateMessage
          icon={searching ? <SearchX /> : <FolderOpen />}
          title={searching ? "No matches in this folder" : "This folder is empty"}
          body={
            searching
              ? `Nothing here has “${query.trim()}” in its name.`
              : "Drop files here, or press ⌘N for a new file and ⇧⌘N for a new folder."
          }
        />
      </div>
    );
  }
  const selected = entries.find((entry) => entry.path === selectedPath);
  const shared = {
    ref,
    label,
    tabIndex: 0,
    "data-files-focus": "",
    onKeyDown,
    ...dragHandlers,
    ...(selected ? { "aria-activedescendant": rowId(selected.path) } : {}),
  };
  if (layout === "icons") {
    return (
      <FileGrid {...shared} grouped={isGrouped(groups)}>
        <Sections
          groups={groups}
          layout="tiles"
          render={(entry) => (
            <FileTile
              key={entry.path}
              id={rowId(entry.path)}
              path={entry.path}
              icon={<EntryIcon entry={entry} large />}
              editor={editorFor(entry, "tile")}
              draggable
              dropTarget={dropTarget === entry.path}
              {...(entry.kind === "file" && viewerFor(entry.mime) === "image"
                ? { thumbnail: <Thumbnail entry={entry} /> }
                : {})}
              name={entry.name}
              selected={entry.path === selectedPath}
              dimmed={entry.kind === "symlink"}
              onSelect={() => onSelect(entry)}
              onOpen={() => onOpen(entry)}
            />
          )}
        />
      </FileGrid>
    );
  }
  return (
    <FileList {...shared} sort={sort} onSort={onSort}>
      <Sections
        groups={groups}
        layout="rows"
        render={(entry) => (
          <FileRow
            key={entry.path}
            id={rowId(entry.path)}
            path={entry.path}
            icon={<EntryIcon entry={entry} />}
            editor={editorFor(entry, "row")}
            draggable
            dropTarget={dropTarget === entry.path}
            name={entry.name}
            kind={kindLabel(entry)}
            size={formatSize(entry)}
            modified={formatModified(entry.modifiedAt)}
            selected={entry.path === selectedPath}
            dimmed={entry.kind === "symlink"}
            onSelect={() => onSelect(entry)}
            onOpen={() => onOpen(entry)}
          />
        )}
      />
    </FileList>
  );
};
