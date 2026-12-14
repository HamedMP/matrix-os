import { cssDeclarations, resolve } from "./engine";
import { createThemeStore, localThemeStorage } from "./store";

export const themeStore = createThemeStore(localThemeStorage);

export function applyBeforePaint() {
  const root = document.documentElement;
  const mode = root.classList.contains("dark") ? "dark" : "light";
  const theme = themeStore.current();
  const declarations = cssDeclarations(resolve(theme, mode));
  for (const [name, value] of Object.entries(declarations)) root.style.setProperty(name, value);
  root.dataset.density = theme.interface?.density ?? "comfortable";
}
