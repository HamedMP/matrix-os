import { StudioPortsResponseSchema, type StudioPort, type StudioPortsResponse } from "@matrix-os/contracts/studio";

/**
 * Figma 17.3 Ports: one shared reader of a computer's dev-server ports (`GET /api/studio/ports`), used by the
 * status-bar segment and the right-panel Browser preview (WS-3's `studioPortsFor`). Each host registers how it
 * reaches a computer's gateway. Reads are shared and cached for 2 s per computer.
 */
export type StudioPortsLoader = (computerId: string, signal: AbortSignal) => Promise<StudioPortsResponse>;

const CACHE_MS = 2_000;
const MAX_COMPUTERS = 32;
const TIMEOUT_MS = 10_000;

let loader: StudioPortsLoader | null = null;
const cache = new Map<string, { at: number; value: Promise<readonly StudioPort[]> }>();

/** Each host calls this once with its transport. */
export function registerStudioPortsLoader(next: StudioPortsLoader): () => void {
  loader = next;
  cache.clear();
  return () => { if (loader === next) { loader = null; cache.clear(); } };
}

/** The computer's listening dev servers; [] when no host transport is registered. Rejects when the computer can't be asked. */
export function listStudioPorts(computerId: string, now: () => number = () => Date.now()): Promise<readonly StudioPort[]> {
  if (!loader) return Promise.resolve([]);
  const hit = cache.get(computerId);
  if (hit && now() - hit.at < CACHE_MS) return hit.value;
  const read = loader;
  const value = read(computerId, AbortSignal.timeout(TIMEOUT_MS)).then((body) => StudioPortsResponseSchema.parse(body).ports);
  cache.delete(computerId);
  cache.set(computerId, { at: now(), value });
  while (cache.size > MAX_COMPUTERS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  // The caller shows the failure; here it only stops a failed listing from being served from the cache.
  value.catch((error: unknown) => {
    if (cache.get(computerId)?.value === value) cache.delete(computerId);
    console.warn("[studio-ports] listing failed", error instanceof Error ? error.name : typeof error);
  });
  return value;
}

/** Tests only. */
export function resetStudioPortsForTests(): void {
  loader = null;
  cache.clear();
}
