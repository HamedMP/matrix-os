import { useSyncExternalStore } from "react";
import { z } from "zod";

import type { Sort } from "./sort";

export const previewWidthLimits = { min: 240, max: 560, initial: 320 } as const;

const Prefs = z.object({
  view: z.enum(["list", "icons", "columns"]),
  preview: z.boolean(),
  previewWidth: z.number().int().min(previewWidthLimits.min).max(previewWidthLimits.max),
  sort: z.object({
    key: z.enum(["name", "kind", "size", "modified"]),
    direction: z.enum(["ascending", "descending"]),
  }),
});
export type FilesPrefs = z.infer<typeof Prefs>;
export type FilesLayout = FilesPrefs["view"];

const storageKey = "mos.files.view";
const fallback: FilesPrefs = {
  view: "list",
  preview: true,
  previewWidth: previewWidthLimits.initial,
  sort: { key: "name", direction: "ascending" },
};

const read = (): FilesPrefs => {
  try {
    const parsed = Prefs.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : fallback;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return fallback;
  }
};

let prefs = typeof window === "undefined" ? fallback : read();
const listeners = new Set<() => void>();

const update = (patch: Partial<FilesPrefs>) => {
  prefs = { ...prefs, ...patch };
  window.localStorage.setItem(storageKey, JSON.stringify(prefs));
  for (const listener of listeners) listener();
};

export const setFilesLayout = (view: FilesLayout) => update({ view });
export const togglePreview = () => update({ preview: !prefs.preview });
export const setPreviewWidth = (previewWidth: number) =>
  update({
    previewWidth: Math.round(Math.min(previewWidthLimits.max, Math.max(previewWidthLimits.min, previewWidth))),
  });
export const setSort = (sort: Sort) => update({ sort });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useFilesPrefs = () => useSyncExternalStore(subscribe, () => prefs);

const remembered = new Map<string, string>();

export const rememberSelection = (folder: string, path: string | null) => {
  remembered.delete(folder);
  if (path === null) return;
  remembered.set(folder, path);
  for (const oldest of remembered.keys()) {
    if (remembered.size <= 100) break;
    remembered.delete(oldest);
  }
};

export const rememberedSelection = (folder: string) => remembered.get(folder) ?? null;
