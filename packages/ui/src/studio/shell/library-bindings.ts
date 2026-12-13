import { useSyncExternalStore } from "react";
import { changeBinding, defaults, modifiers, type Bindings, type Modifier } from "./library-navigation.js";

const storageKey = "studio.library.shortcuts.v1";
const refresh = "studio-library-keys";
function read() {
  try {
    return localStorage.getItem(storageKey);
  } catch (error) {
    console.warn("Studio keyboard settings unavailable", error instanceof Error ? error.name : "Storage");
    return null;
  }
}
export function parseBindings(raw: string | null): Bindings {
  if (!raw) return defaults;
  try {
    const data = JSON.parse(raw);
    const valid = (Object.keys(defaults) as (keyof Bindings)[]).every((key) => modifiers.includes(data?.[key]));
    if (valid && new Set([data.top, data.left, data.computer, data.space]).size === 4 && data.directory !== "Meta") return data;
  } catch (error) {
    console.warn("Ignoring invalid Studio shortcuts", error instanceof Error ? error.name : "JSON");
  }
  return defaults;
}
function subscribe(fn: () => void) {
  window.addEventListener("storage", fn);
  window.addEventListener(refresh, fn);
  return () => {
    window.removeEventListener("storage", fn);
    window.removeEventListener(refresh, fn);
  };
}
export function useLibraryBindings() {
  return parseBindings(useSyncExternalStore(subscribe, read, () => null));
}
export function saveBinding(row?: keyof Bindings, next?: Modifier) {
  try {
    const value = row && next ? changeBinding(parseBindings(read()), row, next) : defaults;
    localStorage.setItem(storageKey, JSON.stringify(value));
    window.dispatchEvent(new Event(refresh));
    return true;
  } catch (error) {
    console.warn("Studio keyboard settings not saved", error instanceof Error ? error.name : "Storage");
    return false;
  }
}
export const modifierLabel = (value: string) =>
  value.replace("Meta", "⌘").replace("Ctrl", "⌃").replace("Alt", "⌥").replaceAll("+", "");
