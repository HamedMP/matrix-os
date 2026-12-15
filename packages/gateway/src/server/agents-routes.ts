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
import { createAgentsApprovalRoutes } from "../agents/routes/approvals.js";
import { createAgentsSpawnRoutes } from "../agents/routes/spawn.js";
import { createAgentsNodeRoutes } from "../agents/routes/nodes.js";
import { createAgentsSessionRoutes } from "../agents/routes/sessions.js";
import { createAgentsWaitGraphRoutes } from "../agents/routes/wait-graph.js";
import { createWaitObserver } from "../agents/wait-observer.js";
import type { TabRef } from "../agents/spawn-service.js";
import { AGENT_APPROVALS_PORT, createAgentApprovalsPort } from "../agents/approvals/push-port.js";
import { isInteractiveOwnerPrincipal, hasVerifiedRuntimeBearer } from "../request-principal.js";
import { isDirectLoopbackCaller } from "../terminal-agent/local-token.js";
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
  terminalAgents?: Pick<TerminalAgentServices, "events" | "agents" | "verbs">;
  homePath?: string;
  env?: Record<string, string | undefined>;
  /** Composer contract (D18): do fallible steps first and mount routes last, since Hono cannot unmount. */
  deferRoutes?: boolean;
}): AgentOrchestrationMount {
  const env = options.env ?? process.env;
  const flags = readAgentsFlags(env);
  const owners = [...new Set(options.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const computerId = env.MATRIX_HANDLE?.trim() || null;
  const terminalEvents = options.terminalAgents?.events;
  const terminalAgents = options.terminalAgents;
  const resolveCaller = terminalAgents ? (caller: { sessionName: string; paneId: string }) => terminalAgents.agents.resolveCaller(caller) : undefined;
  const sendText = terminalAgents ? async (ref: TabRef, text: string) => { await terminalAgents.verbs.send(ref, { text }); } : undefined;
  const terminate = terminalAgents ? (ref: TabRef) => terminalAgents.agents.stop(ref) : undefined;
  const interrupt = terminalAgents ? async (ref: TabRef) => { await terminalAgents.verbs.interrupt(ref); } : undefined;
  const ready: Promise<AgentOrchestrationServices | null> = flags.enabled && options.db && owners.length === 1
    ? createAgentOrchestrationServices({
      db: options.db as Kysely<AgentsDatabase>, ownerId: owners[0]!, computerId,
      ...(terminalEvents ? { terminalEvents } : {}),
      ...(terminalAgents ? { runner: terminalAgents.agents } : {}),
      ...(options.homePath ? { homePath: options.homePath } : {}),
      ...(sendText ? { sendText } : {}),
      ...(terminate ? { terminate } : {}),
      ...(interrupt ? { interrupt } : {}),
    }).catch((error: unknown) => {
      console.error("[agents] startup failed:", error instanceof Error ? error.name : "unknown_error", error instanceof Error ? error.message : "");
      return null;
    })
    : Promise.resolve(null);
  const context = createAgentsRouteContext({
    enabled: flags.enabled, services: () => ready, getPrincipal: options.getPrincipal, ownerIds: owners,
    ...(resolveCaller ? { resolveCaller } : {}),
    isHuman: (c) => isHumanCaller(c, options.getPrincipal, env),
  });
  let mounted = false;
  const mountRoutes = () => {
    if (mounted) return;
    mounted = true;
    options.app.route("/api/agents", createAgentsInboxRoutes(context));
    options.app.route("/api/agents", createAgentsApprovalRoutes(context));
    options.app.route("/api/agents", createAgentsSpawnRoutes(context));
    options.app.route("/api/agents", createAgentsNodeRoutes(context));
    options.app.route("/api/agents", createAgentsSessionRoutes(context));
    options.app.route("/api/agents", createAgentsWaitGraphRoutes(context));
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
    getPrincipal: ctx.requirePrincipal, homePath: ctx.homePath, terminalAgents: ctx.terminalAgents, env: ctx.env, deferRoutes: true,
  });
  // Fallible steps first (schema bootstrap, services), routes last (composer contract).
  const services = await mount.services();
  // D20: WS-17 (push actions) and other surfaces decide through this port only.
  if (services) {
    ctx.ports.provide(AGENT_APPROVALS_PORT, createAgentApprovalsPort({
      approvals: services.approvals, decisions: services.approvalDecisions, ownerId: services.ownerId,
      approvalIdForItem: async (itemId) => {
        const item = await services.inbox.get(services.ownerId, itemId).catch((error: unknown) => {
          if ((error as { code?: unknown }).code === "not_found") return null;
          throw error;
        });
        return item && item.target.kind === "approval" ? item.target.approvalId : null;
      },
    }));
  }
  // LIV-3: real child waits become wait-graph edges while they run.
  const stopObserving = services ? ctx.terminalAgents.agents.observeWaits(createWaitObserver({ ownerId: services.ownerId, spawn: services.spawn, waitGraph: services.waitGraph })) : null;
  // With the flag off or startup failed, the routes still answer 503, never 404.
  mount.mountRoutes();
  return {
    close: async () => {
      stopObserving?.();
      await mount.close();
    },
  };
}

/**
 * APR-6 "human": an interactive owner session (Clerk JWT or platform-verified browser),
 * never a delegated agent bearer and never a call from this machine's own terminals.
 * Local dev with auth off has no session, so the dev principal counts there only.
 */
export function isHumanCaller(c: Context, getPrincipal: (c: Context) => RequestPrincipal, env: Record<string, string | undefined>): boolean {
  let principal: RequestPrincipal;
  try {
    principal = getPrincipal(c);
  } catch (error: unknown) {
    console.warn("[agents] principal unavailable:", error instanceof Error ? error.name : "unknown_error");
    return false;
  }
  const remoteAddress = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  if (isDirectLoopbackCaller(remoteAddress, (name) => c.req.header(name)) && hasVerifiedRuntimeBearer(c)) return false;
  if (isInteractiveOwnerPrincipal(c, principal)) return true;
  return principal.source === "dev-default" && env.NODE_ENV !== "production";
}
