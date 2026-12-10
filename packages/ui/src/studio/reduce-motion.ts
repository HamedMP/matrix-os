import { useSyncExternalStore } from "react";

/**
 * Settings › Appearance › Motion › Reduce motion (Figma 3g.13; t14m: System / On / Off). System leaves the root
 * unmarked so `prefers-reduced-motion` decides; On sets `data-studio-motion="reduce"`, Off `"full"` on <html>, which
 * studio.css reads (tokens: fid-polish).
 */
export type ReduceMotion = "system" | "on" | "off";
const CHOICES: readonly ReduceMotion[] = ["system", "on", "off"];

// swarm-stub: herdr-parity's owner UI config (~/system/ui, owner-global) replaces this local fallback.
const STORAGE_KEY = "matrix.studio.reduceMotion";

function parse(value: unknown): ReduceMotion | null {
  return CHOICES.includes(value as ReduceMotion) ? (value as ReduceMotion) : null;
}

function storage(): Storage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

function readStored(): ReduceMotion {
  try {
    return parse(storage()?.getItem(STORAGE_KEY)) ?? "system";
  } catch (error) {
    console.warn("[reduce-motion] stored choice unreadable:", error instanceof Error ? error.name : "UnknownError");
    return "system";
  }
}

function paint(choice: ReduceMotion): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-studio-motion");
  else root.setAttribute("data-studio-motion", choice === "on" ? "reduce" : "full");
}

let current: ReduceMotion | null = null;
const listeners = new Set<() => void>();

function snapshot(): ReduceMotion {
  if (current === null) { current = readStored(); paint(current); }
  return current;
}

function publish(next: ReduceMotion): void {
  if (next === current) return;
  current = next;
  paint(next);
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent): void {
  if (event.key === STORAGE_KEY) publish(parse(event.newValue) ?? "system");
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function setReduceMotion(next: ReduceMotion): void {
  try {
    if (next === "system") storage()?.removeItem(STORAGE_KEY);
    else storage()?.setItem(STORAGE_KEY, next);
  } catch (error) {
    console.warn("[reduce-motion] choice not saved:", error instanceof Error ? error.name : "UnknownError");
  }
  publish(next);
}

/** Paints the stored choice at startup; hosts call it once so the attribute is set before Settings opens. */
export function applyStoredReduceMotion(): void {
  snapshot();
}

export function useReduceMotion(): [ReduceMotion, (next: ReduceMotion) => void] {
  return [useSyncExternalStore(subscribe, snapshot, () => "system"), setReduceMotion];
}
