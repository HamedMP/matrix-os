import { useCallback, useEffect, useRef, useState } from "react";

export const AUTOSAVE_DEBOUNCE_MS = 600;

/**
 * Per-key debounced saves (R15 autosave). The latest value per key wins; `flush` sends
 * everything pending now (before submit). A failed save keeps the value pending and
 * reports it, so a typed answer is never silently dropped.
 */
export function useKeyedAutosave<T>(save: (key: string, value: T) => Promise<void>, delayMs = AUTOSAVE_DEBOUNCE_MS) {
  const pending = useRef(new Map<string, T>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(0);

  const send = useCallback(async (key: string) => {
    if (!pending.current.has(key)) return;
    const value = pending.current.get(key) as T;
    pending.current.delete(key);
    setSaving((n) => n + 1);
    try {
      await save(key, value);
      setFailed(false);
    } catch (error: unknown) {
      console.warn("[discover] autosave failed", error instanceof Error ? error.name : "UnknownError");
      if (!pending.current.has(key)) pending.current.set(key, value);
      setFailed(true);
    } finally {
      setSaving((n) => n - 1);
    }
  }, [save]);

  const queue = useCallback((key: string, value: T) => {
    pending.current.set(key, value);
    const existing = timers.current.get(key);
    if (existing) clearTimeout(existing);
    timers.current.set(key, setTimeout(() => { timers.current.delete(key); void send(key); }, delayMs));
  }, [send, delayMs]);

  const flush = useCallback(async () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
    await Promise.all([...pending.current.keys()].map((key) => send(key)));
    return pending.current.size === 0;
  }, [send]);

  useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer); }, []);
  return { queue, flush, failed, saving: saving > 0 };
}
