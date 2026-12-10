import { useCallback, useSyncExternalStore } from "react";

/**
 * Which sidebar groups (computers, projects, Terminals/Chats/Agents) are collapsed, shared by Web and Electron Studio
 * and kept across reloads (Hamed 2026-12-09). Only collapsed keys are stored; the newest MAX_COLLAPSED win.
 */
const STORAGE_KEY = "matrix.studio.sidebar.collapsed.v1";
export const MAX_COLLAPSED = 300;
const MAX_KEY_LENGTH = 512;

type Collapsed = Readonly<Record<string, true>>;

function read(): Collapsed {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, true> = {};
    for (const [key, value] of Object.entries(parsed).slice(-MAX_COLLAPSED)) {
      if (value === true && key.length <= MAX_KEY_LENGTH) out[key] = true;
    }
    return out;
  } catch (err: unknown) {
    console.warn("[studio] sidebar groups not restored", err instanceof Error ? err.name : "unknown");
    return {};
  }
}

let current: Collapsed = read();
const listeners = new Set<() => void>();

function write(next: Collapsed): void {
  current = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch (err: unknown) {
    console.warn("[studio] sidebar groups not saved", err instanceof Error ? err.name : "unknown");
  }
  for (const listener of [...listeners]) listener();
}

/** Collapses an open group or opens a collapsed one; the newest collapse goes last, so the cap drops the oldest. */
export function toggleSidebarGroup(key: string): void {
  if (!key || key.length > MAX_KEY_LENGTH) return;
  const next: Record<string, true> = { ...current };
  if (next[key]) delete next[key];
  else next[key] = true;
  const keys = Object.keys(next);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_COLLAPSED))) delete next[old];
  write(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** For both hosts' sidebars: the collapsed groups (for buildSessionTree's `collapsed`) and the chevron toggle. */
export function useSidebarCollapsed(): [Collapsed, (key: string) => void] {
  const collapsed = useSyncExternalStore(subscribe, () => current, () => current);
  const toggle = useCallback((key: string) => toggleSidebarGroup(key), []);
  return [collapsed, toggle];
}
