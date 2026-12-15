import type { Context } from "hono";
import type { RequestPrincipal } from "../../request-principal.js";
import { AgentsError } from "../errors.js";
import type { AgentOrchestrationServices } from "../services.js";

export interface TerminalCallerInput { sessionName: string; paneId: string }

export interface AgentsRouteContext {
  /** Gate, principal and services in one step; throws a typed `AgentsError`. */
  authorize(c: Context): Promise<AgentOrchestrationServices>;
  /** The tab a terminal caller runs in; 403 when it is not one of the owner's tabs (APR-1a). */
  callerTab(caller: TerminalCallerInput): Promise<{ workspaceId: string; tabId: string }>;
  /** An interactive owner session (APR-6): never the local terminal token, an agent bearer or a CLI token. */
  isHuman(c: Context): boolean;
}

/**
 * The WS-4 auth matrix for owner routes: flag off → 503 unavailable; no
 * database or failed startup → 503 unavailable (never 404); anyone but the owner
 * (preview delegation included) → 404.
 */
export function createAgentsRouteContext(options: {
  /** Static gate (tests, stub) or a request-time check (WS-2 featureGate through the composer port, D25). */
  enabled: boolean | (() => Promise<boolean>);
  services: () => Promise<AgentOrchestrationServices | null>;
  getPrincipal: (c: Context) => RequestPrincipal;
  ownerIds: readonly string[];
  resolveCaller?: (caller: TerminalCallerInput) => Promise<{ workspaceId: string; tabId: string } | undefined>;
  isHuman?: (c: Context) => boolean;
}): AgentsRouteContext {
  return {
    async callerTab(caller) {
      let ref: { workspaceId: string; tabId: string } | undefined;
      try {
        ref = await options.resolveCaller?.(caller);
      } catch (error: unknown) {
        console.warn("[agents] caller resolution failed:", error instanceof Error ? error.name : "unknown_error");
        throw new AgentsError("unavailable");
      }
      if (!ref) throw new AgentsError("forbidden");
      return { workspaceId: ref.workspaceId, tabId: ref.tabId };
    },
    isHuman(c) {
      return options.isHuman?.(c) ?? false;
    },
    async authorize(c) {
      // featureGate contract (WS-2): a disabled gate answers 503 `unavailable`, never 404.
      const enabled = typeof options.enabled === "function" ? await options.enabled() : options.enabled;
      if (!enabled) throw new AgentsError("unavailable");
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
