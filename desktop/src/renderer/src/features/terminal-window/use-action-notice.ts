import { useCallback, useEffect, useRef, useState } from "react";

/** How long a notice about an action that did not take effect stays up. */
export const ACTION_NOTICE_MS = 6_000;

/**
 * A notice and its setter. One `transient` says is about a single action
 * clears itself after ACTION_NOTICE_MS, timed afresh each time it is shown.
 * `transient` must be stable (a module-level function).
 */
export function useActionNotice<T extends string>(transient: (notice: T) => boolean) {
  const [notice, setNotice] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((next: T | null) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = next !== null && transient(next)
      ? setTimeout(() => { timer.current = null; setNotice(null); }, ACTION_NOTICE_MS)
      : null;
    setNotice(next);
  }, [transient]);
  const dismiss = useCallback(() => show(null), [show]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return [notice, show, dismiss] as const;
}
