import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export const RETIRE_UNDO_MS = 5_000;
/** Retired keys tracked per session (oldest dropped first). */
const RETIRED_HIDDEN_CAP = 100;

interface PendingRetire { key: string; label: string; timer: ReturnType<typeof setTimeout>; commit: () => Promise<void> }

/**
 * A retire the UI is hiding. `committedAt` is null while the 5 s window is open; once the server confirms it is the
 * client time of that confirmation. A committed retire hides the rabbit only in data fetched before that moment, so
 * a stale list never flickers it back, and a fresher list that still has it (restored elsewhere) shows it again.
 */
export interface HiddenRetire { key: string; committedAt: number | null }

/** Whether a rabbit should be hidden, given when its computer's current list was requested. */
export function isRetireHidden(entry: HiddenRetire | undefined, listRequestedAt: number | undefined): boolean {
  if (!entry) return false;
  if (entry.committedAt === null) return true;
  return listRequestedAt === undefined || listRequestedAt < entry.committedAt;
}

/**
 * Coyote time for Retire (quality bar §8): the item hides at once, the server
 * call goes out when the 5 s window closes (or when the view unmounts), and a
 * rejected call brings the item back with an error. Local state clears only
 * after the server confirms.
 */
export function useRetireUndo(onSettled: () => void, now: () => number = Date.now) {
  const pending = useRef(new Map<string, PendingRetire>());
  const [hidden, setHidden] = useState<readonly HiddenRetire[]>([]);
  const [toast, setToast] = useState<{ key: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const flush = useCallback(async (key: string) => {
    const entry = pending.current.get(key);
    if (!entry) return;
    pending.current.delete(key);
    clearTimeout(entry.timer);
    setToast((current) => current?.key === key ? null : current);
    try {
      await entry.commit();
      const committedAt = now();
      setHidden((current) => current.map((value) => value.key === key ? { key, committedAt } : value));
      onSettled();
    } catch (failure: unknown) {
      console.warn("[rabbits] retire failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(`${entry.label} couldn't be retired. It's back in your rabbits.`);
      setHidden((current) => current.filter((value) => value.key !== key));
    }
  }, [onSettled, now]);

  const retire = useCallback((key: string, label: string, commit: () => Promise<void>) => {
    if (pending.current.has(key)) return;
    const timer = setTimeout(() => { void flush(key); }, RETIRE_UNDO_MS);
    pending.current.set(key, { key, label, timer, commit });
    setHidden((current) => [...current.filter((value) => value.key !== key), { key, committedAt: null }].slice(-RETIRED_HIDDEN_CAP));
    setToast({ key, label });
    setError(null);
  }, [flush]);

  const undo = useCallback((key: string) => {
    const entry = pending.current.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.current.delete(key);
    setHidden((current) => current.filter((value) => value.key !== key));
    setToast(null);
  }, []);

  useEffect(() => {
    const entries = pending.current;
    // Navigating away sends what is still pending instead of dropping it.
    return () => { for (const key of [...entries.keys()]) void flush(key); };
  }, [flush]);

  const dismissError = useCallback(() => setError(null), []);
  // Stable between changes, so a host can share it (Agents keeps it above its tab switch) without re-rendering.
  return useMemo(() => ({ hidden, toast, error, retire, undo, dismissError }), [hidden, toast, error, retire, undo, dismissError]);
}

export type RabbitRetireUndo = ReturnType<typeof useRetireUndo>;

/** The rows a gallery shows: every row except retires still hidden for the list each computer returned. */
export function visibleRabbitRows<Row extends { computerId: string; rabbitId: string }>(
  rows: readonly Row[], slices: ReadonlyArray<{ computerId: string; requestedAt?: number }>, hidden: readonly HiddenRetire[],
): Row[] {
  if (hidden.length === 0) return [...rows];
  const byKey = new Map(hidden.map((entry) => [entry.key, entry]));
  const requestedAt = new Map(slices.map((slice) => [slice.computerId, slice.requestedAt]));
  return rows.filter((row) => !isRetireHidden(byKey.get(`${row.computerId}:${row.rabbitId}`), requestedAt.get(row.computerId)));
}
