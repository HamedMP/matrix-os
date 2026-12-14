import type { FileVersion } from "@mos/contracts";
import { useSyncExternalStore } from "react";

import { guardClose } from "../keyboard/places";

export type Saved = { readonly text: string; readonly version: FileVersion };
export type Draft = { readonly text: string; readonly base: Saved };

export const draftLimit = 50;

const drafts = new Map<string, Draft>();
let closeRequest: string | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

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
