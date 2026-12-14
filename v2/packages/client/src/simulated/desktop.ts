import {
  defaultDesktopPreferences,
  DesktopPreferences,
  DesktopPreferencesCommand,
  type CommandResult,
} from "@mos/contracts";

import type { WorldStorage } from "./storage.ts";

const key = "mos.desktop.preferences";
const maxLength = 1_300_000;

export const browserDesktopStorage = (): WorldStorage | undefined =>
  typeof localStorage === "undefined"
    ? undefined
    : { read: () => localStorage.getItem(key), write: (value) => localStorage.setItem(key, value) };

const read = (storage: WorldStorage | undefined): DesktopPreferences => {
  try {
    const raw = storage?.read();
    if (raw && raw.length <= maxLength) {
      const result = DesktopPreferences.safeParse(JSON.parse(raw));
      if (result.success) return result.data;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
  }
  return defaultDesktopPreferences;
};

export const createDesktopPreferences = (storage: WorldStorage | undefined) => {
  let preferences = read(storage);
  let previous: DesktopPreferences | undefined;
  return {
    snapshot: () => preferences,
    dispatch: (input: DesktopPreferencesCommand): CommandResult => {
      const parsed = DesktopPreferencesCommand.safeParse(input);
      if (!parsed.success) return { ok: false, error: "invalid" };
      const command = parsed.data;
      const patch = command.type === "updateDesktopPreferences" ? command.patch : null;
      const next =
        patch === null
          ? previous
          : {
              wallpaper: patch.wallpaper ?? preferences.wallpaper,
              icons: patch.icons ?? preferences.icons,
              folders: patch.folders ?? preferences.folders,
              sortBy: patch.sortBy === undefined ? preferences.sortBy : patch.sortBy,
              iconSize: patch.iconSize ?? preferences.iconSize,
              showIcons: patch.showIcons ?? preferences.showIcons,
            };
      if (!next) return { ok: false, error: "nothing-to-undo" };
      const raw = JSON.stringify(next);
      if (raw.length > maxLength) return { ok: false, error: "limit" };
      try {
        storage?.write(raw);
      } catch (error) {
        if (!(error instanceof DOMException)) throw error;
        return { ok: false, error: error.name === "QuotaExceededError" ? "limit" : "invalid" };
      }
      previous = command.type === "undoDesktopPreferences" ? undefined : preferences;
      preferences = next;
      return { ok: true };
    },
  };
};
