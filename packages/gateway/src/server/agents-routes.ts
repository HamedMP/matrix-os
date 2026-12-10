import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { Kysely } from "kysely";
import type { RequestPrincipal } from "../request-principal.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import type { AgentsDatabase } from "../agents/database.js";
import { readAgentsFlags } from "../agents/flags.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../agents/services.js";
import { createAgentsRouteContext } from "../agents/routes/context.js";
import { createAgentsInboxRoutes } from "../agents/routes/inbox.js";
import { registerAgentsStreamWebSocket } from "../agents/routes/stream-ws.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "./studio-v2-startup.js";

export interface AgentOrchestrationMount {
  /** Resolves to the services, or null when the flag is off or startup failed. */
  services(): Promise<AgentOrchestrationServices | null>;
  /** With `deferRoutes`, mounts the routes (call after every fallible step). */
  mountRoutes(): void;
  close(): Promise<void>;
}

/**
 * Mounts Studio v2 agents (spec 2782) under `/api/agents` and `/ws/agents/stream`.
 * Routes always exist: with the flag off they answer 503 `unavailable` (featureGate
 * contract), and without an owner database 503 `unavailable`. Data is kept either way.
 */
export function mountAgentOrchestration(options: {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  getPrincipal: (c: Context) => RequestPrincipal;
  terminalAgents?: Pick<TerminalAgentServices, "events">;
  env?: Record<string, string | undefined>;
  /** Composer contract (D18): do fallible steps first and mount routes last, since Hono cannot unmount. */
  deferRoutes?: boolean;
}): AgentOrchestrationMount {
  const env = options.env ?? process.env;
  const flags = readAgentsFlags(env);
  const owners = [...new Set(options.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const computerId = env.MATRIX_HANDLE?.trim() || null;
  const terminalEvents = options.terminalAgents?.events;
  const ready: Promise<AgentOrchestrationServices | null> = flags.enabled && options.db && owners.length === 1
    ? createAgentOrchestrationServices({
      db: options.db as Kysely<AgentsDatabase>, ownerId: owners[0]!, computerId,
      ...(terminalEvents ? { terminalEvents } : {}),
    }).catch((error: unknown) => {
      console.error("[agents] startup failed:", error instanceof Error ? error.name : "unknown_error", error instanceof Error ? error.message : "");
      return null;
    })
    : Promise.resolve(null);
  const context = createAgentsRouteContext({
    enabled: flags.enabled, services: () => ready, getPrincipal: options.getPrincipal, ownerIds: owners,
  });
  let mounted = false;
  const mountRoutes = () => {
    if (mounted) return;
    mounted = true;
    options.app.route("/api/agents", createAgentsInboxRoutes(context));
    registerAgentsStreamWebSocket({ app: options.app, upgradeWebSocket: options.upgradeWebSocket, context });
  };
  if (!options.deferRoutes) mountRoutes();
  return {
    services: () => ready,
    mountRoutes,
    async close() {
      await (await ready)?.close();
    },
  };
}

/** WS-4's Studio v2 startup module (program D18): one line in STUDIO_V2_MODULES. */
export async function startAgentsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const mount = mountAgentOrchestration({
    app: ctx.app, upgradeWebSocket: ctx.upgradeWebSocket, db: ctx.kysely, ownerIds: ctx.ownerIds,
    getPrincipal: ctx.requirePrincipal, terminalAgents: ctx.terminalAgents, env: ctx.env, deferRoutes: true,
  });
  // Fallible steps first (schema bootstrap, services), routes last (composer contract).
  await mount.services();
  // With the flag off or startup failed, the routes still answer 503, never 404.
  mount.mountRoutes();
  return { close: () => mount.close() };
}
