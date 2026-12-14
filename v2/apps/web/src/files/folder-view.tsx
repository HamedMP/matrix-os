import type { FileEntry } from "@mos/contracts";
import { FileList, FileRow } from "@mos/ui/components/file-list";
import { StateMessage } from "@mos/ui/components/state-message";
import { FolderOpen } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { EntryIcon, formatModified, formatSize, kindLabel } from "./format";
import { LoadingState } from "./loading";
import { PreviewPane } from "./preview-pane";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";

type FolderViewProps = {
  readonly folder: FileEntry;
  readonly onOpen: (path: string) => void;
  readonly onUp: () => void;
};

const rowId = (path: string) => `file-${encodeURIComponent(path).replace(/%/g, "_")}`;

export const FolderView = ({ folder, onOpen, onUp }: FolderViewProps) => {
  const files = useFiles();
  const listing = useFileQuery(`list:${folder.path}`, () => files.list({ path: folder.path }));
  const slow = useDelayed(listing.result === undefined, 200);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const entries = listing.result?.ok ? listing.result.value.entries : [];
  const selectedIndex = entries.findIndex((entry) => entry.path === selectedPath);
  const selected = entries[selectedIndex];

  useEffect(() => {
    if (listing.result?.ok) list.current?.focus({ preventScroll: true });
  }, [listing.result]);

  useEffect(() => {
    if (selected) document.getElementById(rowId(selected.path))?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (listing.result === undefined) return slow ? <LoadingState /> : null;
  if (!listing.result.ok) {
    return <FileProblem code={listing.result.error} subject="folder" onRetry={listing.reload} />;
  }

  const open = (entry: FileEntry) => {
    if (entry.kind !== "symlink") onOpen(entry.path);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = event.metaKey || event.ctrlKey;
    const move = (index: number) => {
      const next = entries[Math.max(0, Math.min(entries.length - 1, index))];
      if (next) setSelectedPath(next.path);
    };
    if (event.key === "ArrowDown" && !command) move(selectedIndex + 1);
    else if (event.key === "ArrowUp" && !command) move(selectedIndex === -1 ? entries.length - 1 : selectedIndex - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(entries.length - 1);
    else if ((event.key === "Enter" || (command && event.key === "ArrowDown")) && selected) open(selected);
    else if (event.key === "Backspace" || (command && event.key === "ArrowUp")) onUp();
    else if (event.key === "Escape" && selected) setSelectedPath(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="@container/folder flex min-h-0 flex-1">
      {entries.length === 0 ? (
        <div
          tabIndex={-1}
          autoFocus
          onKeyDown={onKeyDown}
          className="grid min-w-0 flex-1 place-items-center outline-none"
        >
          <StateMessage
            icon={<FolderOpen />}
            title="This folder is empty"
            body="Files you add to this folder show up here."
          />
        </div>
      ) : (
        <FileList
          ref={list}
          label={`Files in ${folder.name}`}
          tabIndex={0}
          {...(selected ? { "aria-activedescendant": rowId(selected.path) } : {})}
          onKeyDown={onKeyDown}
        >
          {entries.map((entry) => (
            <FileRow
              key={entry.path}
              id={rowId(entry.path)}
              icon={<EntryIcon entry={entry} />}
              name={entry.name}
              kind={kindLabel(entry)}
              size={formatSize(entry)}
              modified={formatModified(entry.modifiedAt)}
              selected={entry.path === selectedPath}
              dimmed={entry.kind === "symlink"}
              onSelect={() => setSelectedPath(entry.path)}
              onOpen={() => open(entry)}
            />
          ))}
        </FileList>
      )}
      <PreviewPane folder={folder} entries={listing.result.value} selected={selected} onOpen={open} />
    </div>
  );
};
