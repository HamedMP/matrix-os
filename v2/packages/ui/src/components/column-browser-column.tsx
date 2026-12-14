import { ChevronRight, LoaderCircle } from "lucide-react";
import { useId, useLayoutEffect, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "./button";
import type { BrowserColumn, BrowserFolder } from "./column-browser-data";
import { FileIcon } from "./file-icon";
import { ListRow } from "./list-row";

type Props = {
  readonly path: string;
  readonly column: BrowserColumn;
  readonly folders: readonly BrowserFolder[];
  readonly selected: string | undefined;
  readonly active: boolean;
  readonly filtered: boolean;
  readonly onFocus: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onOpen: (folder: BrowserFolder) => void;
  readonly onChoose: (folder: BrowserFolder) => void;
  readonly editor?: ReactNode;
};

export const ColumnBrowserColumn = ({
  path,
  column,
  folders,
  selected,
  active,
  filtered,
  onFocus,
  onKeyDown,
  onOpen,
  onChoose,
  editor,
}: Props) => {
  const id = useId();
  const selectedIndex = folders.findIndex((folder) => folder.path === selected);
  const activeId = selectedIndex < 0 ? undefined : `${id}-${selectedIndex}`;
  useLayoutEffect(() => {
    if (activeId && active) document.getElementById(activeId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, activeId]);

  return (
    <section className="flex h-full min-w-44 flex-1 basis-44 shrink-0 flex-col border-r border-border p-1 last:border-r-0">
      <div
        role="listbox"
        tabIndex={active ? 0 : -1}
        aria-label={`Folders in ${path}`}
        aria-activedescendant={activeId}
        aria-busy={column.result === undefined}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {folders.map((folder, index) => (
          <ListRow
            key={folder.path}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            title={folder.name}
            aria-selected={folder.path === selected}
            highlighted={folder.path === selected}
            icon={<FileIcon kind="folder" />}
            label={folder.name}
            meta={<ChevronRight className="size-3" aria-hidden="true" />}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onOpen(folder)}
            onDoubleClick={() => onChoose(folder)}
          />
        ))}
        {column.result === undefined ? (
          <p role="status" className="flex items-center gap-1.5 px-2 py-2 text-small text-muted-foreground">
            <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
            Loading folders…
          </p>
        ) : column.result.ok && folders.length === 0 ? (
          <p role="status" className="px-2 py-2 text-small text-muted-foreground">
            {filtered ? "No matching folders." : "No folders here."}
          </p>
        ) : null}
      </div>
      {editor}
      {column.result?.ok ? (
        <>
          {column.result.value.nextCursor !== null ? (
            <Button variant="ghost" disabled={column.loadingMore} onClick={() => void column.more()}>
              {column.loadingMore ? "Loading…" : "Load more"}
            </Button>
          ) : column.result.value.truncated ? (
            <p className="px-2 py-1 text-caption text-muted-foreground">Some folders could not be shown.</p>
          ) : null}
          {column.pageError ? (
            <p role="alert" className="px-2 py-1 text-caption text-muted-foreground">
              {column.pageError}
            </p>
          ) : null}
        </>
      ) : column.result ? (
        <div className="flex flex-col items-start gap-1.5 p-2 text-small text-muted-foreground">
          <p role="alert">{column.result.error}</p>
          <Button onClick={column.retry}>Try again</Button>
        </div>
      ) : null}
    </section>
  );
};
