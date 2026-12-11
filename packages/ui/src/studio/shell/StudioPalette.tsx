import { useCallback, useId, useMemo, useState, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { File, MessageSquare, Search, Terminal, type LucideIcon } from "lucide-react";
import type { FilesComputer } from "../../files/files-provider.js";
import { Kbd } from "../primitives/Kbd.js";
import { paletteMatchScore } from "../model/palette-score.js";
import { studioKeyboardDefinition, studioKeyboardShortcut, type StudioKeyboardHost } from "../model/keyboard-commands.js";
import { isMacPlatform } from "../primitives/primitive-model.js";
import { platformShortcut } from "../model/shortcuts.js";
import { useRegistry } from "../registry/create-registry.js";
import { studioCommands, visibleEntries } from "../registry/registries.js";
import { PaletteRow } from "./PaletteRow.js";
import { usePaletteFileSearch } from "./use-palette-file-search.js";

/** The registered Studio commands whose owner flag is on, as palette Actions (the same list on both hosts). */
export function useStudioCommandItems(isFlagOn: (flag: string) => boolean, host?: StudioKeyboardHost): StudioPaletteItem[] {
  const registered = useRegistry(studioCommands);
  return useMemo(() => visibleEntries(registered, isFlagOn).filter((command) => !command.keyboardOnly).map((command) => {
    const binding = host ? studioKeyboardDefinition(command.id) : undefined;
    const shortcut = binding && host ? studioKeyboardShortcut(binding, host, isMacPlatform())
      : command.shortcut ? platformShortcut(command.shortcut) : undefined;
    return {
      id: "command:" + command.id, label: command.title, icon: command.icon, context: command.context,
      shortcut, keywords: command.keywords,
      run: () => { if (command.canRun?.() !== false) command.run(); },
    };
  }), [registered, isFlagOn, host]);
}

export interface StudioPaletteItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  /** Project and computer context ("matrix-os · Main computer"). */
  context?: string;
  shortcut?: string;
  keywords?: readonly string[];
  /** `split`: ⌘↵ opens it beside the current tab. */
  run: (options: { split: boolean }) => void;
}

export interface StudioPaletteFallback {
  runInTerminal: (text: string, options: { split: boolean }) => void;
  askMatrix: (text: string) => void;
  /** Project and computer context for the terminal row. */
  terminalContext?: string;
}

export interface StudioPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recent: readonly StudioPaletteItem[];
  /** Searchable sessions and chats, including entries without an open tab. */
  searchItems?: readonly StudioPaletteItem[];
  destinations?: readonly StudioPaletteItem[];
  files?: { computer: FilesComputer; scopeKey?: string | number; openFile(computerId: string, path: string): void } | null;
  actions: readonly StudioPaletteItem[];
  /** Footer, right: the computer the palette acts on. */
  computerLabel: string;
  fallback: StudioPaletteFallback;
}

interface Group { label: string | null; items: StudioPaletteItem[] }

