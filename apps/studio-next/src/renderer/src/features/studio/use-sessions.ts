import type { SessionRow } from "@/platform/feature";
import { registry } from "@/platform/registry";

/**
 * Every registered session source's rows, in feature order. The registry is fixed at
 * build time, so calling each source's hook in a loop keeps a stable hook order.
 */
export function useAllSessionRows(): readonly SessionRow[] {
  const all: SessionRow[] = [];
  for (const source of registry.sessionSources) all.push(...source.useRows());
  return all;
}
