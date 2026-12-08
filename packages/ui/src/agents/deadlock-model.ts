import type { WaitEdge } from "@matrix-os/contracts/agents-orchestration";

/** The first cycle among the live wait edges, as the edges that form it (waiter → target, in order). */
export function findWaitCycle(edges: readonly WaitEdge[]): WaitEdge[] | null {
  const key = (party: WaitEdge["waiter"]) => `${party.kind}:${party.id}`;
  const out = new Map<string, WaitEdge[]>();
  for (const edge of edges) out.set(key(edge.waiter), [...(out.get(key(edge.waiter)) ?? []), edge]);
  for (const start of edges) {
    const path: WaitEdge[] = [];
    const seen = new Set<string>();
    const walk = (edge: WaitEdge): boolean => {
      path.push(edge);
      const next = key(edge.target);
      if (next === key(start.waiter)) return true;
      if (seen.has(next) || path.length > 64) { path.pop(); return false; }
      seen.add(next);
      for (const following of out.get(next) ?? []) if (walk(following)) return true;
      path.pop();
      return false;
    };
    if (walk(start)) return path;
  }
  return null;
}
