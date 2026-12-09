import { useEffect, useState } from "react";

/**
 * Shows `on` only after `delayMs`, so short blips never flash (M3.11 grace,
 * M3.13 skeleton). Each period of `on` gets its own delay.
 */
export function useAfter(on: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [on, delayMs]);
  return on && shown;
}
