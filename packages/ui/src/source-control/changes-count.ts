import { useEffect, useSyncExternalStore } from "react";

/**
 * The changed-file count per computer and project, for the right-panel strip's "Changes 3" (Figma 83.7). The Changes
 * panel publishes it whenever its status loads or changes; before the panel has opened, the strip asks once.
 */
const MAX_SCOPES = 64;
const counts = new Map<string, number>();
const asked = new Set<string>();
const listeners = new Set<() => void>();

const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function changesCountKey(computerId: string | null, projectPath: string | null): string {
  return `${computerId ?? ""}\u0000${projectPath ?? ""}`;
}

export function publishChangesCount(key: string, count: number): void {
  if (counts.get(key) === count) return;
  counts.delete(key);
  counts.set(key, count);
  // Bounded: the oldest scope goes first.
  while (counts.size > MAX_SCOPES) {
    const oldest = counts.keys().next().value;
    if (oldest === undefined) break;
    counts.delete(oldest);
  }
  notify();
}

/** The count for a scope; `load` runs once per scope when nothing has published it yet. Zero shows no count. */
/** `load` null: nothing to count (no project, or no git on that computer), so no count is shown. */
export function useChangesCount(key: string, load: (() => Promise<number>) | null): number | null {
  const count = useSyncExternalStore(subscribe, () => counts.get(key) ?? null, () => null);
  useEffect(() => {
    if (!load || counts.has(key) || asked.has(key)) return;
    asked.add(key);
    while (asked.size > MAX_SCOPES) {
      const oldest = asked.values().next().value;
      if (oldest === undefined) break;
      asked.delete(oldest);
    }
    load().then((value) => publishChangesCount(key, value), (error: unknown) => {
      // A failed read shows no count; opening the panel reads again and publishes.
      asked.delete(key);
      console.warn("[source-control] change count unavailable:", error instanceof Error ? error.name : "UnknownError");
    });
  }, [key, load]);
  return load && count ? count : null;
}

/** Tests only. */
export function resetChangesCountsForTests(): void {
  counts.clear();
  asked.clear();
}
