import type { ReactNode } from "react";
import type { RailItem } from "@/platform/build-registry";
import type { CommandDefinition, Glyph, SessionRow, Tab } from "@/platform/feature";

/**
 * What the ⌘K palette shows (Figma 3b.9 / 3b.10 / 3b.11). Pure, so ranking and grouping are tested
 * without a DOM. The component supplies icons, context strings and actions through `describe*`.
 */
export interface PaletteEntry {
  id: string;
  label: string;
  context?: string | null;
  icon?: Glyph | undefined;
  lead?: ReactNode;
  /** The action's own shortcut, shown on every row ("⌘T"). */
  keys?: string | null;
  /** The current choice (Switch computer). */
  selected?: boolean;
  run(input?: { query: string }): void;
}

/** `title: null` = the no-results suggestions (3b.11), shown under "No matches for …". */
export interface PaletteSection { title: string | null; items: PaletteEntry[] }

interface Described { icon?: Glyph | undefined; context?: string | null; keys?: string | null; run(input?: { query: string }): void }

export interface PaletteInput {
  query: string;
  recent: readonly Tab[];
  /** Shown as Recent when no tab was opened yet (the Figma design fixture). */
  recentRows?: readonly SessionRow[];
  rows: readonly SessionRow[];
  commands: readonly CommandDefinition[];
  rail: readonly RailItem[];
  describeTab(tab: Tab): Described;
  describeRow(row: SessionRow): Described;
  describeCommand(command: CommandDefinition): Described;
  goTo(featureId: string): void;
}

/** 3b.9's Actions, in Figma order, when nothing is typed. Ids no feature registers are skipped. */
export const FEATURED_ACTIONS = ["terminal.new", "chat.new", "terminal.split-right", "computers.switch", "terminal-search.open", "settings.open"] as const;

/**
 * Places that have no rail item of their own, listed under "Go to" when nothing is typed, so the
 * orchestrator, Board, Swarm, Send to several (3c.6), agents' browsers and source control are one click from ⌘K.
 */
export const FEATURED_PLACES = ["orchestration.open", "agents.board", "swarm.open", "agents.broadcast", "browser-use.runs", "source-control.open"] as const;

const RECENT_LIMIT = 3;
const SESSION_LIMIT = 6;
const ACTION_LIMIT = 8;

/** Lower is better: whole-word prefix > substring > every word found; null = no match. */
export function matchScore(text: string, query: string): number | null {
  const haystack = text.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  if (!words.every((word) => haystack.includes(word))) return null;
  const phrase = words.join(" ");
  if (haystack.startsWith(phrase)) return 0;
  if (new RegExp(`(^|[\\s·/_.-])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(haystack)) return 1;
  if (haystack.includes(phrase)) return 2;
  return 3;
}

const ranked = <T,>(items: readonly T[], text: (item: T) => string, query: string): T[] =>
  items
    .map((item, order) => ({ item, order, score: matchScore(text(item), query) }))
    .filter((entry): entry is { item: T; order: number; score: number } => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map((entry) => entry.item);

export function buildPalette(input: PaletteInput): PaletteSection[] {
  const query = input.query.trim();
  const commandEntry = (command: CommandDefinition): PaletteEntry => {
    const described = input.describeCommand(command);
    return { id: `command:${command.id}`, label: command.title, icon: described.icon, context: described.context ?? null, keys: described.keys ?? null, run: described.run };
  };

  if (!query) {
    const recent = input.recent.length
      ? input.recent.slice(0, RECENT_LIMIT).map((tab): PaletteEntry => {
        const described = input.describeTab(tab);
        return { id: `tab:${tab.id}`, label: tab.title, icon: described.icon, context: described.context ?? null, run: described.run };
      })
      : (input.recentRows ?? []).slice(0, RECENT_LIMIT).map((row): PaletteEntry => {
        const described = input.describeRow(row);
        return { id: `row:${row.id}`, label: row.title, icon: row.icon, context: described.context ?? null, run: described.run };
      });
    const byId = new Map(input.commands.map((command) => [command.id, command]));
    const featured = FEATURED_ACTIONS.flatMap((id) => (byId.has(id) ? [commandEntry(byId.get(id)!)] : []));
    const actions = featured.length ? featured : input.commands.slice(0, ACTION_LIMIT).map(commandEntry);
    const places = FEATURED_PLACES.flatMap((id) => (byId.has(id) ? [commandEntry(byId.get(id)!)] : []));
    return [
      ...(recent.length ? [{ title: "Recent", items: recent }] : []),
      ...(actions.length ? [{ title: "Actions", items: actions }] : []),
      ...(places.length ? [{ title: "Go to", items: places }] : []),
    ];
  }

  // Terminals & chats: live session rows, then recent tabs that are no longer in the tree.
  const rowEntries = ranked(input.rows, (row) => `${row.title} ${row.project?.name ?? ""}`, query).map((row): PaletteEntry => {
    const described = input.describeRow(row);
    return { id: `row:${row.id}`, label: row.title, icon: row.icon, context: described.context ?? null, run: described.run };
  });
  const titles = new Set(rowEntries.map((entry) => entry.label));
  const tabEntries = ranked(input.recent.filter((tab) => !titles.has(tab.title)), (tab) => tab.title, query).map((tab): PaletteEntry => {
    const described = input.describeTab(tab);
    return { id: `tab:${tab.id}`, label: tab.title, icon: described.icon, context: described.context ?? null, run: described.run };
  });
  const sessions = [...rowEntries, ...tabEntries].slice(0, SESSION_LIMIT);
  const actions = ranked(input.commands, (command) => `${command.title} ${command.group ?? ""}`, query).slice(0, ACTION_LIMIT).map(commandEntry);
  const goTo = ranked(input.rail, (item) => `go to ${item.label}`, query).map((item): PaletteEntry => ({
    id: `go:${item.featureId}`, label: `Go to ${item.label}`, icon: item.icon, context: null, run: () => input.goTo(item.featureId),
  }));
  const sessionSection = sessions.length ? [{ title: "Terminals & chats", items: sessions }] : [];
  const actionSection = actions.length || goTo.length ? [{ title: "Actions", items: [...actions, ...goTo] }] : [];
  // Sessions come first unless an action matches better ("Board" beats the agent "Port Board to Electron"), so ↵ opens it.
  const best = (scores: Array<number | null>) => Math.min(Infinity, ...scores.filter((score): score is number => score !== null));
  const sessionBest = best([...input.rows.map((row) => matchScore(`${row.title} ${row.project?.name ?? ""}`, query)), ...input.recent.map((tab) => matchScore(tab.title, query))]);
  const actionBest = best([...input.commands.map((command) => matchScore(command.title, query)), ...input.rail.map((item) => matchScore(item.label, query))]);
  const sections: PaletteSection[] = actionBest < sessionBest ? [...actionSection, ...sessionSection] : [...sessionSection, ...actionSection];
  if (sections.length) return sections;

  // 3b.11: nothing matched; offer what can take the typed text.
  const suggestions = input.commands.filter((command) => command.queryLabel).map((command): PaletteEntry => ({
    ...commandEntry(command),
    id: `suggest:${command.id}`,
    label: command.queryLabel!(query),
  }));
  return suggestions.length ? [{ title: null, items: suggestions }] : [];
}
