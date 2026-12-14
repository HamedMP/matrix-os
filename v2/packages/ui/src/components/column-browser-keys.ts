import type { KeyboardEvent } from "react";

import type { BrowserChoice } from "./column-browser-data";

type Typeahead = { readonly text: string; readonly time: number };

export const columnShortcut = (event: KeyboardEvent, code: string) =>
  (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.code === code;

export const columnRowForKey = (key: string, choice: BrowserChoice, typeahead: Typeahead, now: number) => {
  const { folders, selected } = choice;
  const index = folders.findIndex((folder) => folder.path === selected);
  if (key === "ArrowUp") return { folder: folders[Math.max(0, index - 1)], typeahead };
  if (key === "ArrowDown") return { folder: folders[Math.min(index + 1, folders.length - 1)], typeahead };
  if (key.length !== 1) return null;
  const text = key.toLowerCase();
  const previous = now - typeahead.time < 700 ? typeahead.text : "";
  const prefix = previous === text ? text : previous + text;
  const ordered = previous && prefix !== text ? folders : [...folders.slice(index + 1), ...folders.slice(0, index + 1)];
  return {
    folder: ordered.find((folder) => folder.name.toLowerCase().startsWith(prefix)),
    typeahead: { text: prefix, time: now },
  };
};
