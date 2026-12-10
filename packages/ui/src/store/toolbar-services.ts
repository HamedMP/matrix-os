import type { StoreConnection, StoreHome } from "@matrix-os/contracts/store";

export interface StoreToolbarService { id: string; name: string }

const MAX_TOOLBAR_SERVICES = 16;

/** Integration names as the Store's listings carry them (the inventory carries only ids). */
export function storeServiceNames(home: StoreHome | null): Map<string, string> {
  const names = new Map<string, string>();
  if (!home) return names;
  const listings = [
    ...(home.featured ? [home.featured] : []),
    ...home.forYouCandidates,
    ...Object.values(home.sections).flatMap(section => section.status === "ok" ? section.items : []),
  ];
  for (const listing of listings) for (const service of listing.worksWith) if (!names.has(service.id)) names.set(service.id, service.name);
  return names;
}

/**
 * The connected integrations the Discover "Works with" chip offers: active in the inventory, named
 * as the Store's listings name them (the inventory carries only ids). Unknown inventory → none.
 */
export function storeConnectedServices(home: StoreHome | null, inventory: readonly StoreConnection[] | null | undefined): StoreToolbarService[] {
  if (!inventory) return [];
  const names = storeServiceNames(home);
  const active = [...new Set(inventory.filter(c => c.status === "active").map(c => c.service))];
  // Only integrations some listing uses: the search then runs on the name the listings carry, and a
  // connection no app uses would only lead to an empty page (Codex r6 P1-3).
  return active
    .flatMap(id => { const name = names.get(id); return name ? [{ id, name }] : []; })
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_TOOLBAR_SERVICES);
}
