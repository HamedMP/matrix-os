import { useEffect, useEffectEvent } from "react";

/**
 * Hamed 2026-12-13: ⌥1–⌥8 select the Nth computer in the sidebar, ⌥9 the last one and ⌥0 all computers, the way
 * ⌘1–⌘9 switch tabs. Reads the physical digit (`event.code`), since Option+digit types a symbol on macOS.
 */
export function computerNumberKey(event: Pick<KeyboardEvent, "altKey" | "metaKey" | "ctrlKey" | "shiftKey" | "code">): number | "all" | null {
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return null;
  const match = /^(?:Digit|Numpad)([0-9])$/.exec(event.code);
  if (!match) return null;
  const digit = Number(match[1]);
  return digit === 0 ? "all" : digit;
}

export function useComputerNumberKeys(computerIds: readonly string[], onSelect: (computerId: string | "all") => void): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const key = computerNumberKey(event);
    if (key === null) return;
    const target = key === "all" ? "all" : key === 9 ? computerIds.at(-1) : computerIds[key - 1];
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(target);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
}
