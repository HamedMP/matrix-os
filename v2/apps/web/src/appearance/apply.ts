import "./interface.css";

import { cssDeclarations, resolve } from "./engine";
import { createInterfaceStore, effectiveInterface, localPreferenceStorage } from "./interface";
import { createThemeStore, localThemeStorage } from "./store";

export const themeStore = createThemeStore(localThemeStorage);
export const interfaceStore = createInterfaceStore(localPreferenceStorage);

export function applyBeforePaint() {
  const root = document.documentElement;
  const mode = root.classList.contains("dark") ? "dark" : "light";
  const theme = themeStore.current();
  const preferences = interfaceStore.getSnapshot();
  const effective = effectiveInterface(theme, preferences);
  const declarations = cssDeclarations(resolve({ ...theme, interface: effective }, mode));
  for (const [name, value] of Object.entries(declarations)) root.style.setProperty(name, value);
  root.dataset.density = effective.density;
  root.dataset.textSize = String(preferences.textSize);
  root.dataset.statusBar = preferences.statusBar ? "shown" : "hidden";
  root.dataset.motion = preferences.motion;
}
