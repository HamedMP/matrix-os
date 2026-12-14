import type { FileEntry } from "@mos/contracts";
import { FileCard, FileGallery } from "@mos/ui/components/file-gallery";
import type { DragEvent, KeyboardEvent, Ref } from "react";

import { isGrouped, Sections } from "./arrange";
import { FilePreview } from "./content";
import { rowId } from "./entries-view";
import { EntryIcon, kindLabel } from "./format";
import type { EntryGroup } from "./group";
import { useInView } from "./use-in-view";

const IconWell = ({ entry }: { readonly entry: FileEntry }) => (
  <div className="grid h-28 w-full place-items-center rounded-md bg-muted [&_svg]:size-14">
    <EntryIcon entry={entry} large />
  </div>
);

const Preview = ({ entry }: { readonly entry: FileEntry }) => {
  const { ref, seen } = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className="flex min-w-0 flex-col">
      {seen && entry.kind === "file" ? <FilePreview entry={entry} variant="pane" /> : <IconWell entry={entry} />}
    </div>
  );
};

type DragHandlers = {
  readonly [K in "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop"]: (event: DragEvent<HTMLElement>) => void;
};

type GalleryViewProps = {
  readonly label: string;
  readonly entries: readonly FileEntry[];
  readonly groups: readonly EntryGroup[];
  readonly selectedPath: string | null;
  readonly dropTarget: string | null;
  readonly dragHandlers: DragHandlers;
  readonly onSelect: (entry: FileEntry) => void;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly ref: Ref<HTMLDivElement>;
};

export const GalleryView = (props: GalleryViewProps) => {
  const { label, entries, groups, selectedPath, dropTarget, dragHandlers, onSelect, onOpen, onKeyDown, ref } = props;
  const selected = entries.find((entry) => entry.path === selectedPath);
  return (
    <FileGallery
      ref={ref}
      label={label}
      tabIndex={0}
      data-files-focus=""
      onKeyDown={onKeyDown}
      {...dragHandlers}
      {...(selected ? { "aria-activedescendant": rowId(selected.path) } : {})}
      grouped={isGrouped(groups)}
    >
      <Sections
        groups={groups}
        layout="cards"
        render={(entry) => (
          <FileCard
            key={entry.path}
            id={rowId(entry.path)}
            path={entry.path}
            kind={kindLabel(entry)}
            name={entry.name}
            selected={entry.path === selectedPath}
            draggable
            dropTarget={dropTarget === entry.path}
            onSelect={() => onSelect(entry)}
            onOpen={() => onOpen(entry)}
          >
            <Preview entry={entry} />
          </FileCard>
        )}
      />
    </FileGallery>
  );
};
