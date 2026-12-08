import { useCallback, useEffect, useRef, useState } from "react";

export const RETIRE_UNDO_MS = 5_000;

interface PendingRetire { key: string; label: string; timer: ReturnType<typeof setTimeout>; commit: () => Promise<void> }

/**
 * Coyote time for Retire (quality bar §8): the item hides at once, the server
 * call goes out when the 5 s window closes (or when the view unmounts), and a
 * rejected call brings the item back with an error. Local state clears only
 * after the server confirms.
 */
export function useRetireUndo(onSettled: () => void) {
  const pending = useRef(new Map<string, PendingRetire>());
  const [hidden, setHidden] = useState<readonly string[]>([]);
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
      // Stays hidden until the refreshed list no longer has it (see `forget`), so it never flickers back.
      onSettled();
    } catch (failure: unknown) {
      console.warn("[rabbits] retire failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(`${entry.label} couldn't be retired. It's back in your rabbits.`);
      setHidden((current) => current.filter((value) => value !== key));
    }
  }, [onSettled]);

  /** Drops hidden keys the current list no longer contains (their retire is confirmed by a refresh). */
  const forget = useCallback((present: ReadonlySet<string>) => {
    setHidden((current) => {
      const next = current.filter((key) => present.has(key) || pending.current.has(key));
      return next.length === current.length ? current : next;
    });
  }, []);

  const retire = useCallback((key: string, label: string, commit: () => Promise<void>) => {
    if (pending.current.has(key)) return;
    const timer = setTimeout(() => { void flush(key); }, RETIRE_UNDO_MS);
    pending.current.set(key, { key, label, timer, commit });
    setHidden((current) => [...current, key]);
    setToast({ key, label });
    setError(null);
  }, [flush]);

  const undo = useCallback((key: string) => {
    const entry = pending.current.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.current.delete(key);
    setHidden((current) => current.filter((value) => value !== key));
    setToast(null);
  }, []);

  useEffect(() => {
    const entries = pending.current;
    // Navigating away sends what is still pending instead of dropping it.
    return () => { for (const key of [...entries.keys()]) void flush(key); };
  }, [flush]);

  return { hidden, toast, error, retire, undo, forget, dismissError: () => setError(null) };
}