function rank(items: readonly StudioPaletteItem[], query: string): StudioPaletteItem[] {
  if (!query.trim()) return [...items];
  return items
    .map((item, index) => ({ item, index, score: paletteMatchScore(`${item.label} ${item.context ?? ""}`, query, item.keywords) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * Studio's ⌘K palette (Figma 3b.9 `3037:3696`, 3b.10 `3038:3303`, 3b.11 `3038:3492`): Recent terminals and
 * chats, then Actions. Enter opens the highlighted row and ⌘↵ opens a terminal result in a split. Both hosts
 * render this palette while Studio is shown. Desktop and Canvas keep their own palette.
 */
export function StudioPalette({ open, onOpenChange, recent, searchItems = recent, destinations, files, actions, computerLabel, fallback }: StudioPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>();
  const listId = useId();
  const text = query.trim();
  const fileSearch = usePaletteFileSearch(open, text, files?.computer, files?.scopeKey);
  const close = useCallback(() => {
    onOpenChange(false);
    setQuery("");
    setSelectedId(undefined);
  }, [onOpenChange]);

  const groups = useMemo<Group[]>(() => {
    const sessions = text ? rank(searchItems, text).slice(0, 20) : [...recent];
    const matchedActions = rank(actions, text);
    const result: Group[] = [];
    if (sessions.length) result.push({ label: text ? "Terminals & chats" : "Recent", items: sessions });
    const matchedDestinations = text && destinations ? rank(destinations, text).slice(0, 20) : [];
    if (matchedDestinations.length) result.push({ label: "Go to", items: matchedDestinations });
    if (files && fileSearch.hits.length) {
      result.push({ label: "Files", items: fileSearch.hits.map((hit) => ({
        id: `file:${files.computer.id}:${hit.path}`,
        label: hit.name,
        icon: File,
        context: hit.path.slice(0, Math.max(0, hit.path.lastIndexOf("/"))),
        run: () => files.openFile(files.computer.id, hit.path),
      })) });
    }
    if (matchedActions.length) {
      result.push({ label: "Actions", items: matchedActions });
    }
    if (!result.length && text && !fileSearch.pending) {
      result.push({ label: null, items: [
        { id: "fallback-terminal", icon: Terminal, label: `Run “${text}” in a new terminal`, context: fallback.terminalContext, run: (o) => fallback.runInTerminal(text, o) },
        { id: "fallback-ask", icon: MessageSquare, label: "Ask Matrix in a new chat", shortcut: "Mod+N", run: () => fallback.askMatrix(text) },
      ] });
    }
    return result;
  }, [recent, searchItems, destinations, files, fileSearch.hits, fileSearch.pending, actions, text, fallback]);

  const flat = groups.flatMap((group) => group.items);
  const noMatches = groups.length === 1 && groups[0]!.label === null;
  // Select the first available row once for a query. After a scope change takes that row
  // away, leave Enter unbound until the user moves the selection or changes the query.
  const activeId = selectedId === undefined ? flat[0]?.id : selectedId;
  const selected = flat.findIndex((entry) => entry.id === activeId);
  if (open && selectedId === undefined && activeId !== undefined) setSelectedId(activeId);
  if (open && typeof selectedId === "string" && selected === -1) setSelectedId(null);

  const run = (target: StudioPaletteItem | undefined, split: boolean) => {
    if (!target) return;
    close();
    target.run({ split });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (flat.length === 0) return;
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = selected < 0 ? (direction === 1 ? 0 : flat.length - 1) : (selected + direction + flat.length) % flat.length;
      const next = flat[nextIndex];
      if (next) setSelectedId(next.id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(flat[selected], event.metaKey || event.ctrlKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="st-palette-scrim" />
        <Dialog.Content className="st-palette ph-no-capture" aria-describedby={undefined} onEscapeKeyDown={(event) => { event.preventDefault(); close(); }}>
          <Dialog.Title className="st-sr-only">Command palette</Dialog.Title>
          <div className="st-palette-query">
            <Search aria-hidden strokeWidth={1.75} />
            <input
              autoFocus
              role="combobox"
              aria-label="Search terminals, chats, files and actions"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={flat[selected] ? `${listId}-${flat[selected]!.id}` : undefined}
              placeholder="Search terminals, chats, files and actions"
              value={query}
              onChange={(event) => {
                const next = event.target.value;
                setQuery(next);
                if (next.trim() !== text) setSelectedId(undefined);
              }}
              onKeyDown={onKeyDown}
            />
            <Kbd shortcut="esc" raw />
          </div>
          <div id={listId} role="listbox" aria-label="Results" className="st-palette-results">
            {noMatches && !fileSearch.failed ? (
              <div className="st-palette-empty">
                <p className="st-palette-empty-title">No matches for “{text}”</p>
                <p className="st-palette-empty-hint">No matches. Try:</p>
              </div>
            ) : null}
            {groups.map((group) => (
              <div key={group.label ?? "fallback"} role="group" aria-label={group.label ?? "Try"}>
                {group.label ? <div className="st-palette-group" aria-hidden>{group.label}</div> : null}
                {group.items.map((entry) => (
                  <PaletteRow
                    key={entry.id}
                    id={`${listId}-${entry.id}`}
                    icon={entry.icon}
                    label={entry.label}
                    context={entry.context}
                    shortcut={entry.shortcut}
                    selected={entry.id === flat[selected]?.id}
                    onSelect={() => run(entry, false)}
                    onHover={() => setSelectedId(entry.id)}
                  />
                ))}
              </div>
            ))}
          </div>
          {fileSearch.pending || fileSearch.failed ? (
            <div className="st-palette-group" role="status">{fileSearch.failed ? "Couldn't search files." : "Searching files…"}</div>
          ) : null}
          <div className="st-palette-footer">
            <span>↑↓ move</span>
            <span>↵ open</span>
            <span>⌘↵ open in split</span>
            <span>⇥ actions</span>
            <span className="st-palette-footer-spacer" />
            <span>{computerLabel}</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
