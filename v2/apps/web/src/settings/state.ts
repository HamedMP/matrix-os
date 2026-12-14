import type { ComputerId } from "@mos/contracts";
import { useSyncExternalStore } from "react";

import { setSettingsScope } from "../settings-scope";
import { settingAnchor, type SearchTarget, type SettingsPageId } from "./pages";

const listeners = new Set<() => void>();
let page: SettingsPageId = "appearance";
let query = "";

const notify = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const reveal = (target: SearchTarget, entryId: string | null) => {
  if (!entryId) return;
  requestAnimationFrame(() => {
    document.getElementById(settingAnchor(target, entryId))?.scrollIntoView({ block: "center" });
  });
};

export const openSettingsPage = (next: SettingsPageId, entryId: string | null = null) => {
  setSettingsScope(null);
  page = next;
  notify();
  reveal(next, entryId);
};

export const openComputerSettings = (computerId: ComputerId, entryId: string | null = null) => {
  setSettingsScope(computerId);
  reveal("computer", entryId);
};

export const setSettingsQuery = (next: string) => {
  query = next;
  notify();
};

export const useSettingsPage = () => useSyncExternalStore(subscribe, () => page);
export const useSettingsQuery = () => useSyncExternalStore(subscribe, () => query);
