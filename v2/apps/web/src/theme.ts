import { themePreferences, type ThemePreference } from "@mos/client/host";
import { useSyncExternalStore } from "react";

import { applyBeforePaint, interfaceStore, themeStore } from "./appearance/apply";

const storageKey = "mos.theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

const readPreference = (): ThemePreference => {
  let stored: string | null;
  try {
    stored = window.localStorage.getItem(storageKey);
  } catch (error) {
    if (error instanceof DOMException) return "system";
    throw error;
  }
  return themePreferences.find((preference) => preference === stored) ?? "system";
};

let preference = readPreference();

const apply = () => {
  const dark = preference === "dark" || (preference === "system" && systemDark.matches);
  document.documentElement.classList.toggle("dark", dark);
  applyBeforePaint();
  window.matrixDesktop?.setThemeSource(preference);
};

export const followTheme = () => {
  apply();
  themeStore.subscribe(applyBeforePaint);
  interfaceStore.subscribe(applyBeforePaint);
  systemDark.addEventListener("change", apply);
};

export const setThemePreference = (next: ThemePreference) => {
  preference = next;
  try {
    window.localStorage.setItem(storageKey, next);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    console.warn("Could not save the color mode.");
  }
  apply();
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useThemePreference = () => useSyncExternalStore(subscribe, () => preference);
