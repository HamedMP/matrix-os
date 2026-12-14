import { ThemeDocument } from "@mos/contracts";

import { matrix, presets } from "./presets";

export interface ThemeStorage {
  read(): string | null;
  write(value: string): void;
}

const storageKey = "mos.appearance";
export const localThemeStorage: ThemeStorage = {
  read: () => window.localStorage.getItem(storageKey),
  write: (value) => window.localStorage.setItem(storageKey, value),
};

interface Snapshot {
  readonly selectedId: string;
  readonly userThemes: readonly ThemeDocument[];
}

function find(id: string, userThemes: readonly ThemeDocument[]) {
  return presets.find((theme) => theme.id === id) ?? userThemes.find((theme) => theme.id === id);
}

function restore(storage: ThemeStorage): Snapshot {
  const fallback = { selectedId: matrix.id, userThemes: [] };
  let saved: unknown;
  try {
    const source = storage.read();
    if (!source) return fallback;
    saved = JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) console.warn("Theme storage is unavailable; using the default theme.", error);
    return fallback;
  }
  if (!saved || typeof saved !== "object" || !("userThemes" in saved) || !Array.isArray(saved.userThemes)) {
    return fallback;
  }

  const userThemes: ThemeDocument[] = [];
  const ids = new Set(presets.map((theme) => theme.id));
  for (const entry of saved.userThemes) {
    const result = ThemeDocument.safeParse(entry);
    if (!result.success || ids.has(result.data.id)) continue;
    ids.add(result.data.id);
    userThemes.push(result.data);
  }
  const id = "selectedId" in saved ? saved.selectedId : null;
  return { selectedId: typeof id === "string" && ids.has(id) ? id : matrix.id, userThemes };
}

export function createThemeStore(storage: ThemeStorage) {
  let snapshot = restore(storage);
  const listeners = new Set<() => void>();

  function persist(next: Snapshot) {
    storage.write(JSON.stringify(next));
    snapshot = next;
    for (const listener of listeners) listener();
  }

  return {
    getSnapshot: () => snapshot,
    current: () => find(snapshot.selectedId, snapshot.userThemes) ?? matrix,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    select(id: string) {
      if (!find(id, snapshot.userThemes)) throw new Error("Unknown theme.");
      if (id !== snapshot.selectedId) persist({ ...snapshot, selectedId: id });
    },
    save(input: ThemeDocument) {
      const theme = ThemeDocument.parse(input);
      if (presets.some((preset) => preset.id === theme.id))
        throw new Error("Choose a different id for a custom theme.");
      const userThemes = [...snapshot.userThemes];
      const index = userThemes.findIndex((entry) => entry.id === theme.id);
      if (index === -1) userThemes.push(theme);
      else userThemes[index] = theme;
      persist({ ...snapshot, userThemes });
    },
    remove(id: string) {
      const userThemes = snapshot.userThemes.filter((theme) => theme.id !== id);
      if (userThemes.length === snapshot.userThemes.length) return;
      persist({ selectedId: id === snapshot.selectedId ? matrix.id : snapshot.selectedId, userThemes });
    },
  };
}
