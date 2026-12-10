import type { ComponentType } from "react";
import type { SettingsPage, SettingsPageProps } from "./registry.js";

/**
 * One load per registered page object: prefetch (hover, focus) and render
 * share the promise. A failed load is forgotten so Retry loads again. Bounded
 * by the registry cap, keyed weakly by the page object so unregistered pages
 * are collected.
 */
const loads = new WeakMap<SettingsPage, Promise<ComponentType<SettingsPageProps>>>();

export function loadSettingsPage(page: SettingsPage): Promise<ComponentType<SettingsPageProps>> {
  const existing = loads.get(page);
  if (existing) return existing;
  const pending = page.load().catch((error: unknown) => {
    loads.delete(page);
    throw error;
  });
  loads.set(page, pending);
  return pending;
}

export function prefetchSettingsPage(page: SettingsPage): void {
  loadSettingsPage(page).catch((error: unknown) => {
    console.warn("[settings] prefetch failed", page.id, error instanceof Error ? error.name : typeof error);
  });
}
