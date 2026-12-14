import { themePreferences, type ThemePreference } from "@mos/client/host";
import { useSyncExternalStore } from "react";

const storageKey = "mos.theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

const readPreference = (): ThemePreference => {
  const stored = window.localStorage.getItem(storageKey);
  return themePreferences.find((preference) => preference === stored) ?? "system";
};

let preference = readPreference();

const apply = () => {
  const dark = preference === "dark" || (preference === "system" && systemDark.matches);
  document.documentElement.classList.toggle("dark", dark);
  window.matrixDesktop?.setThemeSource(preference);
};

export const followTheme = () => {
  apply();
  systemDark.addEventListener("change", apply);
};

export const setThemePreference = (next: ThemePreference) => {
  preference = next;
  window.localStorage.setItem(storageKey, next);
  apply();
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useThemePreference = () => useSyncExternalStore(subscribe, () => preference);
