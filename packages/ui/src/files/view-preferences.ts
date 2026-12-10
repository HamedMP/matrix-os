import { z } from "zod/v4";

/** F-4: the view is remembered per folder, for at most 500 folders (LRU). */
export const FILES_VIEW_MODES = ["list", "icons", "columns", "gallery"] as const;
export type FilesViewMode = (typeof FILES_VIEW_MODES)[number];
export const FILES_VIEW_PREFERENCE_LIMIT = 500;

const StoredSchema = z.array(z.tuple([z.string().max(4200), z.enum(FILES_VIEW_MODES)])).max(FILES_VIEW_PREFERENCE_LIMIT);

export interface FilesViewPreferenceStorage {
  load(): unknown;
  save(entries: Array<[string, FilesViewMode]>): void;
}

export interface FilesViewPreferences {
  get(computerId: string, path: string): FilesViewMode;
  set(computerId: string, path: string, mode: FilesViewMode): void;
  size(): number;
}

export function createFilesViewPreferences(storage?: FilesViewPreferenceStorage): FilesViewPreferences {
  const entries = new Map<string, FilesViewMode>();
  const parsed = StoredSchema.safeParse(storage?.load());
  if (parsed.success) for (const [key, mode] of parsed.data) entries.set(key, mode);
  const key = (computerId: string, path: string) => `${computerId}\u0000${path}`;
  return {
    get(computerId, path) {
      const entryKey = key(computerId, path);
      const mode = entries.get(entryKey);
      if (mode === undefined) return "list";
      // A read makes the folder recently used, so a frequently visited folder keeps its view.
      entries.delete(entryKey);
      entries.set(entryKey, mode);
      return mode;
    },
    set(computerId, path, mode) {
      const entryKey = key(computerId, path);
      entries.delete(entryKey);
      entries.set(entryKey, mode);
      while (entries.size > FILES_VIEW_PREFERENCE_LIMIT) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      storage?.save([...entries]);
    },
    size: () => entries.size,
  };
}
