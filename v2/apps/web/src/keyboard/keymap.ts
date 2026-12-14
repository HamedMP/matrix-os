import { useSyncExternalStore } from "react";
import { z } from "zod";

import {
  assignModifier,
  defaultBindings,
  modifiers,
  type BindingGroup,
  type Bindings,
  type Modifier,
} from "./modifiers";

export type { BindingGroup, Modifier } from "./modifiers";

const Stored = z.object({
  place: z.enum(modifiers).default(defaultBindings.place),
  computer: z.enum(modifiers).default(defaultBindings.computer),
  session: z.enum(modifiers).default(defaultBindings.session),
});

const storageKey = "mos.keymap";
const listeners = new Set<() => void>();

const read = (): Bindings => {
  try {
    const parsed = Stored.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "{}"));
    if (!parsed.success) return defaultBindings;
    const { place, computer, session } = parsed.data;
    return new Set([place, computer, session]).size === 3 ? parsed.data : defaultBindings;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return defaultBindings;
  }
};

let bindings = read();

const publish = (next: Bindings) => {
  bindings = next;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    console.warn("Could not save keyboard shortcuts.");
  }
  for (const listener of listeners) listener();
};

export const modifierOf = (event: KeyboardEvent) =>
  `${event.metaKey ? "⌘" : ""}${event.ctrlKey ? "⌃" : ""}${event.altKey ? "⌥" : ""}${event.shiftKey ? "⇧" : ""}`;

export const binding = (group: BindingGroup) => bindings[group];

export const setBinding = (group: BindingGroup, modifier: Modifier) => {
  const result = assignModifier(bindings, group, modifier);
  publish(result.bindings);
  return result.swapped;
};

export const resetBindings = () => publish(defaultBindings);

export const macDesktop = window.matrixDesktop?.platform === "darwin";

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useBindings = () => useSyncExternalStore(subscribe, () => bindings);

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
