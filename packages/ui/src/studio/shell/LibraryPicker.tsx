import { LibrarySpaceNotice } from "./LibrarySpaceNotice.js";
import * as Popover from "@radix-ui/react-popover";
import { ArrowUpRight, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { IconButton } from "../primitives/IconButton.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { directories, type LibraryState } from "./LibraryContext.js";
import { PlaceMark } from "./LibraryPlace.js";

type Directory = (typeof directories)[number];

export function LibraryPicker({ lib }: { lib: LibraryState }) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState<Directory>("Computers");
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  function switchTo(next: Directory) {
    setDirectory(next);
    setQuery("");
    setCurrent(0);
    input.current?.focus();
    if (list.current) list.current.scrollTop = 0;
  }
  const add = lib.create?.[directory];
  const choices: LibraryState["scopes"]["Computers"] =
    directory === "Computers"
      ? [{ key: "all", scope: { kind: "all", id: "all" } as const, label: "All computers" }, ...lib.scopes.Computers]
      : lib.scopes[directory];
  const rows = choices.filter((row) => row.label.toLowerCase().includes(query.trim().toLowerCase()));
  function choose(index: number) {
    const row = rows[index];
    if (!row) return;
    setOpen(false);
    if (row.scope.kind === "all") {
      lib.onSelect(row.scope);
      lib.show("All sessions");
    } else lib.choose(row);
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next)
          switchTo(lib.selection.kind === "space" ? "Spaces" : lib.selection.kind === "project" ? "Projects" : "Computers");
        setOpen(next);
      }}
    >
      <Popover.Trigger asChild>
        <IconButton icon={Plus} label="Open place" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="st-menu st-library-picker"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          aria-label="Go to"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
          }}
        >
          <div className="st-picker-line">
            <strong>Go to</strong>
            <Popover.Close asChild>
              <IconButton icon={X} label="Close picker" />
            </Popover.Close>
          </div>
          <div className="st-library-switch">
            {directories.map((name) => (
              <button type="button" key={name} aria-pressed={directory === name} onClick={() => switchTo(name)}>
                {name}
              </button>
            ))}
          </div>
          <SidebarSearch
            inputRef={input}
            value={query}
            shortcut=""
            placeholder={"Find " + directory.toLowerCase() + "…"}
            onChange={(value) => {
              setQuery(value);
              setCurrent(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !rows.length) return;
              if (event.key === "Enter") {
                event.preventDefault();
                choose(current);
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next = (current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
                setCurrent(next);
                list.current?.children[next]?.scrollIntoView?.({ block: "nearest" });
              }
            }}
          />
          <div className="st-picker-line">
            {add && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  add();
                }}
              >
                <Plus />
                New {directory === "Spaces" ? "Space" : directory === "Projects" ? "project" : "computer"}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                lib.show(directory);
              }}
            >
              Manage all {directory.toLowerCase()}
              <ArrowUpRight />
            </button>
          </div>
          {directory === "Spaces" && <LibrarySpaceNotice lib={lib} />}
          <div className="st-picker-list" ref={list}>
            {rows.map((row, index) => (
              <button
                type="button"
                className="st-row"
                key={row.key}
                data-highlighted={current === index || undefined}
                onPointerMove={() => setCurrent(index)}
                onClick={() => choose(index)}
              >
                <PlaceMark row={row} />
                <span>{row.label}</span>
                <small>{row.unavailable ? "Unavailable" : (row.computer?.meta ?? row.count)}</small>
              </button>
            ))}
            {!rows.length && (directory !== "Spaces" || lib.spacesState === "ready") && (
              <p>{query ? "No matches" : "No " + directory.toLowerCase() + " yet"}</p>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
