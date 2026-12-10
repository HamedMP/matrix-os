import type { Tab } from "./terminal-layout";

/**
 * A setup Terminal (ephemeral) ends its server tabs when it closes. A view switch (Web Desktop, Web
 * Canvas, Studio) also unmounts it while its window stays open, so it parks its tabs here instead, keyed
 * by window id, and the next mount for that window takes them back. Anything not taken back within the
 * TTL is ended as before. Bounded: the oldest parked terminal is ended first.
 */
export interface ParkedEphemeralTerminal {
  tabs: Tab[];
  activeTabId: string | null;
}

interface Entry extends ParkedEphemeralTerminal {
  end: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export const PARKED_TERMINAL_TTL_MS = 60_000;
const MAX_PARKED = 8;
const parked = new Map<string, Entry>();

export function parkEphemeralTerminal(windowId: string, terminal: ParkedEphemeralTerminal, end: () => void): void {
  const existing = parked.get(windowId);
  if (existing) {
    clearTimeout(existing.timer);
    parked.delete(windowId);
  }
  if (parked.size >= MAX_PARKED) {
    const [oldestId, oldest] = parked.entries().next().value!;
    clearTimeout(oldest.timer);
    parked.delete(oldestId);
    oldest.end();
  }
  const timer = setTimeout(() => {
    if (parked.get(windowId)?.timer !== timer) return;
    parked.delete(windowId);
    end();
  }, PARKED_TERMINAL_TTL_MS);
  parked.set(windowId, { ...terminal, end, timer });
}

/** Takes back a parked terminal for this window, or null. The caller now owns ending its tabs. */
export function reclaimEphemeralTerminal(windowId: string): ParkedEphemeralTerminal | null {
  const entry = parked.get(windowId);
  if (!entry) return null;
  clearTimeout(entry.timer);
  parked.delete(windowId);
  return { tabs: entry.tabs, activeTabId: entry.activeTabId };
}

export function resetParkedEphemeralTerminalsForTests(): void {
  for (const entry of parked.values()) clearTimeout(entry.timer);
  parked.clear();
}
