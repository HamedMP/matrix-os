/**
 * True on a phone-width window (Web Mobile, Figma M10.4), where Mail shows
 * one column with a large title and taller rows. Follows the CSS breakpoint
 * in styles.css; false where `matchMedia` is missing (tests, old hosts).
 */
import { useCallback, useSyncExternalStore } from "react";

export const COMPACT_QUERY = "(max-width: 520px)";

function media(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(COMPACT_QUERY) : null;
}

export function useCompact(): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const list = media();
    if (!list) return () => undefined;
    list.addEventListener("change", notify);
    return () => list.removeEventListener("change", notify);
  }, []);
  return useSyncExternalStore(subscribe, () => media()?.matches ?? false, () => false);
}
