import { Columns2, Command, Folder, Globe, History, Layers, MessageSquare, Monitor, Rows2, Search, Settings, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import type { CommandDefinition, Glyph, SessionRow, Tab } from "@/platform/feature";
import { IS_MAC, formatKeys } from "@/platform/keys";
import { fixtureActive } from "@/platform/launch";
import { registry } from "@/platform/registry";
import { useSessionRows } from "@/platform/session-rows";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { selectActiveTab, useWorkspace } from "@/platform/workspace";
import { ComputerMark, Icon, Kbd, PaletteRow } from "@matrix-os/studio-ui";
import { allCommands, runCommand } from "./commands";
import { useComputerFilter } from "./computer-filter";
import { buildPalette, matchScore, type PaletteEntry, type PaletteSection } from "./palette-model";

/**
 * ⌘K, Figma 3b.9 `3037:3696` (all), 3b.10 `3038:3303` (filtered), 3b.11 `3038:3492` (no results).
 * Recent tabs and Actions when empty; type to search terminals, chats and actions; ↑↓ ↵ Esc.
 * ⌘⇧C opens it listing computers (Switch computer).
 */
export function CommandPalette() {
  const open = useWorkspace((state) => state.paletteOpen);
  const mode = useWorkspace((state) => state.paletteMode);
  const setOpen = useWorkspace((state) => state.setPaletteOpen);
  if (!open) return null;
  return <Palette mode={mode} onClose={() => setOpen(false)} />;
}

/** Icons for well-known command ids; a feature's own `icon` wins. */
const DEFAULT_ICONS: Record<string, Glyph> = {
  "terminal.new": Terminal, "terminal.new-agent": Terminal, "chat.new": MessageSquare, "chat.history": History,
  "terminal.split-right": Columns2, "terminal.split-down": Rows2, "terminal.find-any": Search,
  "settings.open": Settings, "files.open": Folder, "browser.new": Globe, "computers.switch": Monitor,
};

/** Context for well-known ids when the feature gives none (3b.9: "current tab", the computer). */
function defaultContext(command: CommandDefinition, computerLabel: string | null): string | null {
  if (command.id.startsWith("terminal.split") || command.id === "terminal.zoom") return "current tab";
  if (command.id === "terminal.new" || command.id === "chat.new") return computerLabel ? `on ${computerLabel}` : null;
  return null;
}

const rowFor = (rows: readonly SessionRow[], tab: Tab) => rows.find((row) => row.computer === tab.computer && row.title === tab.title);

function Palette({ mode, onClose }: { mode: "all" | "computers"; onClose(): void }) {
  const client = useClient();
  const { computers } = useComputers();
  const rows = useSessionRows();
  const recent = useWorkspace((state) => state.recent);
  const activeTab = useWorkspace(selectActiveTab);
  const filter = useComputerFilter((state) => state.slot);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    input.current?.focus();
    const restore = previous.current;
    return () => { if (restore instanceof HTMLElement) restore.focus({ preventScroll: true }); };
  }, []);

  const hereSlot = activeTab?.computer ?? filter ?? computers[0]?.slot ?? null;
  const hereLabel = (hereSlot && computers.find((computer) => computer.slot === hereSlot)?.label) || null;

  const sections = useMemo<PaletteSection[]>(() => {
    const labelOf = (slot: string | null | undefined) => (slot ? computers.find((computer) => computer.slot === slot)?.label ?? null : null);
    if (mode === "computers") {
      const items: PaletteEntry[] = [
        { id: "computer.all", label: "All computers", context: filter === null ? "current" : null, icon: Layers, run: () => useComputerFilter.getState().set(null) },
        ...computers.map((computer): PaletteEntry => ({
          id: `computer.${computer.slot}`,
          label: computer.label,
          context: [filter === computer.slot ? "current" : null, computer.health === "offline" ? "offline" : computer.health === "reconnecting" ? "reconnecting" : null].filter(Boolean).join(" · ") || null,
          lead: <ComputerMark identity={computer.identity} />,
          run: () => useComputerFilter.getState().set(computer.slot),
        })),
      ].filter((item) => matchScore(item.label, query) !== null);
      return items.length ? [{ title: "Computers", items }] : [];
    }
    const ctx = shellContext(client);
    const commands = allCommands().filter((command) => !command.hidden && (!command.enabled || command.enabled(ctx)));
    return buildPalette({
      query,
      recent: recent.filter((tab) => registry.surfaces.has(tab.kind)),
      // DESIGN FIXTURE: with ?fixture=figma and nothing opened yet, Recent shows the sample sessions (3b.9).
      ...(fixtureActive("figma") ? { recentRows: rows.filter((row) => row.computer) } : {}),
      rows,
      commands,
      rail: registry.rail,
      describeTab: (tab) => ({
        icon: registry.surfaces.get(tab.kind)?.icon,
        context: [rowFor(rows, tab)?.project?.name, labelOf(tab.computer) ?? (tab.kind === "chat" ? "chat" : null)].filter(Boolean).join(" · ") || null,
        run: () => { useWorkspace.getState().openTab(tab); },
      }),
      describeRow: (row) => ({
        context: [row.project?.name, labelOf(row.computer) ?? "chat", row.status === "needs-you" ? "Needs you" : null].filter(Boolean).join(" · ") || null,
        run: () => row.open(shellContext(client)),
      }),
      describeCommand: (command) => ({
        icon: command.icon ?? DEFAULT_ICONS[command.id] ?? Command,
        context: command.context?.(ctx) ?? defaultContext(command, hereLabel),
        keys: command.sheetKeys ? command.sheetKeys : command.keys ? formatKeys(command.keys, IS_MAC) : null,
        run: (runInput) => runCommand(command, shellContext(client), runInput),
      }),
      goTo: (featureId) => useWorkspace.getState().setRail(featureId),
    });
  }, [client, mode, query, recent, rows, computers, filter, hereLabel]);

  const flat = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const suggestionsOnly = sections.length === 1 && sections[0]!.title === null;
  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const choose = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    onClose();
    const typed = query.trim();
    entry.run(typed ? { query: typed } : undefined);
  };

  let at = -1;
  return (
    <div className="fixed inset-0 z-[65] bg-overlay-scrim animate-fade-in" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === "computers" ? "Switch computer" : "Search and commands"}
        className="absolute top-24 left-1/2 flex w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-[var(--shadow-dialog)] animate-rise-in"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
          else if (event.key === "ArrowDown") { event.preventDefault(); setIndex((value) => Math.min(value + 1, flat.length - 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((value) => Math.max(value - 1, 0)); }
          else if (event.key === "Enter") { event.preventDefault(); choose(flat[index]); }
        }}
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border-default px-4">
          <Icon icon={Search} size={16} className="shrink-0 text-text-muted" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={mode === "computers" ? "Switch to a computer" : "Search terminals, chats, files and actions"}
            aria-label="Search"
            aria-controls="palette-results"
            aria-activedescendant={flat[index] ? `palette-${index}` : undefined}
            spellCheck={false}
            className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint"
          />
          <Kbd>esc</Kbd>
        </div>
        <div ref={list} id="palette-results" role="listbox" aria-label="Results" className="max-h-[min(420px,calc(100vh-240px))] overflow-y-auto p-1.5">
          {flat.length === 0 || suggestionsOnly ? <NoMatches query={query} suggestions={suggestionsOnly} /> : null}
          {sections.map((section) => (
            <div key={section.title ?? "suggestions"} role="group" aria-label={section.title ?? "Suggestions"}>
              {section.title ? <div className="type-caption-medium px-2.5 pt-2.5 pb-1 text-text-faint">{section.title}</div> : null}
              {section.items.map((entry) => {
                at += 1;
                const position = at;
                return (
                  <div key={entry.id} data-index={position}>
                    <PaletteRow
                      id={`palette-${position}`}
                      label={entry.label}
                      context={entry.context ?? undefined}
                      icon={entry.icon}
                      lead={entry.lead}
                      keys={entry.keys}
                      highlighted={position === index}
                      onHover={() => setIndex(position)}
                      onSelect={() => choose(entry)}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="type-caption flex h-8 shrink-0 items-center gap-4 border-t border-border-default bg-surface-sunken px-3.5 text-text-faint">
          <span>↑↓ move</span>
          <span>↵ {mode === "computers" ? "switch" : "open"}</span>
          <span>esc close</span>
          <span className="min-w-0 flex-1" />
          {hereLabel ? <span className="truncate">{hereLabel}</span> : null}
        </div>
      </div>
    </div>
  );
}

function NoMatches({ query, suggestions }: { query: string; suggestions: boolean }) {
  const typed = query.trim();
  return (
    <div className="flex flex-col items-center gap-1 pt-6 pb-3 text-center">
      <span className="type-body-medium text-text-primary">{typed ? `No matches for “${typed}”` : "Nothing here yet"}</span>
      <span className="type-caption text-text-faint">{suggestions ? "No matches. Try:" : "Try another word."}</span>
    </div>
  );
}
