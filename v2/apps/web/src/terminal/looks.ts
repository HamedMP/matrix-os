import { Hex, type DisplayFacts } from "@mos/contracts";
import type { ITheme } from "@xterm/xterm";
import { useSyncExternalStore } from "react";
import { z } from "zod";

const LookId = z.enum(["matrix-light", "matrix-night", "paper", "midnight"]);
export type LookId = z.infer<typeof LookId>;

const TerminalLook = z.strictObject({
  id: LookId,
  name: z.string().max(40),
  order: z.int(),
  scheme: z.enum(["light", "dark"]),
  background: Hex,
  foreground: Hex,
  cursor: Hex,
  selection: Hex,
  ansi: z.array(Hex).length(16),
});
export type TerminalLook = z.infer<typeof TerminalLook>;

export const looks: readonly TerminalLook[] = Object.values(
  import.meta.glob("./looks/*.json", { eager: true, import: "default" }),
)
  .map((data) => TerminalLook.parse(data))
  .toSorted((a, b) => a.order - b.order);

const Preference = z.strictObject({ look: LookId, followApp: z.boolean(), chosen: z.boolean() });
type Preference = z.infer<typeof Preference>;

const storageKey = "mos.terminal-look";
const listeners = new Set<() => void>();
const fallback: Preference = { look: "matrix-light", followApp: true, chosen: false };

const read = (): Preference => {
  try {
    const parsed = Preference.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : fallback;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return fallback;
  }
};

let preference = read();
let appDark = document.documentElement.classList.contains("dark");

const notify = () => {
  for (const listener of listeners) listener();
};

new MutationObserver(() => {
  const dark = document.documentElement.classList.contains("dark");
  if (dark === appDark) return;
  appDark = dark;
  notify();
}).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

export const setLookPreference = (next: Partial<Preference>) => {
  preference = { ...preference, ...next };
  window.localStorage.setItem(storageKey, JSON.stringify(preference));
  notify();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useLookPreference = () => useSyncExternalStore(subscribe, () => preference);

export const lookPreference = () => preference;

const byId = (id: LookId) => looks.find((look) => look.id === id) ?? looks[0];

export const activeLook = (): TerminalLook | undefined => {
  if (!preference.followApp) return byId(preference.look);
  const chosen = byId(preference.look);
  if (chosen && chosen.scheme === (appDark ? "dark" : "light")) return chosen;
  return byId(appDark ? "matrix-night" : "matrix-light");
};

let cachedKey = "";
let cachedLook: TerminalLook | undefined;
const snapshot = () => {
  const look = activeLook();
  const key = look?.id ?? "";
  if (key !== cachedKey) {
    cachedKey = key;
    cachedLook = look;
  }
  return cachedLook;
};

export const useActiveLook = () => useSyncExternalStore(subscribe, snapshot);

const ansiNames = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

export const xtermTheme = (look: TerminalLook): ITheme => ({
  background: look.background,
  foreground: look.foreground,
  cursor: look.cursor,
  cursorAccent: look.background,
  selectionBackground: look.selection,
  ...Object.fromEntries(ansiNames.map((name, index) => [name, look.ansi[index]])),
});

export const displayFacts = (look: TerminalLook, cell: readonly [number, number]): DisplayFacts => ({
  fg: look.foreground,
  bg: look.background,
  cursor: look.cursor,
  cell: [Math.min(512, Math.max(1, Math.round(cell[0]))), Math.min(512, Math.max(1, Math.round(cell[1])))],
});
