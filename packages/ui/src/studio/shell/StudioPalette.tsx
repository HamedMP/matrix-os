import { useId, useMemo, useState, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { MessageSquare, Search, Terminal, type LucideIcon } from "lucide-react";
import { Kbd } from "../primitives/Kbd.js";
import { paletteMatchScore } from "../model/palette-score.js";
import { platformShortcut } from "../model/shortcuts.js";
import { useRegistry } from "../registry/create-registry.js";
import { studioCommands, visibleEntries } from "../registry/registries.js";
import { PaletteRow } from "./PaletteRow.js";

/** The registered Studio commands whose owner flag is on, as palette Actions (the same list on both hosts). */
export function useStudioCommandItems(isFlagOn: (flag: string) => boolean): StudioPaletteItem[] {
  const registered = useRegistry(studioCommands);
  return useMemo(() => visibleEntries(registered, isFlagOn).filter((command) => !command.sheetOnly).map((command) => ({
    id: `command:${command.id}`,
    label: command.title,
    icon: command.icon,
    context: command.context,
    shortcut: command.shortcut ? platformShortcut(command.shortcut) : undefined,
    keywords: command.keywords,
    run: () => command.run(),
  })), [registered, isFlagOn]);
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
  searchOutput: (text: string) => void;
  askMatrix: (text: string) => void;
  /** "matrix-os · Main computer" for the terminal row; "3 machines" for the search row. */
  terminalContext?: string;
  machinesLabel?: string;
}

export interface StudioPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recent: readonly StudioPaletteItem[];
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
 * chats, then Actions; Enter opens the highlighted row and ⌘↵ opens it in a split. With no matches it offers to
 * run the text in a new terminal, search every machine's output, or ask Matrix. Both hosts render it while Studio
 * is shown; Desktop and Canvas keep their own palette.
 */
export function StudioPalette({ open, onOpenChange, recent, actions, computerLabel, fallback }: StudioPaletteProps) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listId = useId();

  const groups = useMemo<Group[]>(() => {
    const matchedRecent = rank(recent, query);
    const matchedActions = rank(actions, query);
    if (matchedRecent.length > 0 || matchedActions.length > 0) {
      return [
        ...(matchedRecent.length > 0 ? [{ label: "Recent", items: matchedRecent }] : []),
        ...(matchedActions.length > 0 ? [{ label: "Actions", items: matchedActions }] : []),
      ];
    }
    const text = query.trim();
    return [{ label: null, items: [
      { id: "fallback-terminal", icon: Terminal, label: `Run “${text}” in a new terminal`, context: fallback.terminalContext, run: (o) => fallback.runInTerminal(text, o) },
      { id: "fallback-search", icon: Search, label: "Search terminal output on all machines", context: fallback.machinesLabel, shortcut: "Mod+Shift+F", run: () => fallback.searchOutput(text) },
      { id: "fallback-ask", icon: MessageSquare, label: "Ask Matrix in a new chat",
        shortcut: actions.find(action => action.id === "command:tabs.new-chat")?.shortcut, run: () => fallback.askMatrix(text) },
    ] }];
  }, [recent, actions, query, fallback]);

  const flat = groups.flatMap((group) => group.items);
  const noMatches = groups.length === 1 && groups[0]!.label === null;
  const selected = Math.min(cursor, Math.max(flat.length - 1, 0));

  const close = () => {
    onOpenChange(false);
    setQuery("");
    setCursor(0);
  };
  const runAt = (index: number, split: boolean) => {
    const target = flat[index];
    if (!target) return;
    close();
    target.run({ split });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (flat.length === 0) return;
      setCursor((selected + (event.key === "ArrowDown" ? 1 : flat.length - 1)) % flat.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      runAt(selected, event.metaKey || event.ctrlKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  let offset = 0;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="st-palette-scrim" />
        <Dialog.Content className="st-palette" aria-describedby={undefined} onEscapeKeyDown={(event) => { event.preventDefault(); close(); }}>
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
              onChange={(event) => { setQuery(event.target.value); setCursor(0); }}
              onKeyDown={onKeyDown}
            />
            <Kbd shortcut="esc" raw />
          </div>
          <div id={listId} role="listbox" aria-label="Results" className="st-palette-results">
            {noMatches ? (
              <div className="st-palette-empty">
                <p className="st-palette-empty-title">No matches for “{query.trim()}”</p>
                <p className="st-palette-empty-hint">No matches. Try:</p>
              </div>
            ) : null}
            {groups.map((group) => {
              const start = offset;
              offset += group.items.length;
              return (
                <div key={group.label ?? "fallback"} role="group" aria-label={group.label ?? "Try"}>
                  {group.label ? <div className="st-palette-group" aria-hidden>{group.label}</div> : null}
                  {group.items.map((entry, index) => (
                    <PaletteRow
                      key={entry.id}
                      id={`${listId}-${entry.id}`}
                      icon={entry.icon}
                      label={entry.label}
                      context={entry.context}
                      shortcut={entry.shortcut}
                      selected={start + index === selected}
                      onSelect={() => runAt(start + index, false)}
                      onHover={() => setCursor(start + index)}
                    />
                  ))}
                </div>
              );
            })}
          </div>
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
