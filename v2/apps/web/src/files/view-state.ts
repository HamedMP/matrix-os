import { useSyncExternalStore } from "react";
import { z } from "zod";

import type { Sort } from "./sort";

export const previewWidthLimits = { min: 240, max: 720, initial: 340 } as const;
export const editorWidthLimits = { min: 360, max: 1600, initial: 640 } as const;
export const folderViewLimit = 200;

const Layout = z.enum(["icons", "list", "columns", "gallery"]);

const Prefs = z.object({
  view: Layout,
  preview: z.boolean(),
  previewWidth: z.number().int().min(previewWidthLimits.min).max(previewWidthLimits.max),
  sort: z.object({
    key: z.enum(["name", "kind", "size", "modified"]),
    direction: z.enum(["ascending", "descending"]),
  }),
  hidden: z.boolean().default(false),
  autosave: z.boolean().default(false),
  editorWidth: z
    .number()
    .int()
    .min(editorWidthLimits.min)
    .max(editorWidthLimits.max)
    .default(editorWidthLimits.initial),
  views: z.record(z.string().max(4096), Layout).default({}),
});
export type FilesPrefs = z.infer<typeof Prefs>;
export type FilesLayout = FilesPrefs["view"];

const storageKey = "mos.files.view";
const fallback: FilesPrefs = {
  view: "list",
  preview: true,
  previewWidth: previewWidthLimits.initial,
  sort: { key: "name", direction: "ascending" },
  hidden: false,
  autosave: false,
  editorWidth: editorWidthLimits.initial,
  views: {},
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

const clamp = (value: number, limits: { readonly min: number; readonly max: number }) =>
  Math.round(Math.min(limits.max, Math.max(limits.min, value)));

export const setFilesLayout = (folder: string, view: FilesLayout) => {
  const views: Record<string, FilesLayout> = { ...prefs.views };
  delete views[folder];
  views[folder] = view;
  const keys = Object.keys(views);
  for (const old of keys.slice(0, Math.max(0, keys.length - folderViewLimit))) delete views[old];
  update({ view, views });
};
export const layoutFor = (current: FilesPrefs, folder: string): FilesLayout => current.views[folder] ?? current.view;
export const toggleHidden = () => update({ hidden: !prefs.hidden });
export const toggleAutosave = () => update({ autosave: !prefs.autosave });
export const setEditorWidth = (width: number) => update({ editorWidth: clamp(width, editorWidthLimits) });
export const togglePreview = () => update({ preview: !prefs.preview });
export const setPreviewWidth = (previewWidth: number) =>
  update({ previewWidth: clamp(previewWidth, previewWidthLimits) });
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
