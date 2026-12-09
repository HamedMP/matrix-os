import { createContext, useContext, useEffect, type RefObject } from "react";

/** The Discover window's root element; shortcuts fire only for keys pressed inside it. */
export const DiscoverScopeContext = createContext<RefObject<HTMLElement | null> | null>(null);

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * A single-key shortcut (R42) that fires only inside `scope` (the focused Discover window:
 * a hidden tab or minimised window cannot hold focus), when focus is not in a text field and
 * no modifier is held.
 */
export function useSingleKeyShortcut(key: string, action: () => void, enabled: boolean): void {
  const scope = useContext(DiscoverScopeContext);
  useEffect(() => {
    if (!enabled || !scope) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (!(event.target instanceof Node) || !scope.current?.contains(event.target)) return;
      if (event.key.toLowerCase() !== key || typingTarget(event.target)) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, action, enabled, scope]);
}
