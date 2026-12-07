// Pure Studio view model (ENG-732, spec 2770): grouping terminals under projects,
// status counts, relative times and tab keyboard shortcuts. No React, no stores.
import type { Project } from "../../stores/board";
import type { ShellSessionSummary, ShellVisualStatus } from "../../stores/shell-sessions";

/** Orca's lucide stroke width for rail and chrome icons. */
export const ICON_STROKE = 1.75;

export const STATUS_LABEL: Record<ShellVisualStatus, string> = {
  running: "Working",
  waiting: "Needs you",
  finished: "Done",
  idle: "Idle",
};

export function sessionStatus(session: ShellSessionSummary): ShellVisualStatus {
  return session.agentVisualStatus ?? session.visualStatus ?? "idle";
}

/** Orca-style compact age: now, 5m, 3h, 2d. Empty for missing or future times. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

const GENERIC_NAMES = new Set(["terminal", "bash", "zsh", "sh", "shell"]);

export function shortPath(cwd?: string): string {
  if (!cwd) return "";
  const parts = cwd.replace(/\/+$/, "").split("/");
  return parts.slice(-2).join("/") || cwd;
}

export function sessionTitle(session: ShellSessionSummary): string {
  if (session.subtitle) return session.subtitle;
  if (!GENERIC_NAMES.has(session.name.trim().toLowerCase())) return session.name;
  const folder = session.cwd?.split("/").filter(Boolean).pop();
  return folder || session.name;
}

export interface StudioProjectGroup {
  key: string;
  slug?: string;
  name: string;
  sessions: ShellSessionSummary[];
  working: number;
  waiting: number;
}

const HOME_KEY = "home";
const MAX_SESSIONS = 60;
const MAX_GROUPS = 80;

/**
 * Live terminals grouped under their project (unknown or missing project goes
 * to Home). Home comes first when it has terminals; projects with terminals
 * come before empty ones; a query filters terminal titles and project names.
 */
export function groupSessionsByProject(
  projects: readonly Pick<Project, "id" | "slug" | "name">[],
  sessions: readonly ShellSessionSummary[],
  rawQuery = "",
): StudioProjectGroup[] {
  const query = rawQuery.trim().toLowerCase();
  const live = sessions
    .filter((s) => s.status !== "exited" && (!query || sessionTitle(s).toLowerCase().includes(query)))
    .sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0))
    .slice(0, MAX_SESSIONS);
  const home: StudioProjectGroup = { key: HOME_KEY, name: "Home", sessions: [], working: 0, waiting: 0 };
  const byKey = new Map<string, StudioProjectGroup>([[HOME_KEY, home]]);
  const ordered: StudioProjectGroup[] = [home];
  for (const project of projects) {
    const key = project.id ?? project.slug;
    if (byKey.has(key)) continue;
    const group: StudioProjectGroup = { key, slug: project.slug, name: project.name, sessions: [], working: 0, waiting: 0 };
    byKey.set(key, group);
    if (!byKey.has(project.slug)) byKey.set(project.slug, group);
    ordered.push(group);
  }
  for (const session of live) {
    const group = (session.projectId && byKey.get(session.projectId)) || home;
    group.sessions.push(session);
    const status = sessionStatus(session);
    if (status === "running") group.working += 1;
    if (status === "waiting") group.waiting += 1;
  }
  const visible = ordered.filter((g) => g.key === HOME_KEY
    ? g.sessions.length > 0
    : !query || g.name.toLowerCase().includes(query) || g.sessions.length > 0);
  const homeGroups = visible.filter((g) => g.key === HOME_KEY);
  const busy = visible.filter((g) => g.key !== HOME_KEY && g.sessions.length > 0);
  const empty = visible.filter((g) => g.key !== HOME_KEY && g.sessions.length === 0);
  return [...homeGroups, ...busy, ...empty].slice(0, MAX_GROUPS);
}

export function countStatuses(sessions: readonly ShellSessionSummary[]): { total: number; working: number; waiting: number } {
  let working = 0;
  let waiting = 0;
  let total = 0;
  for (const session of sessions) {
    if (session.status === "exited") continue;
    total += 1;
    const status = sessionStatus(session);
    if (status === "running") working += 1;
    if (status === "waiting") waiting += 1;
  }
  return { total, working, waiting };
}

