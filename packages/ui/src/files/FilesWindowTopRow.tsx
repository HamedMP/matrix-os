"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Folder, Home, Plus, X } from "lucide-react";
import { useWindowChrome } from "../desktop/window-chrome-context";
import type { FilesLocation } from "./FilesExplorer";
import { IconButton } from "../studio/primitives/IconButton";

/** Folder tabs per window (spec 2787 F-1), bounded so a window cannot grow its tab list forever. */
export const MAX_FOLDER_TABS = 12;

type History = { back: FilesLocation[]; forward: FilesLocation[] };
interface FolderTab { id: number; location: FilesLocation; history: History }

/**
 * Folder tabs. The active tab's location and history live in the explorer's own state; a tab's
 * copy is refreshed when another tab is selected, so switching back restores where it was.
 */
export function useFolderTabs(live: { location: FilesLocation; history: History }, restore: (location: FilesLocation, history: History) => void) {
  const nextId = useRef(2);
  const [tabs, setTabs] = useState<FolderTab[]>(() => [{ id: 1, location: live.location, history: live.history }]);
  const [activeId, setActiveId] = useState(1);
  const saved = (current: FolderTab[]) => current.map((tab) => (tab.id === activeId ? { ...tab, location: live.location, history: live.history } : tab));

  const select = (id: number) => {
    if (id === activeId) return;
    const target = tabs.find((tab) => tab.id === id);
    if (!target) return;
    setTabs(saved);
    setActiveId(id);
    restore(target.location, target.history);
  };
  const open = (home: FilesLocation) => {
    if (tabs.length >= MAX_FOLDER_TABS) return;
    const tab: FolderTab = { id: nextId.current++, location: home, history: { back: [], forward: [] } };
    setTabs((current) => [...saved(current), tab]);
    setActiveId(tab.id);
    restore(tab.location, tab.history);
  };
  const close = (id: number) => {
    if (tabs.length <= 1) return;
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    if (id === activeId) {
      const neighbour = tabs[index + 1] ?? tabs[index - 1]!;
      setActiveId(neighbour.id);
      restore(neighbour.location, neighbour.history);
    }
    setTabs((current) => current.filter((tab) => tab.id !== id));
  };
  const labels = tabs.map((tab) => {
    const location = tab.id === activeId ? live.location : tab.location;
    return { id: tab.id, label: location.path ? location.path.split("/").at(-1)! : "Home", home: !location.path };
  });
  return { labels, activeId, select, open, close, full: tabs.length >= MAX_FOLDER_TABS };
}

const TAB = "flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] outline-none focus-visible:ring-2";

/**
 * The Files window's top row (Figma 36.1): the window's traffic lights when a Desktop window offers
 * them, folder tabs with "+", empty space that drags the window, and Search all computers.
 */
export function FilesWindowTopRow({ tabs, search }: { tabs: ReturnType<typeof useFolderTabs> & { onNew: () => void }; search: ReactNode }) {
  const chrome = useWindowChrome();
  const drag = chrome?.dragHandlers ?? {};
  // Before paint, so the window never shows its own header and these controls together.
  const claim = chrome?.claim;
  useLayoutEffect(() => claim?.(), [claim]);
  // Only the row's own empty space drags: tabs, buttons and the search box keep their pointer.
  const own = <E extends { target: EventTarget; currentTarget: EventTarget }>(handler?: (event: E) => void) =>
    handler ? (event: E) => { if (event.target === event.currentTarget) handler(event); } : undefined;
  return (
    <div
      role="toolbar"
      aria-label="Files window"
      data-files-toprow=""
      className="flex h-10 shrink-0 select-none items-center gap-2 border-b px-3"
      style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))" }}
      onPointerDown={own(drag.onPointerDown)}
      onPointerMove={drag.onPointerMove}
      onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel}
      onDoubleClick={own(drag.onDoubleClick)}
    >
      {chrome ? <div data-files-window-controls="" className="mr-1 flex shrink-0 items-center">{chrome.controls}</div> : null}
      <div role="tablist" aria-label="Folder tabs" className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.labels.map((tab) => {
          const selected = tab.id === tabs.activeId;
          return (
            <div key={tab.id} className="group flex shrink-0 items-center">
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                data-files-tab=""
                className={TAB}
                style={{ background: selected ? "var(--files-tab-selected-bg, var(--bg-selected, rgba(0,0,0,.06)))" : undefined, color: "var(--files-tab-color, var(--text-primary, inherit))" }}
                onClick={() => tabs.select(tab.id)}
              >
                {tab.home ? <Home size={13} aria-hidden="true" /> : <Folder size={13} aria-hidden="true" />}
                <span className="truncate">{tab.label}</span>
              </button>
              {tabs.labels.length > 1 ? (
                <button
                  type="button"
                  aria-label={`Close tab ${tab.label}`}
                  className="-ml-1 rounded p-0.5 opacity-0 group-hover:opacity-60 focus-visible:opacity-100 data-[selected]:opacity-60"
                  data-selected={selected || undefined}
                  onClick={() => tabs.close(tab.id)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
        <IconButton icon={Plus} label="New folder tab" disabled={tabs.full} onClick={tabs.onNew} />

      </div>
      <span aria-hidden="true" className="min-w-4 flex-1 self-stretch" onPointerDown={drag.onPointerDown} onDoubleClick={drag.onDoubleClick} />
      {search}
    </div>
  );
}
