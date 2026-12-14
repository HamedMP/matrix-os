import { useSyncExternalStore } from "react";
import { z } from "zod";

export const Mode = z.enum(["studio", "desktop"]);
export type Mode = z.infer<typeof Mode>;

const storageKey = "mos.mode";
const listeners = new Set<() => void>();

const read = (): Mode => {
  const parsed = Mode.safeParse(window.localStorage.getItem(storageKey));
  return parsed.success ? parsed.data : "studio";
};

let mode = read();

export const currentMode = () => mode;

export const setMode = (next: Mode) => {
  if (next === mode) return;
  mode = next;
  window.localStorage.setItem(storageKey, next);
  for (const listener of listeners) listener();
};

export const toggleMode = () => setMode(mode === "studio" ? "desktop" : "studio");

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useMode = () => useSyncExternalStore(subscribe, () => mode);
