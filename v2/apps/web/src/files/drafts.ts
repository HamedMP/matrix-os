import type { FileVersion } from "@mos/contracts";
import { useSyncExternalStore } from "react";

import { guardClose } from "../keyboard/places";
import { decodeDrafts, draftStorageKey, encodeDrafts } from "./draft-storage";

export type Saved = { readonly text: string; readonly version: FileVersion };
export type Draft = { readonly text: string; readonly base: Saved };

export const draftLimit = 50;

const readStored = () => {
  if (typeof window === "undefined") return new Map<string, Draft>();
  const stored: Map<string, Draft> = decodeDrafts(window.localStorage.getItem(draftStorageKey));
  for (const oldest of stored.keys()) {
    if (stored.size <= draftLimit) break;
    stored.delete(oldest);
  }
  return stored;
};

const drafts = readStored();
let closeRequest: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const persist = () => {
  persistTimer = null;
  try {
    window.localStorage.setItem(draftStorageKey, encodeDrafts(drafts));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    console.warn("files: drafts did not fit in local storage", error.name);
  }
};

export const flushDrafts = () => {
  if (persistTimer === null) return;
  clearTimeout(persistTimer);
  persist();
};

const emit = () => {
  if (persistTimer === null && typeof window !== "undefined") persistTimer = setTimeout(persist, 400);
  for (const listener of listeners) listener();
};

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", flushDrafts);
}

export const draftOf = (path: string) => drafts.get(path);

export const isDirty = (path: string) => {
  const draft = drafts.get(path);
  return draft !== undefined && draft.text !== draft.base.text;
};

export const editDraft = (path: string, text: string, base: Saved) => {
  drafts.delete(path);
  if (text !== base.text) {
    drafts.set(path, { text, base });
    for (const oldest of drafts.keys()) {
      if (drafts.size <= draftLimit) break;
      drafts.delete(oldest);
    }
  }
  emit();
};

export const clearDraft = (path: string) => {
  if (!drafts.delete(path) && closeRequest !== path) return;
  if (closeRequest === path) closeRequest = null;
  emit();
};

export const requestClose = (path: string) => {
  if (!isDirty(path)) return true;
  closeRequest = path;
  emit();
  return false;
};

export const cancelClose = () => {
  if (closeRequest === null) return;
  closeRequest = null;
  emit();
};

guardClose("file", (place, ask) => place.kind !== "file" || (ask ? requestClose(place.path) : !isDirty(place.path)));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useDraft = (path: string) => useSyncExternalStore(subscribe, () => drafts.get(path));

export const useCloseRequested = (path: string) => useSyncExternalStore(subscribe, () => closeRequest === path);
