import type { StoreIntegrationState, StoreListing, StoreWorksWith } from "./listing.js";

export interface StoreConnection { service: string; status: string }

/**
 * Integration state of each "Works with" entry for one computer (R-BR-3).
 * A null inventory means the read failed: every entry is `unknown`, never "needs connecting".
 */
export function deriveStoreIntegrationStates(
  worksWith: readonly StoreWorksWith[],
  connections: readonly StoreConnection[] | null,
): { id: string; state: StoreIntegrationState }[] {
  return worksWith.map(service => {
    if (connections === null) return { id: service.id, state: "unknown" as const };
    const accounts = connections.filter(c => c.service === service.id);
    if (accounts.some(c => c.status === "active")) return { id: service.id, state: "connected" as const };
    if (accounts.some(c => c.status === "error" || c.status === "failed" || c.status === "expired")) return { id: service.id, state: "failed" as const };
    return { id: service.id, state: service.optional ? "optional" as const : "needs_connecting" as const };
  });
}

/** Ready = every required service connected and at least one service connected (same rule as the gallery). */
export function isStoreListingReady(listing: Pick<StoreListing, "worksWith">, connections: readonly StoreConnection[] | null): boolean {
  if (listing.worksWith.length === 0) return true;
  if (connections === null) return false;
  const states = deriveStoreIntegrationStates(listing.worksWith, connections);
  const anyConnected = states.some(s => s.state === "connected");
  const requiredMet = listing.worksWith.every((s, i) => s.optional || states[i]?.state === "connected");
  return anyConnected && requiredMet;
}

/** Made for you (R-BR-2): only listings with integrations that are ready; hidden (null) for an unknown inventory. */
export function storeMadeForYou<T extends Pick<StoreListing, "worksWith">>(listings: readonly T[], connections: readonly StoreConnection[] | null, max = 6): T[] | null {
  if (connections === null) return null;
  return listings
    .filter(l => l.worksWith.length > 0 && isStoreListingReady(l, connections))
    .map(l => ({ l, used: l.worksWith.filter(s => connections.some(c => c.service === s.id && c.status === "active")).length }))
    .sort((a, b) => b.used - a.used)
    .slice(0, max)
    .map(x => x.l);
}
