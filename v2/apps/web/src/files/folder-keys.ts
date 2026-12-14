import type { FileEntry } from "@mos/contracts";
import { useRef, type KeyboardEvent } from "react";

import { isTypeAhead, matchPrefix, moveSelection, typeAheadMs } from "./selection";

type FolderKeys = {
  readonly entries: readonly FileEntry[];
  readonly selectedIndex: number;
  readonly columns: () => number;
  readonly select: (entry: FileEntry | undefined) => void;
  readonly open: (entry: FileEntry) => void;
  readonly quickLook: (entry: FileEntry) => void;
  readonly rename?: (entry: FileEntry) => void;
  readonly up: () => void;
};

export const gridColumns = (element: HTMLElement | null) => {
  const items = element ? [...element.children].filter((child) => child instanceof HTMLElement) : [];
  const top = items[0]?.offsetTop;
  if (top === undefined) return 1;
  const count = items.findIndex((item) => item.offsetTop !== top);
  return count === -1 ? items.length : Math.max(1, count);
};

export const useFolderKeys = ({ entries, selectedIndex, columns, select, open, quickLook, rename, up }: FolderKeys) => {
  const typed = useRef({ text: "", at: 0 });
  const selected = entries[selectedIndex];

  return (event: KeyboardEvent<HTMLElement>) => {
    const command = event.metaKey || event.ctrlKey;
    if (event.altKey || (event.shiftKey && event.key !== " ")) return;
    if (!command) {
      const moved = moveSelection(event.key, selectedIndex, { count: entries.length, columns: columns() });
      if (moved !== undefined) {
        select(entries[moved]);
        return finish(event);
      }
    }
    if (event.key === "Enter" && !command && rename) {
      if (selected) rename(selected);
    } else if ((event.key === "Enter" && !command) || (command && event.key === "ArrowDown")) {
      if (selected) open(selected);
    } else if (command && event.key === "ArrowUp") up();
    else if (event.key === " " && !command) {
      if (selected) quickLook(selected);
    } else if (event.key === "Escape" && !command && selected) select(undefined);
    else if (isTypeAhead(event)) {
      const now = event.timeStamp;
      const text = now - typed.current.at > typeAheadMs ? event.key : typed.current.text + event.key;
      typed.current = { text, at: now };
      const match = matchPrefix(
        entries.map((entry) => entry.name),
        text,
        selectedIndex,
      );
      if (match !== -1) select(entries[match]);
    } else return;
    finish(event);
  };
};

const finish = (event: KeyboardEvent<HTMLElement>) => {
  event.preventDefault();
  event.stopPropagation();
};
