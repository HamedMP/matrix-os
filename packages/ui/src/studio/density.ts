import { useSyncExternalStore } from "react";

/**
 * Settings › Appearance › Layout › Density (Figma 3g.13, 3050:12963). Figma draws Studio at Compact, so
 * Compact is the default and leaves the root unmarked: the Figma size tokens apply as generated. A
 * roomier density sets `data-studio-density` on <html>, and studio.css overrides the size tokens.
 */
export const STUDIO_DENSITIES = [
  { id: "compact", label: "Compact" },
  { id: "comfortable", label: "Comfortable" },
  { id: "spacious", label: "Spacious" },
] as const;

export type StudioDensity = (typeof STUDIO_DENSITIES)[number]["id"];
export const DEFAULT_STUDIO_DENSITY: StudioDensity = STUDIO_DENSITIES[0].id;

// swarm-stub: herdr-parity's owner UI config (~/system/ui, owner-global) replaces this local fallback.
const STORAGE_KEY = "matrix.studio.density";

function parse(value: unknown): StudioDensity | null {
  return STUDIO_DENSITIES.some((option) => option.id === value) ? (value as StudioDensity) : null;
}

function storage(): Storage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

function readStored(): StudioDensity {
  try {
    return parse(storage()?.getItem(STORAGE_KEY)) ?? DEFAULT_STUDIO_DENSITY;
  } catch (error) {
    // Sandboxed documents throw on localStorage: keep the default in memory.
    console.warn("[studio-density] stored density unreadable:", error instanceof Error ? error.name : "UnknownError");
    return DEFAULT_STUDIO_DENSITY;
  }
}

let current: StudioDensity | null = null;
const listeners = new Set<() => void>();

function snapshot(): StudioDensity {
  current ??= readStored();
  return current;
}

function publish(next: StudioDensity): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY) return;
  publish(parse(event.newValue) ?? DEFAULT_STUDIO_DENSITY);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function setStudioDensity(next: StudioDensity): void {
  try {
    if (next === DEFAULT_STUDIO_DENSITY) storage()?.removeItem(STORAGE_KEY);
    else storage()?.setItem(STORAGE_KEY, next);
  } catch (error) {
    console.warn("[studio-density] density not saved:", error instanceof Error ? error.name : "UnknownError");
  }
  publish(next);
}

/** The owner's density and its setter; every view re-renders when it changes, here or in another window. */
export function useStudioDensity(): [StudioDensity, (next: StudioDensity) => void] {
  const density = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_STUDIO_DENSITY);
  return [density, setStudioDensity];
}

/** Marks the root for a roomier density; the default leaves it unmarked so Figma's tokens apply. */
export function applyStudioDensity(root: HTMLElement, density: StudioDensity | null): void {
  if (!density || density === DEFAULT_STUDIO_DENSITY) root.removeAttribute("data-studio-density");
  else root.setAttribute("data-studio-density", density);
}

export function resetStudioDensityForTests(): void {
  current = null;
}
