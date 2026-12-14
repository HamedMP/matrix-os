import { useSyncExternalStore } from "react";

export type Modifier = "⌘" | "⌥" | "⌃" | "⌘⌃" | "⌘⌥";
export type BindingGroup = "place" | "computer";

const defaults: Record<BindingGroup, Modifier> = { place: "⌘", computer: "⌘⌃" };

const storageKey = "mos.keymap";
const listeners = new Set<() => void>();

const read = (): Record<BindingGroup, Modifier> => {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "{}");
    return typeof stored === "object" && stored !== null ? { ...defaults, ...stored } : defaults;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return defaults;
  }
};

let bindings = read();

export const modifierOf = (event: KeyboardEvent) =>
  `${event.metaKey ? "⌘" : ""}${event.ctrlKey ? "⌃" : ""}${event.altKey ? "⌥" : ""}${event.shiftKey ? "⇧" : ""}`;

export const binding = (group: BindingGroup) => bindings[group];

export const setBinding = (group: BindingGroup, modifier: Modifier) => {
  bindings = { ...bindings, [group]: modifier };
  window.localStorage.setItem(storageKey, JSON.stringify(bindings));
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useBindings = () => useSyncExternalStore(subscribe, () => bindings);

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
