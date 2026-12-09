import type { AgentStatus } from "@matrix-os/studio-ui";

/**
 * ⌘P "Find and jump to any terminal" (Figma 6.7 `3071:23574`): one search over names,
 * addresses (`main:matrix-os-site/3`), spaces and screen text on every computer.
 */
export interface PickerItem {
  key: string;
  computer: string;
  computerLabel: string;
  workspaceId: string;
  tabId: string;
  title: string;
  address: string;
  space: string;
  status: AgentStatus;
  /** A matching screen line (from the computer's search). */
  screen?: string;
}

export interface PickerGroup { computer: string; label: string; items: Array<PickerItem & { detail?: { kind: "screen"; text: string } }> }

const STATUS_RANK: Record<AgentStatus, number> = { "needs-you": 0, working: 1, done: 2, failed: 3, idle: 4, offline: 5 };
export const PICKER_LIMIT = 40;

/** A computer's short slug in addresses: "Main computer" → "main", "build-server" → "build". */
export function computerSlug(label: string, slot: string): string {
  const word = (label.trim().split(/[\s-]+/)[0] ?? slot).toLowerCase().replace(/[^a-z0-9-]/g, "");
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(word) ? word : slot.replace(/[^a-z0-9-]/g, "").slice(0, 32) || "computer";
}

/** Splits text around the first case-insensitive occurrence of `query`, for highlighting. */
export function highlight(text: string, query: string): [string, string, string] {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at === -1) return [text, "", ""];
  return [text.slice(0, at), text.slice(at, at + q.length), text.slice(at + q.length)];
}

/** Filters and groups by computer. Empty query: everything, most urgent first. */
export function pickerGroups(items: readonly PickerItem[], query: string, computerOrder: readonly string[]): PickerGroup[] {
  const q = query.trim().toLowerCase();
  const matched = items.flatMap((item) => {
    if (!q) return [{ item, score: STATUS_RANK[item.status] }];
    const inTitle = item.title.toLowerCase().includes(q);
    const inAddress = item.address.toLowerCase().includes(q);
    const inSpace = item.space.toLowerCase().includes(q);
    const inScreen = Boolean(item.screen?.toLowerCase().includes(q));
    if (!inTitle && !inAddress && !inSpace && !inScreen) return [];
    const score = (inTitle ? 0 : inAddress ? 10 : inScreen ? 20 : 30) + STATUS_RANK[item.status];
    return [{ item, score }];
  }).sort((a, b) => a.score - b.score || a.item.title.localeCompare(b.item.title)).slice(0, PICKER_LIMIT);

  const groups = new Map<string, PickerGroup>();
  for (const { item } of matched) {
    let group = groups.get(item.computer);
    if (!group) { group = { computer: item.computer, label: item.computerLabel, items: [] }; groups.set(item.computer, group); }
    group.items.push({ ...item, ...(item.screen ? { detail: { kind: "screen" as const, text: item.screen.trim() } } : {}) });
  }
  return [...groups.values()].sort((a, b) => indexOf(computerOrder, a.computer) - indexOf(computerOrder, b.computer));
}

const indexOf = (list: readonly string[], value: string) => {
  const at = list.indexOf(value);
  return at === -1 ? list.length : at;
};

/** A screen line cut to show the match: "…the text around deploy:preview". */
export function snippet(line: string, query: string, lead = 24): string {
  const text = line.trim();
  const at = query.trim() ? text.toLowerCase().indexOf(query.trim().toLowerCase()) : -1;
  return at > lead + 8 ? `…${text.slice(at - lead)}` : text;
}
