import { useEffect, type RefObject } from "react";

const CHAT_SEARCH_REQUEST = "matrix:chat-search-request";

/** The global keyboard owner offers Cmd/Ctrl-K to the active Chat first. */
export function requestChatSearchShortcut(): boolean {
  return !window.dispatchEvent(new Event(CHAT_SEARCH_REQUEST, { cancelable: true }));
}

/** Where the owner last pressed a pointer, recorded once for every scoped Chat (one capture listener per page). */
let lastPointerTarget: EventTarget | null = null;
let trackingPointer = false;
function trackPointer(): void {
  if (trackingPointer || typeof window === "undefined") return;
  trackingPointer = true;
  window.addEventListener("pointerdown", (event) => { lastPointerTarget = event.target; }, { capture: true, passive: true });
}

/**
 * Whether the owner is working inside `root`: keyboard focus is in it, or the last pointer press was. Before any
 * press (a restored window) the active Chat keeps the shortcut.
 */
function interactingWithin(root: HTMLElement | null): boolean {
  if (!root) return true;
  if (document.activeElement instanceof Node && document.activeElement !== document.body && root.contains(document.activeElement)) return true;
  return !(lastPointerTarget instanceof Node) || root.contains(lastPointerTarget);
}

/**
 * Only the active Chat claims a request; unmount/surface changes remove it. With `scope`, the Chat claims it only
 * while the owner is working in that window, so a click on the wallpaper (which leaves the window manager's last
 * window "active") gives Cmd/Ctrl-K back to the global palette.
 */
export function useChatSearchShortcut(active: boolean, onSearch: () => void, scope?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!active) return;
    if (scope) trackPointer();
    const openSearch = (event: Event) => {
      if (event.defaultPrevented) return;
      if (scope && !interactingWithin(scope.current)) return;
      event.preventDefault();
      onSearch();
    };
    window.addEventListener(CHAT_SEARCH_REQUEST, openSearch);
    return () => window.removeEventListener(CHAT_SEARCH_REQUEST, openSearch);
  }, [active, onSearch, scope]);
}

export function chatSearchShortcutLabel(platform = typeof navigator === "undefined" ? "" : navigator.platform): string {
  return /^(Mac|iPhone|iPad|iPod)/i.test(platform) ? "⌘K" : "Ctrl+K";
}
