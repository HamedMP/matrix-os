"use client";

import { useSyncExternalStore } from "react";

const STORAGE_KEY = "matrix.web-mobile.reduce-motion";
const CHANGE_EVENT = "matrix-web-mobile-reduce-motion";
const MEDIA = "(prefers-reduced-motion: reduce)";

function systemReduced(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(MEDIA).matches);
}

function preference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch (error: unknown) {
    console.warn("[web-mobile] Reduce motion preference unavailable", error instanceof Error ? error.name : "unknown_error");
    return false;
  }
}

function subscribe(notify: () => void): () => void {
  const media = window.matchMedia?.(MEDIA);
  media?.addEventListener("change", notify);
  window.addEventListener(CHANGE_EVENT, notify);
  window.addEventListener("storage", notify);
  return () => {
    media?.removeEventListener("change", notify);
    window.removeEventListener(CHANGE_EVENT, notify);
    window.removeEventListener("storage", notify);
  };
}

export function setWebMobileReduceMotion(enabled: boolean): void {
  window.localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function webMobileReducesMotion(): boolean {
  return mode() !== "off";
}

function mode(): "system" | "on" | "off" {
  if (systemReduced()) return "system";
  return preference() ? "on" : "off";
}

export function useWebMobileReduceMotion() {
  const current = useSyncExternalStore(subscribe, mode, () => "off");
  return { enabled: current !== "off", systemEnabled: current === "system" };
}