export interface ShortcutKey {
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
}

export type StudioShortcut =
  | { type: "focus-tab"; tabId: string }
  | { type: "toggle-sidebar" }
  | { type: "toggle-right-panel" };

/**
 * Orca's tab shortcuts: Cmd+1..8 jumps to a tab, Cmd+9 to the last,
 * Cmd+Shift+[ / ] cycles, Cmd+B toggles the sidebar, Cmd+Alt+B the right panel.
 */
export function resolveStudioShortcut(
  event: ShortcutKey,
  tabIds: readonly string[],
  activeTabId: string | null,
): StudioShortcut | null {
  if (!event.metaKey || event.ctrlKey) return null;
  const key = event.key.toLowerCase();
  if (key === "b" && !event.shiftKey) return { type: event.altKey ? "toggle-right-panel" : "toggle-sidebar" };
  // Option+B on macOS reports "∫"; match it so Cmd+Alt+B still works.
  if (event.key === "∫" && event.altKey && !event.shiftKey) return { type: "toggle-right-panel" };
  if (event.altKey) return null;
  if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
    const target = event.key === "9" ? tabIds[tabIds.length - 1] : tabIds[Number(event.key) - 1];
    return target ? { type: "focus-tab", tabId: target } : null;
  }
  if (event.shiftKey && ["[", "]", "{", "}"].includes(event.key)) {
    const index = activeTabId ? tabIds.indexOf(activeTabId) : -1;
    if (index < 0 || tabIds.length < 2) return null;
    const step = event.key === "[" || event.key === "{" ? -1 : 1;
    return { type: "focus-tab", tabId: tabIds[(index + step + tabIds.length) % tabIds.length]! };
  }
  return null;
}

/** Stable hue (0-359) for a project's letter badge, derived from its name. */
export function projectBadgeHue(name: string): number {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return hash % 360;
}

/** Tab focus history for the titlebar back/forward arrows. */
export interface TabHistory {
  entries: string[];
  index: number;
}

export const EMPTY_TAB_HISTORY: TabHistory = { entries: [], index: -1 };
const MAX_HISTORY = 50;

/** Record a visit; navigating via back/forward to the current entry is a no-op. */
export function visitTab(history: TabHistory, tabId: string): TabHistory {
  if (history.entries[history.index] === tabId) return history;
  const entries = [...history.entries.slice(0, history.index + 1), tabId].slice(-MAX_HISTORY);
  return { entries, index: entries.length - 1 };
}

/** Step back (-1) or forward (+1), skipping tabs that have since closed. */
export function stepTabHistory(history: TabHistory, step: -1 | 1, openTabIds: readonly string[]): TabHistory | null {
  const open = new Set(openTabIds);
  for (let i = history.index + step; i >= 0 && i < history.entries.length; i += step) {
    if (open.has(history.entries[i]!)) return { entries: history.entries, index: i };
  }
  return null;
}

/** Settings nav groups in first-seen order, filtered by a label query. */
export function groupSettingsSections<T extends { id: string; label: string; group: string }>(
  sections: readonly T[],
  rawQuery = "",
  hiddenIds: readonly string[] = [],
): { group: string; items: T[] }[] {
  const query = rawQuery.trim().toLowerCase();
  const hidden = new Set(hiddenIds);
  const groups: { group: string; items: T[] }[] = [];
  for (const section of sections) {
    if (hidden.has(section.id)) continue;
    if (query && !section.label.toLowerCase().includes(query) && !section.group.toLowerCase().includes(query)) continue;
    let entry = groups.find((g) => g.group === section.group);
    if (!entry) groups.push(entry = { group: section.group, items: [] });
    entry.items.push(section);
  }
  return groups;
}

/** Toggle a key in a collapsed-keys list (kept as an array for serializable state). */
export function toggleKey(keys: readonly string[], key: string): string[] {
  const set = new Set(keys);
  if (set.has(key)) set.delete(key);
  else set.add(key);
  return [...set];
}
