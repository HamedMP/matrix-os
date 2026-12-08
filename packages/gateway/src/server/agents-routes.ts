import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { Kysely } from "kysely";
import type { RequestPrincipal } from "../request-principal.js";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import type { AgentsDatabase } from "../agents/database.js";
import { readAgentsFlags } from "../agents/flags.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../agents/services.js";
import { createAgentsRouteContext } from "../agents/routes/context.js";
import { createAgentsInboxRoutes } from "../agents/routes/inbox.js";
import { registerAgentsStreamWebSocket } from "../agents/routes/stream-ws.js";

export interface AgentOrchestrationMount {
  /** Resolves to the services, or null when the flag is off or startup failed. */
  services(): Promise<AgentOrchestrationServices | null>;
  close(): Promise<void>;
}

/**
 * Mounts Studio v2 agents (spec 2782) under `/api/agents` and `/ws/agents/stream`.
 * Routes always exist: with the flag off they answer 503 `unavailable` (featureGate contract), and
 * without an owner database 503 `unavailable`. Data is kept either way.
 */
export function mountAgentOrchestration(options: {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  getPrincipal: (c: Context) => RequestPrincipal;
  terminalEvents?: TerminalEventHub;
  env?: Record<string, string | undefined>;
}): AgentOrchestrationMount {
  const env = options.env ?? process.env;
  const flags = readAgentsFlags(env);
  const owners = [...new Set(options.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const computerId = env.MATRIX_HANDLE?.trim() || null;
  const ready: Promise<AgentOrchestrationServices | null> = flags.enabled && options.db && owners.length === 1
    ? createAgentOrchestrationServices({
      db: options.db as Kysely<AgentsDatabase>, ownerId: owners[0]!, computerId,
      ...(options.terminalEvents ? { terminalEvents: options.terminalEvents } : {}),
    }).catch((error: unknown) => {
      console.error("[agents] startup failed:", error instanceof Error ? error.name : "unknown_error", error instanceof Error ? error.message : "");
      return null;
    })
    : Promise.resolve(null);
  const context = createAgentsRouteContext({
    enabled: flags.enabled, services: () => ready, getPrincipal: options.getPrincipal, ownerIds: owners,
  });
  options.app.route("/api/agents", createAgentsInboxRoutes(context));
  registerAgentsStreamWebSocket({ app: options.app, upgradeWebSocket: options.upgradeWebSocket, context });
  return {
    services: () => ready,
    async close() {
      await (await ready)?.close();
    },
  };
}
