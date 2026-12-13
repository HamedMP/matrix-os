import { useEffect, useEffectEvent } from "react";

/** Option+0 still opens all computers. Option+digits belongs to session tabs. */
export function computerNumberKey(event: Pick<KeyboardEvent, "altKey" | "metaKey" | "ctrlKey" | "shiftKey" | "code">): number | "all" | null {
  if (event.shiftKey) return null;
  const match = /^(?:Digit|Numpad)([0-9])$/.exec(event.code);
  if (!match) return null;
  const digit = Number(match[1]);
  if (digit === 0) return event.altKey && !event.ctrlKey && !event.metaKey ? "all" : null;
  return event.ctrlKey && event.metaKey && !event.altKey ? digit : null;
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
