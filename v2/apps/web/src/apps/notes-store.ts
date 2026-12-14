import { useSyncExternalStore } from "react";
import { z } from "zod";

const maxChars = 20_000;
const maxShelved = 20;
const storageKey = "mos.notes";

const Stored = z.object({
  notes: z.record(z.string().max(140), z.string().max(maxChars)),
  shelf: z.array(z.string().max(maxChars)).max(maxShelved),
});
type Stored = z.infer<typeof Stored>;

const empty: Stored = { notes: {}, shelf: [] };
const listeners = new Set<() => void>();

const read = (): Stored => {
  try {
    const parsed = Stored.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : empty;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return empty;
  }
};

let state = read();

const publish = (next: Stored) => {
  state = next;
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  for (const listener of listeners) listener();
};

export const setNote = (windowId: string, text: string) =>
  publish({ ...state, notes: { ...state.notes, [windowId]: text.slice(0, maxChars) } });

export const claimShelvedNote = (windowId: string) => {
  const text = state.shelf.at(-1);
  if (text === undefined) return;
  publish({ notes: { ...state.notes, [windowId]: text }, shelf: state.shelf.slice(0, -1) });
};

export const shelveNote = (windowId: string) => {
  const { [windowId]: text, ...notes } = state.notes;
  const shelf = text?.trim() ? [...state.shelf, text].slice(-maxShelved) : state.shelf;
  publish({ notes, shelf });
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useNote = (windowId: string) => useSyncExternalStore(subscribe, () => state.notes[windowId] ?? "");

export const noteLimit = maxChars;
