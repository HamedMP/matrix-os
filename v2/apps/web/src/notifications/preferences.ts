import {
  parseNotificationPreferences,
  type AgentEvent,
  type EventPreference,
  type NotificationPreferences,
} from "@mos/contracts";
import { useSyncExternalStore } from "react";

const storageKey = "mos.notifications";
const listeners = new Set<() => void>();

const read = (): NotificationPreferences => {
  try {
    return parseNotificationPreferences(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return parseNotificationPreferences(null);
  }
};

let preferences = read();

const publish = (next: NotificationPreferences) => {
  preferences = parseNotificationPreferences(next);
  window.localStorage.setItem(storageKey, JSON.stringify(preferences));
  for (const listener of listeners) listener();
};

export const currentNotificationPreferences = () => preferences;

export const setDoNotDisturb = (doNotDisturb: boolean) => publish({ ...preferences, doNotDisturb });

export const setVolume = (volume: number) => publish({ ...preferences, volume: Math.min(Math.max(volume, 0), 1) });

export const setEventPreference = (event: AgentEvent, patch: Partial<EventPreference>) =>
  publish({ ...preferences, events: { ...preferences.events, [event]: { ...preferences.events[event], ...patch } } });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey) return;
    preferences = read();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
};

export const useNotificationPreferences = () => useSyncExternalStore(subscribe, () => preferences);
