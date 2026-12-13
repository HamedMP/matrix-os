import { useEffect, useEffectEvent } from "react";
import { defaults, reloadBindings, type Bindings } from "../library/keys/preferences.js";
import { libraryAction, type KeyInput } from "../library/keys/shortcuts.js";

/** Compatibility for hosts that still mount just the computer keys. Library dispatches all groups together. */
export function computerNumberKey(event: KeyInput, bindings: Bindings = defaults): number | "all" | null {
  const code = event.code?.replace(/^Numpad/, "Digit");
  const action = libraryAction({ ...event, code, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
    altKey: event.altKey, shiftKey: event.shiftKey, isComposing: event.isComposing }, bindings);
  if (action?.type !== "machine") return null;
  return action.i < 0 ? "all" : action.i + 1;
}

export function useComputerNumberKeys(computerIds: readonly string[], onSelect: (computerId: string | "all") => void): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat) return;
    const key = computerNumberKey(event, reloadBindings());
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
