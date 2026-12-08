import type { Context } from "hono";
import type { RequestPrincipal } from "../../request-principal.js";
import { AgentsError } from "../errors.js";
import type { AgentOrchestrationServices } from "../services.js";

export interface AgentsRouteContext {
  /** Gate, principal and services in one step; throws a typed `AgentsError`. */
  authorize(c: Context): Promise<AgentOrchestrationServices>;
}

/**
 * The WS-4 auth matrix for owner routes: flag off → 503 unavailable; no
 * database or failed startup → 503 unavailable (never 404); anyone but the owner
 * (preview delegation included) → 404.
 */
export function createAgentsRouteContext(options: {
  enabled: boolean;
  services: () => Promise<AgentOrchestrationServices | null>;
  getPrincipal: (c: Context) => RequestPrincipal;
  ownerIds: readonly string[];
}): AgentsRouteContext {
  return {
    async authorize(c) {
      // featureGate contract (WS-2): a disabled gate answers 503 `unavailable`, never 404.
      if (!options.enabled) throw new AgentsError("unavailable");
      let principal: RequestPrincipal;
      try {
        principal = options.getPrincipal(c);
      } catch (error: unknown) {
        console.warn("[agents] principal unavailable:", error instanceof Error ? error.name : "unknown_error");
        throw new AgentsError("not_found");
      }
      // Same rule as the terminal owner gate: exactly one configured owner, and only that owner.
      const owners = [...new Set(options.ownerIds.map((id) => id.trim()).filter(Boolean))];
      if (owners.length !== 1) throw new AgentsError("unavailable");
      if (owners[0] !== principal.userId) throw new AgentsError("not_found");
      const services = await options.services();
      if (!services) throw new AgentsError("unavailable");
      return services;
    },
  };
}
