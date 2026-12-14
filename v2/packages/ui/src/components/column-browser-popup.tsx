import { Popover } from "@base-ui/react/popover";
import { ArrowUp, FolderOpen, FolderPlus, X } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";

import { Button } from "./button";
import { ColumnBrowserColumn } from "./column-browser-column";
import type { BrowserChoice, BrowserFolder } from "./column-browser-data";
import { Kbd } from "./kbd";
import { TextField } from "./text-field";

type Editor = {
  readonly path: string;
  readonly draft: string;
  readonly problem: string | null;
  readonly onChange: (draft: string) => void;
  readonly create: () => void;
};

type Props = {
  readonly anchor: RefObject<HTMLDivElement | null>;
  readonly panel: RefObject<HTMLDivElement | null>;
  readonly popupId: string;
  readonly choices: readonly BrowserChoice[];
  readonly start: number;
  readonly active: number;
  readonly chosenPath: string | undefined;
  readonly canGoUp: boolean;
  readonly canCreate: boolean;
  readonly creating: boolean;
  readonly hidden: boolean;
  readonly editor: Editor | undefined;
  readonly onShortcut: (event: KeyboardEvent) => boolean;
  readonly onColumnKey: (event: KeyboardEvent<HTMLDivElement>, index: number, choice: BrowserChoice) => void;
  readonly onFocus: (index: number) => void;
  readonly select: (index: number, folder: BrowserFolder) => void;
  readonly choose: (path: string) => void;
  readonly onUp: () => void;
  readonly openNewFolder: () => void;
  readonly onToggleHidden: () => void;
  readonly onClose: () => void;
};

export const ColumnBrowserPopup = ({
  anchor,
  panel,
  popupId,
  choices,
  start,
  active,
  chosenPath,
  canGoUp,
  canCreate,
  creating,
  hidden,
  editor,
  onShortcut,
  onColumnKey,
  onFocus,
  select,
  choose,
  onUp,
  openNewFolder,
  onToggleHidden,
  onClose,
}: Props) => {
  const deepest = choices.at(-1);
  return (
    <Popover.Portal>
      <Popover.Positioner anchor={anchor} align="start" sideOffset={6} collisionPadding={12} className="z-50">
        <Popover.Popup
          ref={panel}
          id={popupId}
          initialFocus={false}
          finalFocus={false}
          onKeyDown={(event) => {
            onShortcut(event);
          }}
          className="flex w-max max-h-(--available-height) max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md outline-none transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in motion-safe:data-starting-style:scale-[0.975] data-starting-style:opacity-0 motion-safe:data-ending-style:scale-[0.975] data-ending-style:opacity-0 data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out motion-reduce:transition-opacity"
        >
          <Popover.Title className="sr-only">Choose a folder</Popover.Title>
          <header className="flex items-center gap-2 border-b border-border px-2 py-1.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Parent folder"
              title="Parent folder · ⌘↑"
              disabled={!canGoUp}
              onClick={onUp}
            >
              <ArrowUp />
            </Button>
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono text-mono" title={chosenPath ?? deepest?.path}>
              {chosenPath ?? deepest?.path}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close folder browser"
              title="Close folder browser · Esc"
              disabled={creating}
              onClick={onClose}
            >
              <X />
            </Button>
          </header>
          <div className="flex h-52 min-h-0 min-w-88 overflow-x-auto">
            {choices.map((choice, index) =>
              choice.column ? (
                <ColumnBrowserColumn
                  key={choice.path}
                  {...choice}
                  column={choice.column}
                  filtered={choice.prefix !== ""}
                  active={index + start === active}
                  onFocus={() => onFocus(index + start)}
                  onKeyDown={(event) => onColumnKey(event, index + start, choice)}
                  onOpen={(folder) => select(index + start, folder)}
                  onChoose={(folder) => choose(folder.path)}
                  editor={
                    editor?.path === choice.path ? (
                      <div className="flex flex-col gap-1 p-1">
                        <TextField
                          label="Folder name"
                          hideLabel
                          autoFocus
                          placeholder="Folder name"
                          value={editor.draft}
                          maxLength={255}
                          onValueChange={(next) => {
                            editor.onChange(next);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                            event.preventDefault();
                            editor.create();
                          }}
                        />
                        {editor.problem ? (
                          <p role="alert" className="text-caption text-destructive">
                            {editor.problem}
                          </p>
                        ) : null}
                        <Button disabled={creating || !editor.draft.trim()} onClick={editor.create}>
                          {creating ? "Creating…" : "Create folder"}
                          <Kbd>↵</Kbd>
                        </Button>
                      </div>
                    ) : null
                  }
                />
              ) : null,
            )}
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-1 border-t border-border p-2">
            <Button variant="ghost" disabled={!canCreate || editor !== undefined} onClick={openNewFolder}>
              <FolderPlus />
              New folder<Kbd>⌘⇧N</Kbd>
            </Button>
            <Button variant="ghost" aria-pressed={hidden} onClick={onToggleHidden}>
              Hidden<Kbd>⌘⇧.</Kbd>
            </Button>
            <Button disabled={!chosenPath || creating} onClick={() => chosenPath && choose(chosenPath)}>
              Choose<Kbd>↵</Kbd>
            </Button>
          </footer>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
};
