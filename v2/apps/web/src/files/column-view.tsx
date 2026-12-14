import type { FileEntry } from "@mos/contracts";
import { FileColumn, FileColumnRow, FileColumns } from "@mos/ui/components/file-columns";
import { LoaderCircle } from "lucide-react";
import { useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";

import { Sections } from "./arrange";
import { rowId } from "./entries-view";
import { useFolderKeys } from "./folder-keys";
import { EntryIcon, kindLabel } from "./format";
import { flatten, groupEntries, type EntryGroup } from "./group";
import { PreviewPane } from "./preview-pane";
import { useListing } from "./use-files";
import { useFilesPrefs, type Arrangement } from "./view-state";

type DragHandlers = {
  readonly [K in "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop"]: (event: DragEvent<HTMLElement>) => void;
};

type Actions = {
  readonly arrangement: Arrangement;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onQuickLook: (entry: FileEntry) => void;
  readonly onRename: (entry: FileEntry) => void;
  readonly onUp: () => void;
  readonly editorFor: (entry: FileEntry, layout: "row") => ReactNode;
  readonly dropTarget: string | null;
  readonly dragHandlers: DragHandlers;
};

type ColumnProps = Actions & {
  readonly index: number;
  readonly folderPath: string;
  readonly label: string;
  readonly groups: readonly EntryGroup[];
  readonly selectedPath: string | undefined;
  readonly onSelect: (index: number, entry: FileEntry | undefined) => void;
};

const focusColumn = (from: Element, index: number) => {
  const target = from.closest("[data-files-columns]")?.querySelector(`[data-column="${index}"]`);
  if (target instanceof HTMLElement) target.focus();
};

const Column = ({ index, folderPath, label, groups, selectedPath, onSelect, ...actions }: ColumnProps) => {
  const entries = flatten(groups);
  const selectedIndex = entries.findIndex((entry) => entry.path === selectedPath);
  const keys = useFolderKeys({
    entries,
    selectedIndex,
    columns: () => 1,
    select: (entry) => onSelect(index, entry),
    open: actions.onOpen,
    quickLook: actions.onQuickLook,
    rename: actions.onRename,
    up: actions.onUp,
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const selected = entries[selectedIndex];
    if (event.key === "ArrowRight" && selected?.kind === "folder") {
      event.preventDefault();
      focusColumn(event.currentTarget, index + 1);
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      onSelect(index, undefined);
      focusColumn(event.currentTarget, index - 1);
    } else keys(event);
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const first = entries[0];
    if (selectedIndex === -1 && first && index > 0) onSelect(index, first);
  };
  return (
    <FileColumn
      label={label}
      tabIndex={0}
      data-column={index}
      data-drop-folder={folderPath}
      {...actions.dragHandlers}
      {...(index === 0 ? { "data-files-focus": "" } : {})}
      {...(selectedIndex === -1 ? {} : { "aria-activedescendant": rowId(`${index}:${selectedPath}`) })}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      <Sections
        groups={groups}
        layout="rows"
        render={(entry) => (
          <FileColumnRow
            key={entry.path}
            id={rowId(`${index}:${entry.path}`)}
            path={entry.path}
            icon={<EntryIcon entry={entry} />}
            editor={actions.editorFor(entry, "row")}
            draggable
            dropTarget={actions.dropTarget === entry.path}
            name={entry.name}
            folder={entry.kind === "folder"}
            selected={entry.path === selectedPath}
            dimmed={entry.kind === "symlink"}
            onSelect={() => onSelect(index, entry)}
            onOpen={() => actions.onOpen(entry)}
          />
        )}
      />
    </FileColumn>
  );
};

const FolderColumn = (props: Omit<ColumnProps, "groups" | "label" | "folderPath"> & { readonly folder: FileEntry }) => {
  const prefs = useFilesPrefs();
  const listing = useListing(props.folder.path, prefs.hidden);
  if (!listing.result?.ok) {
    return (
      <div className="grid w-55 shrink-0 place-items-center border-r border-border text-small text-muted-foreground">
        {listing.result === undefined ? (
          <LoaderCircle aria-label="Loading" className="size-4 animate-spin motion-reduce:animate-none" />
        ) : (
          "Couldn't open this folder"
        )}
      </div>
    );
  }
  const { sort, group } = props.arrangement;
  const groups = groupEntries(listing.result.value.entries, sort, group, kindLabel);
  return <Column {...props} folderPath={props.folder.path} label={props.folder.name} groups={groups} />;
};

type ColumnViewProps = Actions & {
  readonly folder: FileEntry;
  readonly groups: readonly EntryGroup[];
  readonly onSelected: (entry: FileEntry | undefined) => void;
};

export const ColumnView = ({ folder, groups, onSelected, ...actions }: ColumnViewProps) => {
  const [chain, setChain] = useState<readonly FileEntry[]>([]);
  const strip = useRef<HTMLDivElement>(null);
  const last = chain.at(-1);

  const onSelect = (index: number, entry: FileEntry | undefined) => {
    setChain((current) => [...current.slice(0, index), ...(entry ? [entry] : [])]);
    onSelected(entry ?? chain[index - 1]);
    requestAnimationFrame(() => {
      const group = strip.current?.querySelector("[role=group]");
      group?.lastElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (entry) document.getElementById(rowId(`${index}:${entry.path}`))?.scrollIntoView({ block: "nearest" });
    });
  };
  const shared = { ...actions, onSelect };

  return (
    <div ref={strip} data-files-columns="" className="flex min-h-0 min-w-0 flex-1">
      <FileColumns label={`Columns from ${folder.name}`}>
        <Column
          {...shared}
          index={0}
          folderPath={folder.path}
          label={folder.name}
          groups={groups}
          selectedPath={chain[0]?.path}
        />
        {chain.map((entry, index) =>
          entry.kind === "folder" ? (
            <FolderColumn
              key={entry.path}
              {...shared}
              index={index + 1}
              folder={entry}
              selectedPath={chain[index + 1]?.path}
            />
          ) : null,
        )}
        {last && last.kind !== "folder" ? (
          <div className="flex min-w-70 flex-1">
            <PreviewPane key={last.path} subject={last} onOpen={actions.onOpen} fill />
          </div>
        ) : null}
      </FileColumns>
    </div>
  );
};
