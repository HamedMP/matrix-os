import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { Kysely } from "kysely";
import type { RequestPrincipal } from "../request-principal.js";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import type { AgentsDatabase } from "../agents/database.js";
import { readAgentsFlags } from "../agents/flags.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../agents/services.js";
import { createAgentsRouteContext, type AgentsRouteContext } from "../agents/routes/context.js";
import { createAgentsInboxRoutes } from "../agents/routes/inbox.js";
import { createAgentsApprovalRoutes } from "../agents/routes/approvals.js";
import { createAgentsSpawnRoutes } from "../agents/routes/spawn.js";
import { createAgentsNodeRoutes } from "../agents/routes/nodes.js";
import { createAgentsWaitGraphRoutes } from "../agents/routes/wait-graph.js";
import { createAgentsProjectTestsRoutes } from "../agents/routes/project-tests.js";
import { createAgentsDecisionRoutes } from "../agents/routes/decisions.js";
import { createAgentsBroadcastRoutes } from "../agents/routes/broadcast.js";
import { createAgentsReviewRoutes } from "../agents/routes/review.js";
import { createAgentsHandoffRoutes } from "../agents/routes/handoffs.js";
import { createAgentsRaceRoutes } from "../agents/routes/races.js";
import { createAgentsSessionRoutes } from "../agents/routes/sessions.js";
import type { RaceWorktrees } from "../agents/race/service.js";
import { createWorktreeManager } from "../worktree-manager.js";
import type { SpawnRunner, TabRef } from "../agents/spawn-service.js";
import { defineStudioV2Port, PRODUCT_ANALYTICS_PORT, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "./studio-v2-startup.js";

/** WS-2 provides featureGate on this port (D25); same id and shape as its token. */
/** D20: WS-15 5.6b Wait (LC-19) resumes a paused agent session through this. */
export const AGENT_SESSION_CONTROL_PORT = defineStudioV2Port<AgentSessionControl>("agents.sessionControl");
const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");
import { AGENT_APPROVALS_PORT, createAgentApprovalsPort, gateAgentApprovalsPort } from "../agents/approvals/push-port.js";
import { createWaitObserver } from "../agents/wait-observer.js";
import { createAgentOrchestrationKernelTools } from "../agents/kernel-tools.js";
import { registerAgentOperations } from "../agents/operations.js";
import { missionServicesFactory, registerMissionOperations } from "../agents/mission/operations.js";
import { createMissionHumanRoutes } from "../agents/mission/human-routes.js";
import { createSessionControl, type AgentSessionControl } from "../agents/session-control.js";
import type { AgentsAnalytics } from "../agents/analytics.js";
import { AgentsError } from "../agents/errors.js";
import { isInteractiveOwnerPrincipal, hasVerifiedRuntimeBearer, JWT_CLAIMS_CONTEXT_KEY } from "../request-principal.js";
import { isDirectLoopbackCaller } from "../terminal-agent/local-token.js";
import { registerAgentsStreamWebSocket } from "../agents/routes/stream-ws.js";

export interface AgentOrchestrationMount {
  /** Starts (once) and resolves to the services, or null when killed, misconfigured or startup failed. */
  services(): Promise<AgentOrchestrationServices | null>;
  /** The owner/flag/person checks the agents routes use, for routes mounted beside them. */
  routeContext: AgentsRouteContext;
  /** The request-time gate (featureGate port, else the MATRIX_FLAGS stub; the kill switch wins). */
  enabled(): Promise<boolean>;
  /** The services if something already started them, else null (never starts them). */
  started(): Promise<AgentOrchestrationServices | null> | null;
  /** With `deferRoutes`, mounts the routes (call after every fallible step). */
  mountRoutes(): void;
  close(): Promise<void>;
}

/**
 * Mounts Studio v2 agents (spec 2782) under `/api/agents` and `/ws/agents/stream`.
 * Routes always exist: with the flag off they answer 503 `unavailable` (featureGate contract), and
 * without an owner database 503 `unavailable`. Data is kept either way.
 */
/** The terminal side WS-4 builds on, as server.ts has it. */
export interface AgentTerminalDeps {
  terminalAgents: Pick<TerminalAgentServices, "events" | "agents" | "verbs">;
}

export function mountAgentOrchestration(options: Partial<AgentTerminalDeps> & {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  getPrincipal: (c: Context) => RequestPrincipal;
  terminalEvents?: TerminalEventHub;
  /** Resolves a terminal caller (zellij session + pane) to the owner's tab. */
  resolveCaller?: (caller: { sessionName: string; paneId: string }) => Promise<{ workspaceId: string; tabId: string; incarnation?: string | null } | undefined>;
  /** terminal-agent `agents.run` (spawn) and the owner's home (cwd resolution). */
  runner?: SpawnRunner;
  homePath?: string;
  sendText?: (ref: TabRef, text: string) => Promise<void>;
  terminate?: (ref: TabRef) => Promise<void>;
  env?: Record<string, string | undefined>;
  /** Composer contract (D18): do fallible steps first and mount routes last, since Hono cannot unmount. */
  deferRoutes?: boolean;
  /**
   * D25: WS-2 featureGate through the composer port, read at request time. When it is
   * present, services start unless the host kill switch is off, and each request asks it.
   */
  featureGate?: () => { isEnabled(flag: string): Promise<boolean> } | null;
  /** Spec 2782 product events; read at capture time. */
  analytics?: AgentsAnalytics;
}): AgentOrchestrationMount {
  const env = options.env ?? process.env;
  const { terminalAgents } = options;
  const terminalEvents = options.terminalEvents ?? terminalAgents?.events;
  const resolveCaller = options.resolveCaller ?? (terminalAgents ? (caller: { sessionName: string; paneId: string }) => terminalAgents.agents.resolveCallerTab(caller) : undefined);
  const runner = options.runner ?? terminalAgents?.agents;
  const sendText = options.sendText ?? (terminalAgents ? async (ref: TabRef, text: string) => { await terminalAgents.verbs.send(ref, { text }); } : undefined);
  const terminate = options.terminate ?? (terminalAgents ? (ref: TabRef) => terminalAgents.agents.stop(ref) : undefined);
  // Race worktrees only ever come from the worktree manager (managedWorktreePath), never from input.
  const worktreeManager = options.homePath ? createWorktreeManager({ homePath: options.homePath }) : null;
  const worktrees: RaceWorktrees | undefined = worktreeManager ? {
    async create(input) {
      const result = await worktreeManager.createWorktree({ projectSlug: input.projectSlug, branch: input.branch, createBranch: true, ...(input.baseRef ? { baseRef: input.baseRef } : {}) });
      return result.ok ? { ok: true, id: result.worktree.id, path: result.worktree.path } : { ok: false };
    },
    async remove(input) {
      // A racer's worktree is disposable once another was kept; its branch stays.
      const result = await worktreeManager.deleteWorktree({ projectSlug: input.projectSlug, worktreeId: input.worktreeId, confirmDirtyDelete: true });
      if (!result.ok) console.warn("[agents] race worktree not removed:", result.error?.code ?? "unknown");
    },
  } : undefined;
  const interrupt = terminalAgents ? async (ref: TabRef) => { await terminalAgents.verbs.interrupt(ref); } : undefined;
  const flags = readAgentsFlags(env);
  const killed = env.MATRIX_STUDIO_V2_AGENTS?.trim().toLowerCase() === "off";
  const gatePresent = Boolean(options.featureGate?.());
  // Fail closed: the stub decides only when no gate is provided.
  const isEnabled = async (): Promise<boolean> => {
    if (killed) return false;
    const gate = options.featureGate?.();
    if (!gate) return flags.enabled;
    try {
      return await gate.isEnabled("studio_v2_agents");
    } catch (error: unknown) {
      console.warn("[agents] feature gate unavailable:", error instanceof Error ? error.name : "unknown_error");
      return false;
    }
  };
  const owners = [...new Set(options.ownerIds.map((id) => id.trim()).filter(Boolean))];
  const computerId = env.MATRIX_HANDLE?.trim() || null;
  const startable = !killed && options.db !== null && owners.length === 1;
  let ready: Promise<AgentOrchestrationServices | null> | null = null;
  // Started on the first request the gate lets through (D25: the PostHog flag may turn on
  // later), or at once in local dev where the MATRIX_FLAGS stub already says yes.
  const start = (): Promise<AgentOrchestrationServices | null> => ready ??= startable && options.db
    ? createAgentOrchestrationServices({
      db: options.db as Kysely<AgentsDatabase>, ownerId: owners[0]!, computerId,
      ...(terminalEvents ? { terminalEvents } : {}),
      ...(runner ? { runner } : {}),
      ...(options.homePath ? { homePath: options.homePath } : {}),
      ...(sendText ? { sendText } : {}),
      ...(terminate ? { terminate } : {}),
      ...(interrupt ? { interrupt } : {}),
      ...(worktrees ? { worktrees } : {}),
      ...(options.analytics ? { analytics: options.analytics } : {}),
    }).catch((error: unknown) => {
      console.error("[agents] startup failed:", error instanceof Error ? error.name : "unknown_error", error instanceof Error ? error.message : "");
      return null;
    })
    : Promise.resolve(null);
  if (!gatePresent && flags.enabled) void start();
  const context = createAgentsRouteContext({
    enabled: isEnabled, services: start, getPrincipal: options.getPrincipal, ownerIds: owners,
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
    options.app.route("/api/agents", createAgentsWaitGraphRoutes(context));
    options.app.route("/api/agents", createAgentsProjectTestsRoutes(context));
    options.app.route("/api/agents", createAgentsDecisionRoutes(context));
    options.app.route("/api/agents", createAgentsBroadcastRoutes(context));
    options.app.route("/api/agents", createAgentsReviewRoutes(context));
    options.app.route("/api/agents", createAgentsHandoffRoutes(context));
    options.app.route("/api/agents", createAgentsRaceRoutes(context));
    options.app.route("/api/agents", createAgentsSessionRoutes(context));
    registerAgentsStreamWebSocket({ app: options.app, upgradeWebSocket: options.upgradeWebSocket, context });
  };
  if (!options.deferRoutes) mountRoutes();
  return {
    services: start,
    routeContext: context,
    enabled: isEnabled,
    started: () => ready,
    mountRoutes,
    async close() {
      await (await ready)?.close();
    },
  };
}

/** The platform proxy sets this (and strips it from callers) when a request came in on a bearer or native-app session. */
const NATIVE_APP_SESSION_PROXY_HEADER = "x-matrix-native-app-session";

/**
 * APR-6 "human": a person in a browser session, and nothing an agent on this or another
 * machine can hold. Refused: this machine's terminals (local token over loopback),
 * delegated run bearers, and device-flow credentials, which is what `matrix login` stores
 * for the CLI. The two ways an owner reaches the gateway tell them apart:
 *  - a platform JWT presented directly carries its provenance: only `clerk-browser` with the
 *    platform's `verified_human_browser` proof counts (`clerk-device` and unlabelled tokens do not);
 *  - a request the platform proxied counts unless the platform marked it as a bearer or
 *    native-app session, which is how a device-flow token arrives there.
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
  if (principal.source === "dev-default") return env.NODE_ENV !== "production";
  if (!isInteractiveOwnerPrincipal(c, principal)) return false;
  if (principal.source === "jwt") {
    const claims = c.get(JWT_CLAIMS_CONTEXT_KEY as never) as { session_provenance?: unknown; verified_human_browser?: unknown } | undefined;
    return claims?.session_provenance === "clerk-browser" && claims.verified_human_browser === true;
  }
  return c.req.header(NATIVE_APP_SESSION_PROXY_HEADER) === undefined;
}

/** WS-4's Studio v2 startup module (program D18): one line in STUDIO_V2_MODULES. */
export async function startAgentsStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const mount = mountAgentOrchestration({
    app: ctx.app, upgradeWebSocket: ctx.upgradeWebSocket, db: ctx.kysely, ownerIds: ctx.ownerIds,
    getPrincipal: ctx.requirePrincipal, homePath: ctx.homePath, terminalAgents: ctx.terminalAgents, env: ctx.env,
    deferRoutes: true, featureGate: () => ctx.ports.get(FEATURE_GATE_PORT),
    analytics: (event, properties) => ctx.ports.get(PRODUCT_ANALYTICS_PORT)?.capture(event, properties),
  });
  // Fallible steps first (schema bootstrap, services), routes last (composer contract).
  await mount.started();
  // D20: WS-17 (push actions) and other surfaces decide through this port only. Lazy: a push
  // never starts WS-4; a decision does (it already passed the caller's own gate).
  // The port asks the same request-time gate as the routes: after a rollback an outstanding
  // push action decides nothing and no push gets approval facts.
  ctx.ports.provide(AGENT_APPROVALS_PORT, gateAgentApprovalsPort({
    async decide(input) {
      const services = await mount.services();
      if (!services) throw new AgentsError("unavailable");
      return services.approvalDecisions.decide(input);
    },
    async approvalForPush(attention) {
      const services = await mount.started();
      if (!services) return null;
      return createAgentApprovalsPort({
        approvals: services.approvals, decisions: services.approvalDecisions, ownerId: services.ownerId,
        approvalIdForItem: async (itemId) => {
          const item = await services.inbox.get(services.ownerId, itemId).catch((error: unknown) => {
            if ((error as { code?: unknown }).code === "not_found") return null;
            throw error;
          });
          return item && item.target.kind === "approval" ? item.target.approvalId : null;
        },
      }).approvalForPush!(attention);
    },
  }, mount.enabled));
  // LIV-3: real child waits become wait-graph edges while they run (once WS-4 is running).
  const stopObserving = ctx.terminalAgents.agents.observeWaits(async (parent, children) => {
    const services = await mount.started();
    if (!services) return async () => undefined;
    return createWaitObserver({ ownerId: services.ownerId, spawn: services.spawn, waitGraph: services.waitGraph })(parent, children);
  });
  // D20 'agents.sessionControl': false while WS-4 is off or not started, never throws.
  ctx.ports.provide(AGENT_SESSION_CONTROL_PORT, createSessionControl({ services: async () => (await mount.enabled() ? mount.services() : null) }));
  // CLI-2: the kernel's agents_* tools, behind the same gate as the routes.
  ctx.terminalAgents.setOrchestration(createAgentOrchestrationKernelTools(async () => (await mount.enabled() ? mount.services() : null)));
  // App OS operations (agents.* in public-api/domains/agents.ts): the SDK, CLI and MCP path.
  registerAgentOperations({ services: () => mount.services(), ownerIds: ctx.ownerIds, env: ctx.env });
  // Swarm mission control (agents-mission domain), behind `agents_mission_control` on top of WS-4's gate.
  const missionServices = missionServicesFactory({ db: ctx.kysely, agents: () => mount.services() });
  registerMissionOperations({ services: missionServices, ownerIds: ctx.ownerIds, env: ctx.env });
  // Human-only mission acts (browser proof via isHumanCaller), behind agents_mission_control too.
  const missionGate = async (): Promise<boolean> => {
    const gate = ctx.ports.get(FEATURE_GATE_PORT);
    // Fail closed like WS-4: the MATRIX_FLAGS stub decides only when no gate is provided.
    if (!gate) {
      const items = (ctx.env.MATRIX_FLAGS ?? "").split(",").map((item) => item.trim());
      return !items.includes("-agents_mission_control") && (items.includes("all") || items.includes("agents_mission_control"));
    }
    return gate.isEnabled("agents_mission_control").catch((error: unknown) => {
      console.warn("[mission] feature gate unavailable:", error instanceof Error ? error.name : "unknown_error");
      return false;
    });
  };
  ctx.app.route("/api/agents", createMissionHumanRoutes({ context: mount.routeContext, services: missionServices, missionEnabled: missionGate }));
  // With the flag off or startup failed, the routes still answer 503, never 404.
  mount.mountRoutes();
  return {
    close: async () => {
      stopObserving();
      ctx.terminalAgents.setOrchestration(null);
      await mount.close();
    },
  };
}
