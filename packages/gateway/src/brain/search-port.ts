import type { BrainSearchResponse } from "@matrix-os/contracts/brain";
import type { BrainSearchService } from "./search/service.js";

/**
 * Gateway-internal search over the owner's Brain, for WS-5 Chat and the kernel `memory_search`
 * delegation ("when present"). Injected at startup; never reached through globalThis.
 */
export interface BrainSearchPort {
  search(query: string, limit: number): Promise<BrainSearchResponse>;
}

export function createBrainSearchPort(service: BrainSearchService): BrainSearchPort {
  return { search: (query, limit) => service.search(query.slice(0, 500), Math.min(Math.max(1, limit), 50)) };
}
