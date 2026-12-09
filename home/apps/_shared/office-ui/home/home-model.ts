/**
 * Pure derivations of the office home (spec 2788 HOME-2, HOME-3): the nav
 * entries, the Continue item, the card lines and the optimistic pin state.
 * Shared by the Docs and Sheets homes and their tests.
 */
import type { OfficeHomeCounts, OfficeHomeItem } from "../../matrix-os";

export type HomeSection = "home" | "recent" | "pinned" | "shared" | "org" | "templates" | "trash";

export interface HomeNavEntry {
  id: HomeSection;
  label: string;
  /** Shown only when the server counted it; an unknown count shows nothing, never 0. */
  count: number | null;
}

/**
 * The left nav of H.1/H.2. Shared with me and Org depend on WS-11: while the
 * server cannot count them (null) the entries are hidden, not shown as zero.
 * Trash never shows a count (H.1); it is hidden until WS-9 provides it.
 */
export function homeNavEntries(counts: OfficeHomeCounts | null): HomeNavEntry[] {
  const entries: HomeNavEntry[] = [
    { id: "home", label: "Home", count: null },
    { id: "recent", label: "Recent", count: null },
    { id: "pinned", label: "Pinned", count: counts?.pinned ?? null },
  ];
  if (counts?.shared != null) entries.push({ id: "shared", label: "Shared with me", count: counts.shared });
  if (counts?.org != null) entries.push({ id: "org", label: "Org", count: counts.org });
  entries.push({ id: "templates", label: "Templates", count: null });
  if (counts?.trash != null) entries.push({ id: "trash", label: "Trash", count: null });
  return entries;
}

/** The item to continue: the most recently opened file that still exists. */
export function continueItem(items: readonly OfficeHomeItem[]): OfficeHomeItem | null {
  let best: OfficeHomeItem | null = null;
  for (const item of items) {
    if (item.state !== "ok") continue;
    if (best === null || item.lastOpenedAt > best.lastOpenedAt) best = item;
  }
  return best;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "just now", "5 min ago", "2h ago", "yesterday", "Mon", "Dec 2". */
export function relativeTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const age = now.getTime() - at.getTime();
  if (Number.isNaN(age)) return "";
  if (age < MINUTE) return "just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY && at.getDate() === now.getDate()) return `${Math.floor(age / HOUR)}h ago`;
  const days = Math.floor((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 1) return "yesterday";
  if (days < 7) return WEEKDAYS[at.getDay()] as string;
  return `${MONTHS[at.getMonth()]} ${at.getDate()}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The Continue card line: "Edited 2 h ago in Matrix home · Background, paragraph 7" (HOME-3). */
export function continueLine(item: OfficeHomeItem, now: Date): string {
  const when = item.lastEditedAt ?? item.lastOpenedAt;
  const verb = item.lastEditedAt ? "Edited" : "Opened";
  const by = item.lastEditedAt && item.lastEditedBy && item.lastEditedBy.kind !== "owner" ? ` by ${item.lastEditedBy.label}` : "";
  const parts = [`${verb} ${relativeTime(when, now)}${by} in ${item.sourceLabel}`];
  if (item.anchor) parts.push(item.anchor.label);
  return parts.join(" · ");
}

/** "1 revision", "3 revisions"; null when the count is unknown (never "0 revisions" for a failed describe). */
export function revisionChip(count: number | null): string | null {
  if (count === null || count === 0) return null;
  return count === 1 ? "1 revision" : `${count} revisions`;
}

/** The card subline: "Matrix home · 2h ago". */
export function cardLine(item: OfficeHomeItem, now: Date): string {
  return `${item.sourceLabel} · ${relativeTime(item.lastOpenedAt, now)}`;
}

// -------------------------------------------------------------- optimistic pins

/** A pin the owner asked for that the server has not confirmed yet, or that conflicted. */
export interface PendingPin { id: string; pinned: boolean; conflict: boolean }

/** The items with the owner's pending pin choices applied, so the choice stays visible until settled. */
export function withPendingPins(items: readonly OfficeHomeItem[], pending: readonly PendingPin[], now: Date): OfficeHomeItem[] {
  if (pending.length === 0) return [...items];
  return items.map((item) => {
    const choice = pending.find((entry) => entry.id === item.id);
    if (!choice) return item;
    return { ...item, pinnedAt: choice.pinned ? (item.pinnedAt ?? now.toISOString()) : null };
  });
}

/** Pinned items, newest pin first. */
export function pinnedItems(items: readonly OfficeHomeItem[]): OfficeHomeItem[] {
  return items.filter((item) => item.pinnedAt !== null).sort((a, b) => (b.pinnedAt as string).localeCompare(a.pinnedAt as string));
}

/** What an Ask a rabbit request starts from (HOME-7): a Home file (drafted on an unsaved copy) or a template. */
export type RabbitSource = { kind: "file"; item: OfficeHomeItem } | { kind: "template"; id: string };

const words = (value: string) => ` ${value.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * The file or template a request names, e.g. "Redline the Acme MSA" and `Acme MSA.docx`: the longest
 * whole-word file name among `files` (pinned first, then recent; the first wins a tie), else a template
 * label, else null (a blank start).
 */
export function rabbitSource(prompt: string, files: readonly OfficeHomeItem[], templates: readonly { id: string; label: string }[]): RabbitSource | null {
  const text = words(prompt);
  let best: OfficeHomeItem | null = null;
  for (const item of files) {
    const name = words(item.name);
    if (name.length > 4 && text.includes(name) && (best === null || name.length > words(best.name).length)) best = item;
  }
  if (best !== null) return { kind: "file", item: best };
  const template = templates.find((entry) => words(entry.label).length > 4 && text.includes(words(entry.label)));
  return template ? { kind: "template", id: template.id } : null;
}
