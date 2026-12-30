// Hover intent for address cards (spec 2772 S3): open after 300 ms of hover,
// stay open while the pointer travels to the card (200 ms overshoot grace).
import { useCallback, useEffect, useRef, useState } from "react";

export const HOVER_OPEN_DELAY_MS = 300;
export const HOVER_CLOSE_GRACE_MS = 200;

export function useHoverIntent<T>(options: { openDelayMs?: number; closeGraceMs?: number } = {}) {
  const openDelay = options.openDelayMs ?? HOVER_OPEN_DELAY_MS;
  const closeGrace = options.closeGraceMs ?? HOVER_CLOSE_GRACE_MS;
  const [open, setOpen] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const enter = useCallback((target: T) => {
    clear();
    timer.current = setTimeout(() => { timer.current = null; setOpen(target); }, openDelay);
  }, [openDelay]);
  const leave = useCallback(() => {
    clear();
    timer.current = setTimeout(() => { timer.current = null; setOpen(null); }, closeGrace);
  }, [closeGrace]);
  /** The pointer reached the card: keep it open. */
  const keep = useCallback(() => clear(), []);
  const close = useCallback(() => { clear(); setOpen(null); }, []);
  return { open, enter, leave, keep, close };
}
