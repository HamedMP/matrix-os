import { workComputerServices } from "../work-computers/platform-client.js";
import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { Kysely } from "kysely";
import type { RequestPrincipal } from "../request-principal.js";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import type { AgentsDatabase } from "../agents/database.js";
import { createAccountResume, type AccountResumeOffers, type PausedAccountRuntime } from "../agents/account-resume.js";
import { createAccountLimitPauses, type AccountLimitPauses } from "../agents/account-limit-pauses.js";
import type { AccountSwitchPort } from "../ai-accounts/switch-events.js";
import { lifecycleFlagOn } from "../lifecycle/gate.js";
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
import { createRaceWorktrees } from "../agents/race/worktrees.js";
import { createProjectRegistry } from "../project-registry.js";
import { createWorktreeManager } from "../worktree-manager.js";
import type { SpawnRunner, TabRef } from "../agents/spawn-service.js";
import { defineStudioV2Port, PRODUCT_ANALYTICS_PORT, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "./studio-v2-startup.js";

/** WS-2 provides featureGate on this port (D25); same id and shape as its token. */
/** D20: WS-15 5.6b Wait (LC-19) resumes a paused agent session through this. */
export const AGENT_SESSION_CONTROL_PORT = defineStudioV2Port<AgentSessionControl>("agents.sessionControl");
export const TERMINAL_ACCOUNT_RESUME_PORT = defineStudioV2Port<PausedAccountRuntime>("terminal.pausedAccountRuns");
const RESUME_OFFERS_PORT = defineStudioV2Port<Partial<AccountResumeOffers & Pick<AccountSwitchPort, "onLimitSignal">>>("lifecycle.accountSwitch");
export const AGENT_ACCOUNT_LIMIT_PAUSES_PORT = defineStudioV2Port<AccountLimitPauses>("agents.accountLimitPauses");
const FEATURE_GATE_PORT = defineStudioV2Port<{ isEnabled(flag: string): Promise<boolean> }>("public-api.featureGate");
import { AGENT_APPROVALS_PORT, createAgentApprovalsPort, gateAgentApprovalsPort } from "../agents/approvals/push-port.js";
import { createWaitObserver } from "../agents/wait-observer.js";
import { bindAgentNotificationGate } from "../notifications/agent-source.js";
import { createAgentOrchestrationKernelTools } from "../agents/kernel-tools.js";
import { registerAgentOperations } from "../agents/operations.js";
import { missionServicesFactory, registerMissionOperations } from "../agents/mission/operations.js";
import { createMissionHumanRoutes } from "../agents/mission/human-routes.js";
import { MISSION_WORKER_TARGET_PATH } from "@matrix-os/contracts/mission-worker-grant";
import { createMissionWorkerTargetRoutes } from "../public-api/mission-worker-target.js";
import { isApiTokenRevoked, readApiJwtKeyConfig } from "../public-api/token-auth.js";
import { createSessionControl, type AgentSessionControl } from "../agents/session-control.js";
import type { AgentsAnalytics } from "../agents/analytics.js";
import { AgentsError } from "../agents/errors.js";
import { hasVerifiedHumanDevice, hasVerifiedRuntimeBearer, isInteractiveOwnerPrincipal, JWT_CLAIMS_CONTEXT_KEY } from "../request-principal.js";
import { isDirectLoopbackCaller } from "../terminal-agent/local-token.js";
import { registerAgentsStreamWebSocket } from "../agents/routes/stream-ws.js";

export interface AgentOrchestrationMount {
  /** Starts (once) and resolves to the services, or null when killed, misconfigured or startup failed. */
  services(): Promise<AgentOrchestrationServices | null>;
  /** The owner/flag/person checks the agents routes use, for routes mounted beside them. */
  routeContext: AgentsRouteContext;
  /** The request-time gate (featureGate port, else the MATRIX_FLAGS stub; the kill switch wins). */
  enabled(): Promise<boolean>;
  /**
   * The same gate for background work that asks often (every terminal wait, every notification
   * pass): the last answer is reused for a few seconds, so a rollback reaches it that soon.
   */
  enabledRecently(): Promise<boolean>;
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
/** How long background paths reuse the gate's last answer. */
const BACKGROUND_GATE_TTL_MS = 5_000;

/** The terminal side WS-4 builds on, as server.ts has it. */
export interface AgentTerminalDeps {
  /** `admitted` for every launch and write (project fence); `verbs`/`status` only to read progress. */
  terminalAgents: Pick<TerminalAgentServices, "events" | "agents" | "admitted" | "verbs" | "status">;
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
  terminate?: (ref: TabRef, expectedIncarnation?: string) => Promise<void>;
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
  // The caller's tab with its runtime incarnation (approvals bind to it).
  const resolveCaller = options.resolveCaller ?? (terminalAgents ? (caller: { sessionName: string; paneId: string }) => terminalAgents.agents.resolveCallerTab(caller) : undefined);
  // Every launch and terminal write goes through the project execution fence (`admitted`), never the raw runner or verbs.
  const admitted = terminalAgents?.admitted;
  const runner: SpawnRunner | undefined = options.runner ?? (admitted
    ? { run: (input) => admitted.run(input), discard: (ref, incarnation) => admitted.discard(ref, incarnation), findLaunch: (requestId) => admitted.findLaunch(requestId) }
    : undefined);
  const sendText = options.sendText ?? (admitted ? (ref: TabRef, text: string) => admitted.send(ref, text) : undefined);
  const terminate = options.terminate ?? (admitted ? (ref: TabRef, expectedIncarnation?: string) => admitted.stop(ref, expectedIncarnation) : undefined);
  // Race worktrees only ever come from the worktree manager (managedWorktreePath), never from input.
  const worktreeManager = options.homePath ? createWorktreeManager({ homePath: options.homePath }) : null;
  // A losing racer's worktree is never force-deleted while dirty (race/worktrees.ts).
  const projectRegistry = options.homePath ? createProjectRegistry({ homePath: options.homePath }) : null;
  const worktrees: RaceWorktrees | undefined = worktreeManager && projectRegistry ? createRaceWorktrees({
    manager: worktreeManager,
    defaultBranch: async (projectSlug) => (await projectRegistry.readConfig(projectSlug))?.defaultBranch ?? null,
  }) : undefined;
  const interrupt = admitted ? (ref: TabRef) => admitted.interrupt(ref) : undefined;
  // Work that starts no terminal passes the same fence: race worktrees and test commands, the Tests tab's runs.
  const projectAdmission = admitted?.forProject && admitted.forPath ? {
    forProject: <T>(projectId: string, kind: "write" | "run", operation: () => Promise<T>) => admitted.forProject(projectId, kind, operation),
    forPath: <T>(path: string, kind: "write" | "run", operation: () => Promise<T>) => admitted.forPath(path, kind, operation),
  } : undefined;
  // LIV-1: the watchdog's progress signals (reads only, so no fence). The screen is only hashed in memory, never stored.
  const progressProbe = terminalAgents ? async (ref: TabRef, expectedIncarnation?: string) => {
    const matchesPane = async () => (await terminalAgents.verbs.get(ref)).tab.incarnation === expectedIncarnation;
    if (expectedIncarnation && !await matchesPane()) return null;
    const [read, status] = await Promise.all([terminalAgents.verbs.read(ref, { lines: 0 }), terminalAgents.status.get(ref)]);
    if (expectedIncarnation && !await matchesPane()) return null;
    return { ...(read.incomplete ? {} : { screen: read.screen }), ...(status?.reportedAt ? { reportedAt: status.reportedAt } : {}) };
  } : undefined;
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
  let recent: { at: number; answer: Promise<boolean> } | null = null;
  const enabledRecently = (): Promise<boolean> => {
    if (!recent || Date.now() - recent.at >= BACKGROUND_GATE_TTL_MS) recent = { at: Date.now(), answer: isEnabled() };
    return recent.answer;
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
      ...(progressProbe ? { progressProbe } : {}),
      ...(worktrees ? { worktrees } : {}),
      ...(projectAdmission ? { projectAdmission } : {}),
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
    enabledRecently,
    started: () => ready,
    mountRoutes,
    async close() {
      await (await ready)?.close();
    },
  };
}

/** The platform proxy sets this (and strips it from callers) when a request came in on a bearer or native-app session. */
const NATIVE_APP_SESSION_PROXY_HEADER = "x-matrix-native-app-session";
/** The platform proxy sets this (and strips it from callers) on any auth session that is not a verified browser. */
const HUMAN_UNVERIFIED_PROXY_HEADER = "x-matrix-human-unverified";

/** Native clients a person signs in to through the Clerk browser approval page. Never the CLI. */
const TRUSTED_NATIVE_CLIENTS: ReadonlySet<unknown> = new Set(["matrix-os-desktop", "matrix-os-macos"]);

/**
 * APR-6 "human": a person in a browser session or in a trusted native desktop client
 * (Electron Desktop), and nothing an agent on this or another machine can hold. Refused: this
 * machine's terminals (local token over loopback), delegated run bearers, and every other
 * device-flow credential, which is what `matrix login` stores for the CLI. The two ways an
 * owner reaches the gateway tell them apart:
 *  - a platform JWT presented directly carries its proof in its claims: `clerk-browser` with
 *    `verified_human_browser`, or `clerk-device` with `verified_human_device`, a trusted native
 *    `client` and an expiry still ahead (the verifier tolerates 30s of skew; this does not).
 *    A plain `clerk-device` token (the CLI) and unlabelled tokens do not count;
 *  - a proxied native-app session counts only with a device proof verified by authMiddleware.
 *    That proof takes precedence if the platform also marks the session human-unverified.
 *    Other proxied sessions count only when the human-unverified marker is absent.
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
    const claims = c.get(JWT_CLAIMS_CONTEXT_KEY as never) as {
      session_provenance?: unknown; verified_human_browser?: unknown; verified_human_device?: unknown; client?: unknown; exp?: unknown;
    } | undefined;
    if (claims?.session_provenance === "clerk-browser") return claims.verified_human_browser === true;
    return claims?.session_provenance === "clerk-device" && claims.verified_human_device === true
      && TRUSTED_NATIVE_CLIENTS.has(claims.client)
      && typeof claims.exp === "number" && claims.exp * 1000 > Date.now();
  }
  if (c.req.header(NATIVE_APP_SESSION_PROXY_HEADER) !== undefined) return hasVerifiedHumanDevice(c);
  return c.req.header(HUMAN_UNVERIFIED_PROXY_HEADER) === undefined;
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
  // After a rollback the services may still be up: the gate decides, not their existence.
  const stopObserving = ctx.terminalAgents.agents.observeWaits(async (parent, children) => {
    const services = await mount.enabledRecently() ? await mount.started() : null;
    if (!services) return async () => undefined;
    return createWaitObserver({ ownerId: services.ownerId, spawn: services.spawn, waitGraph: services.waitGraph })(parent, children);
  });
  // INB-10: agent items push only while WS-4 is on (the router asks on every pass).
  const unbindNotifications = bindAgentNotificationGate(mount.enabledRecently);
  // D20 'agents.sessionControl': false while WS-4 is off or not started, never throws.
  const activeServices = async () => await mount.enabled() ? mount.services() : null;
  const accountServices = async () => {
    const flags = ctx.ports.get(FEATURE_GATE_PORT);
    return await lifecycleFlagOn(flags?.isEnabled.bind(flags), ctx.env as NodeJS.ProcessEnv, "studio_v2_lifecycle")
      ? activeServices() : null;
  };
  const limitPauses = async () => {
    const services = await accountServices();
    const db = ctx.kysely as Kysely<AgentsDatabase> | null;
    const lifecycle = ctx.ports.get(RESUME_OFFERS_PORT);
    return services && db ? createAccountLimitPauses(db, services.ownerId, lifecycle?.onLimitSignal?.bind(lifecycle)) : null;
  };
  ctx.ports.provide(AGENT_ACCOUNT_LIMIT_PAUSES_PORT, {
    recordAtBoundary: async (signal, origin) => (await limitPauses())?.recordAtBoundary(signal, origin) ?? null,
    getByDecisionId: async (ownerId, id) => (await limitPauses())?.getByDecisionId(ownerId, id) ?? null,
  });
  ctx.ports.provide(AGENT_SESSION_CONTROL_PORT, createSessionControl({
    services: activeServices,
    accountResume: () => {
      const runtime = ctx.ports.get(TERMINAL_ACCOUNT_RESUME_PORT);
      const offers = ctx.ports.get(RESUME_OFFERS_PORT);
      const db = ctx.kysely as Kysely<AgentsDatabase> | null;
      if (!db || !runtime || !offers?.getResumeOffer) return undefined;
      const getResumeOffer = offers.getResumeOffer.bind(offers);
      return async input => {
        try {
          const services = await accountServices();
          if (!services) return false;
          const pauses = createAccountLimitPauses(db, services.ownerId);
          return await createAccountResume({ db, ownerId: services.ownerId, runtime, getResumeOffer,
            readBoundOrigin: async (ownerId, id) => (await pauses.getByDecisionId(ownerId, id))?.origin ?? null })(input);
        } catch (error: unknown) {
          console.warn("[agents] account resume startup unavailable:", error instanceof Error ? error.name : "unknown_error");
          return false;
        }
      };
    },
  }));
  // CLI-2: the kernel's agents_* tools, behind the same gate as the routes.
  ctx.terminalAgents.setOrchestration(
    createAgentOrchestrationKernelTools(async () => (await mount.enabled() ? mount.services() : null)),
    async (tab) => {
      // Check existing prompts even during a feature rollback.
      const services = await mount.started();
      return services?.approvals.hasOpenItemForTab(services.ownerId, {
        workspaceId: tab.workspaceId, tabId: tab.id, incarnation: tab.incarnation,
      }) ?? false;
    },
  );
  // With the flag off or startup failed, the routes still answer 503, never 404.
  const close = async () => {
    stopObserving();
    unbindNotifications();
    ctx.terminalAgents.setOrchestration(null);
    await mount.close();
  };
  try {
    registerAgentOperations({ services: () => mount.services(), ownerIds: ctx.ownerIds, env: ctx.env });
    const missionServices = missionServicesFactory({ db: ctx.kysely, runtimeSlot: ctx.env.MATRIX_RUNTIME_SLOT, provisioner: workComputerServices(ctx.env).provider, agents: () => mount.services() });
    registerMissionOperations({ services: missionServices, readFleetAccounts: ctx.readFleetAccounts, managedCredit: ctx.managedCredit, ownerIds: ctx.ownerIds, env: ctx.env });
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
    ctx.app.route(MISSION_WORKER_TARGET_PATH, createMissionWorkerTargetRoutes({
      isEnabled: async () => await mount.enabled() && await missionGate()
        && (await ctx.ports.get(FEATURE_GATE_PORT)?.isEnabled("studio_v2_api") ?? false),
      local() {
        const ownerId = ctx.ownerId;
        const runtimeSlot = ctx.env.MATRIX_RUNTIME_SLOT;
        const machineId = ctx.env.MATRIX_MACHINE_ID;
        return ownerId && runtimeSlot && machineId ? { ownerId, runtimeSlot, machineId } : null;
      },
      verificationKey: async () => {
        const key = readApiJwtKeyConfig(ctx.env, await ctx.readApiPublicKey?.());
        return key && "publicKey" in key ? key.publicKey : null;
      },
      isTokenRevoked: isApiTokenRevoked,
      read: async (ownerId, query, signal) => {
        const services = await missionServices();
        if (!services?.readVerifiedGoalWorkers || signal.aborted) return { status: "unavailable" };
        return services.readVerifiedGoalWorkers(ownerId, query, signal);
      },
    }));
    mount.mountRoutes();
  } catch (error: unknown) {
    // The composer gets no handle from a module that failed to start (routes already sealed),
    // so undo the hooks here: the kernel tools answer `unavailable` again and the services stop.
    await close();
    throw error;
  }
  return { close };
}
