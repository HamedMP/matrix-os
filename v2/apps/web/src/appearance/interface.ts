import type { ThemeDocument } from "@mos/contracts";
import { z } from "zod";

export const textSizes = [12, 13, 14, 15] as const;
export type TextSize = (typeof textSizes)[number];
export type Density = "comfortable" | "compact";
export type Motion = "system" | "reduce" | "full";

export const InterfacePreferences = z.object({
  contrast: z.number().min(0.8).max(1.4).optional(),
  translucency: z.number().min(0).max(1).optional(),
  density: z.enum(["comfortable", "compact"]).optional(),
  textSize: z.union(textSizes.map((size) => z.literal(size))).default(13),
  statusBar: z.boolean().default(true),
  motion: z.enum(["system", "reduce", "full"]).default("system"),
});
export type InterfacePreferences = z.infer<typeof InterfacePreferences>;

export interface PreferenceStorage {
  read(): string | null;
  write(value: string): void;
}

const storageKey = "mos.interface";
export const localPreferenceStorage: PreferenceStorage = {
  read: () => window.localStorage.getItem(storageKey),
  write: (value) => window.localStorage.setItem(storageKey, value),
};

const defaults = InterfacePreferences.parse({});

function restore(storage: PreferenceStorage): InterfacePreferences {
  let saved: unknown;
  try {
    saved = JSON.parse(storage.read() ?? "{}");
  } catch (error) {
    if (!(error instanceof SyntaxError)) console.warn("Interface settings are unavailable; using defaults.", error);
    return defaults;
  }
  const parsed = InterfacePreferences.safeParse(saved);
  return parsed.success ? parsed.data : defaults;
}

export function effectiveInterface(theme: ThemeDocument, preferences: InterfacePreferences) {
  return {
    contrast: preferences.contrast ?? theme.interface?.contrast ?? 1,
    translucency: preferences.translucency ?? theme.interface?.translucency ?? 0,
    density: preferences.density ?? theme.interface?.density ?? "comfortable",
  } as const;
}

export function createInterfaceStore(storage: PreferenceStorage) {
  let snapshot = restore(storage);
  const listeners = new Set<() => void>();

  function persist(next: InterfacePreferences) {
    const validated = InterfacePreferences.parse(next);
    try {
      storage.write(JSON.stringify(validated));
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      console.warn("Could not save interface settings.", error);
    }
    snapshot = validated;
    for (const listener of listeners) listener();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(patch: Partial<InterfacePreferences>) {
      persist({ ...snapshot, ...patch });
    },
    reset(key: "contrast" | "translucency" | "density") {
      const next = { ...snapshot };
      delete next[key];
      persist(next);
    },
  };
}
