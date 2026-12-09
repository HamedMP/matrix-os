import { useSyncExternalStore } from "react";

/**
 * D65: the active organization's display name for Discover's navigation title. The Team group
 * (WS-11 `TeamSidebarGroupProps.organizationName`) publishes it through the host adapter, also
 * while the rail is collapsed, so the tab's own navigation shows the same live name. Navigation
 * and authorization keep using the organization ID; this is display text only.
 */
const MAX_NAMES = 32;
const MAX_LISTENERS = 64;
const names = new Map<string, string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error: unknown) {
      console.warn("[discover] organization name listener failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size >= MAX_LISTENERS) {
    console.warn("[discover] organization name listener cap reached");
    return () => undefined;
  }
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishDiscoverOrganizationName(organizationId: string, organizationName: string | undefined): void {
  const name = organizationName?.trim().slice(0, 120) ?? "";
  if (!name || names.get(organizationId) === name) return;
  names.delete(organizationId);
  names.set(organizationId, name);
  if (names.size > MAX_NAMES) names.delete(names.keys().next().value!);
  emit();
}

export function useDiscoverOrganizationName(organizationId: string | null): string | null {
  return useSyncExternalStore(subscribe, () => (organizationId ? names.get(organizationId) ?? null : null), () => null);
}

/** "Discover · {organization}", or "Discover" in the personal context or before the name is known. */
export function discoverNavigationTitle(organizationName: string | null | undefined): string {
  return organizationName ? `Discover · ${organizationName}` : "Discover";
}
