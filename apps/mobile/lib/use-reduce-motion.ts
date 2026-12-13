import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

// One reading of the system setting, shared by every control that moves: a
// screen of pressable rows asks the system once, not once per row.
const STORAGE_KEY = "matrix.mobile.reduce-motion";
let systemReduced = false;
let appReduced = false;
let preferenceVersion = 0;
let listeners: readonly (() => void)[] = [];
let subscription: { remove: () => void } | null = null;
// Names the current listening period, so an answer to an earlier one is dropped.
let period = 0;

function update(next: boolean) {
  if (next === systemReduced) return;
  systemReduced = next;
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

function startListening() {
  period += 1;
  const asked = period;
  const version = preferenceVersion;
  void AsyncStorage.getItem(STORAGE_KEY)
    .then((value) => {
      if (asked !== period || version !== preferenceVersion || listeners.length === 0) return;
      appReduced = value === "1";
      notify();
    })
    .catch((error: unknown) => {
      console.warn("[mobile] Reduce motion preference unavailable", error instanceof Error ? error.name : "unknown_error");
    });
  AccessibilityInfo.isReduceMotionEnabled()
    .then((enabled) => {
      if (asked === period && listeners.length > 0) update(enabled);
    })
    .catch((error: unknown) => {
      console.warn("[mobile] Reduced-motion setting unavailable", error instanceof Error ? error.name : "UnknownError");
    });
  subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", update);
}

function subscribe(listener: () => void) {
  listeners = [...listeners, listener];
  if (listeners.length === 1) startListening();
  return () => {
    listeners = listeners.filter((existing) => existing !== listener);
    if (listeners.length > 0) return;
    // Nobody is reading: stop listening and forget the answer, which may be
    // out of date by the time something reads it again.
    subscription?.remove();
    subscription = null;
    period += 1;
    systemReduced = false;
  };
}

const currentSetting = () => systemReduced || appReduced;
const currentMode = (): "system" | "on" | "off" => systemReduced ? "system" : appReduced ? "on" : "off";

export async function setReduceMotionPreference(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  preferenceVersion += 1;
  appReduced = enabled;
  notify();
}

export function useReduceMotionMode() {
  return useSyncExternalStore(subscribe, currentMode, currentMode);
}

/** Reduce motion when requested in the app or the device's accessibility settings. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribe, currentSetting, currentSetting);
}
