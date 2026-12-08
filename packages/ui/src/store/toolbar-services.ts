import type { StoreConnection, StoreHome } from "@matrix-os/contracts/store";

export interface StoreToolbarService { id: string; name: string }

const MAX_TOOLBAR_SERVICES = 16;

/**
 * The connected integrations the Discover "Works with" chip offers: active in the inventory, named
 * as the Store's listings name them (the inventory carries only ids). Unknown inventory → none.
 */
export function storeConnectedServices(home: StoreHome | null, inventory: readonly StoreConnection[] | null | undefined): StoreToolbarService[] {
  if (!inventory) return [];
  const names = new Map<string, string>();
  if (home) {
    const listings = [
      ...(home.featured ? [home.featured] : []),
      ...home.forYouCandidates,
      ...Object.values(home.sections).flatMap(section => section.status === "ok" ? section.items : []),
    ];
    for (const listing of listings) for (const service of listing.worksWith) if (!names.has(service.id)) names.set(service.id, service.name);
  }
  const active = [...new Set(inventory.filter(c => c.status === "active").map(c => c.service))];
  return active
    .map(id => ({ id, name: names.get(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_TOOLBAR_SERVICES);
}
