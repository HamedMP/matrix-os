export const numberMods = ["Meta", "Alt", "Meta+Ctrl", "Ctrl"] as const;
export const directoryMods = ["Alt", "Ctrl", "Meta+Shift"] as const;
export const numberGroups = ["top", "left", "computer", "space"] as const;
export type NumberModifier = (typeof numberMods)[number];
export type DirectoryModifier = (typeof directoryMods)[number];
export type NumberGroup = (typeof numberGroups)[number];
export type Bindings = Readonly<Record<NumberGroup, NumberModifier> & { directory: DirectoryModifier }>;
export const defaults: Bindings = Object.freeze({
  top: "Meta",
  left: "Alt",
  computer: "Meta+Ctrl",
  space: "Ctrl",
  directory: "Alt",
});

const bindingKey = "studio.library.shortcuts.v1";
const previewPrefix = "studio.library.";
export const preferencesChanged = "studio-library-keys";

function readSetting(key: string): unknown {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch (error) {
    console.warn("Could not load Studio settings", error instanceof Error ? error.name : "Storage");
    return undefined;
  }
}

function saveSetting(key: string, value: unknown): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(preferencesChanged));
    return true;
  } catch (error) {
    console.warn("Could not save Studio settings", error instanceof Error ? error.name : "Storage");
    return false;
  }
}

function includes<T extends string>(choices: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (choices as readonly string[]).includes(value);
}

export function reloadBindings(): Bindings {
  const saved = readSetting(bindingKey);
  if (!saved || typeof saved !== "object") return defaults;
  const { top, left, computer, space, directory } = saved as Record<keyof Bindings, unknown>;
  if (!includes(numberMods, top) || !includes(numberMods, left) || !includes(numberMods, computer)
    || !includes(numberMods, space) || new Set([top, left, computer, space]).size !== numberGroups.length) return defaults;
  return { top, left, computer, space, directory: includes(directoryMods, directory) ? directory : defaults.directory };
}

export function changeBinding(current: Bindings, group: keyof Bindings, key: string): Bindings {
  if (group === "directory") {
    if (!includes(directoryMods, key)) return current;
    return { ...current, directory: key };
  }
  if (!includes(numberMods, key)) return current;
  const updated = { ...current, [group]: key };
  const clash = numberGroups.find((candidate) => current[candidate] === key);
  if (clash) updated[clash] = current[group];
  return updated;
}

export function saveBindings(bindings: Bindings): boolean {
  return saveSetting(bindingKey, bindings);
}

export function rebind(group: keyof Bindings, key: string, current = reloadBindings()): Bindings {
  const updated = changeBinding(current, group, key);
  return saveBindings(updated) ? updated : current;
}

export function resetBindings(): boolean {
  return saveBindings(defaults);
}

export function modifierLabel(value: string): string {
  return value.replace("Meta", "⌘").replace("Ctrl", "⌃").replace("Alt", "⌥").replace("Shift", "⇧").replaceAll("+", "");
}

export const directoryLetters = ["C", "P", "S"] as const;
export function placeKeys(bindings: Bindings = defaults): string[] {
  return directoryLetters.map((letter) => modifierLabel(bindings.directory) + letter);
}

export const layouts = ["Two lists", "Switcher", "Library"] as const;
export const views = ["All sessions", "Agents", "Terminals", "Chats"] as const;
export const groups = ["Status", "Project", "Computer", "Harness", "Account", "None", "Checkout"] as const;
export const statuses = ["All", "Needs you", "Working", "Idle", "Done", "Failed"] as const;

export interface LibraryMode {
  name: string;
  layout: (typeof layouts)[number];
  view: (typeof views)[number];
  group: (typeof groups)[number];
  status: (typeof statuses)[number];
}
export const example: LibraryMode = {
  name: "Branch review",
  layout: "Library",
  view: "Agents",
  group: "Checkout",
  status: "Needs you",
};
export const maxModeLength = 1500;
export const maxModes = 16;

export function parseMode(raw: string): LibraryMode {
  if (raw.length > maxModeLength) throw new Error("Keep the mode under 1,500 characters.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("Paste one JSON object. Check the commas and double quotes.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Paste one JSON object. Check the commas and double quotes.");
  }
  const spec = parsed as Record<string, unknown>;
  const { name, layout, view, group, status } = spec;
  if (typeof name !== "string" || !name.trim() || name.length > 32) throw new Error("Give the mode a name up to 32 characters.");
  if (Object.keys(spec).some((key) => !Object.hasOwn(example, key))) {
    throw new Error("Only name, layout, view, group and status are supported.");
  }
  if (!includes(layouts, layout)) throw new Error("Choose layout from " + layouts.join(", ") + ".");
  if (!includes(views, view)) throw new Error("Choose view from " + views.join(", ") + ".");
  if (!includes(groups, group)) throw new Error("Choose group from " + groups.join(", ") + ".");
  if (!includes(statuses, status)) throw new Error("Choose status from " + statuses.join(", ") + ".");
  return { name: name.trim(), layout, view, group, status };
}

export function savedModes(): LibraryMode[] {
  const stored = readSetting(previewPrefix + "modes");
  if (!Array.isArray(stored)) return [];
  return stored.slice(0, maxModes).flatMap((mode: unknown) => {
    try {
      return [parseMode(JSON.stringify(mode))];
    } catch (error) {
      console.warn("Ignoring invalid Studio mode", error instanceof Error ? error.message : "JSON");
      return [];
    }
  });
}

export function saveModes(modes: readonly LibraryMode[]): boolean {
  return saveSetting(previewPrefix + "modes", modes.slice(0, maxModes));
}

export type WindowTabs = "top" | "left";
export function windowTabs(): WindowTabs {
  return readSetting(previewPrefix + "windowTabs") === "left" ? "left" : "top";
}

export function saveWindowTabs(position: WindowTabs): boolean {
  return saveSetting(previewPrefix + "windowTabs", position);
}
