import type { Kysely } from "kysely";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import { bootstrapAgentsDatabase, type AgentsDatabase } from "./database.js";
import { createInboxService, type InboxService } from "./inbox-service.js";
import { createApprovalsService, type ApprovalsService } from "./approvals-service.js";
import { createApprovalDecisionPort, type ApprovalDecisionTransactionPort } from "./approvals/decision-port.js";
import { createSpawnService, type SpawnRunner, type SpawnService, type TabRef } from "./spawn-service.js";
import { createNodesService, type NodesService } from "./nodes-service.js";
import { createWaitGraphService, type WaitGraphService } from "./wait-graph.js";
import { startWatchdog, type ProgressProbe, type Watchdog } from "./watchdog.js";
import { createSessionsService, type ArchiveTerminalObservation, type SessionsService } from "./sessions-service.js";
import type { AgentsAnalytics } from "./analytics.js";
import { createDecisionsService, type DecisionsService } from "./decisions-service.js";
import { createBroadcastService, type BroadcastService } from "./broadcast-service.js";
import { createReviewBatchesService, type ReviewBatchesService } from "./review-batches.js";
import { createHandoffsService, type HandoffsService } from "./handoffs-service.js";
import { createProjectTestsService, type ProjectTestsService } from "./project-tests/service.js";
import { createRaceService, type RaceGit, type RaceService, type RaceWorktrees } from "./race/service.js";
import { terminalAgentEnvelope } from "../terminal-agent/envelope.js";
import { createAgentsStreamHub, type AgentsStreamHub } from "./stream-hub.js";
import { createTabSerializer, createTerminalStatusInboxSource, serializeApprovalRegistration } from "./sources/terminal-status.js";
import { fenceAgentsError } from "./terminal-errors.js";
import type { GatewayInboxSource } from "./sources/types.js";
import { AgentsError } from "./errors.js";

const MAINTENANCE_MS = 60 * 60_000;

export interface AgentOrchestrationServices {
  ownerId: string;
  computerId: string | null;
  inbox: InboxService;
  approvals: ApprovalsService;
  /** For WS-13 C5, WS-14 B4, WS-17 B1: the one way to decide an approval. */
  approvalDecisions: ApprovalDecisionTransactionPort;
  spawn: SpawnService;
  nodes: NodesService;
  waitGraph: WaitGraphService;
  watchdog: Watchdog;
  races: RaceService;
  projectTests: ProjectTestsService;
  decisions: DecisionsService;
  broadcasts: BroadcastService;
  reviewBatches: ReviewBatchesService;
  handoffs: HandoffsService;
  sessions: SessionsService;
  stream: AgentsStreamHub;
  close(): Promise<void>;
}

/**
 * Builds WS-4 services over the owner database (spec 2782 Integration wiring):
 * bootstraps the schema, starts the inbox sources and the maintenance sweep.
 * `close()` drains stream subscribers first, then stops sources and timers; it
 * never destroys the shared owner database.
 */
export async function createAgentOrchestrationServices(options: {
  db: Kysely<AgentsDatabase>;
  ownerId: string;
  computerId: string | null;
  terminalEvents?: TerminalEventHub;
  /** Starts agents in terminal tabs (terminal-agent `agents.run`); spawning is unavailable without it. */
  runner?: SpawnRunner;
  homePath?: string;
  /** Terminal verbs for send/stop (terminal-agent verbs and the runtime). */
  sendText?: (ref: TabRef, text: string) => Promise<void>;
  terminate?: (ref: TabRef, expectedIncarnation?: string) => Promise<void>;
  interrupt?: (ref: TabRef) => Promise<void>;
  /** Race worktrees (worktree-manager) and git; racing is unavailable without worktrees. */
  worktrees?: RaceWorktrees;
  git?: RaceGit;
  testRunner?: Parameters<typeof createRaceService>[0]["testRunner"];
  /**
   * The project execution fence for work that starts no terminal (terminal-agent `admitted`):
   * race worktrees and test commands by project, the Tests tab's runs by folder.
   */
  projectAdmission?: {
    forProject<T>(projectId: string, kind: "write" | "run", operation: () => Promise<T>): Promise<T>;
    forPath<T>(path: string, kind: "write" | "run", operation: () => Promise<T>): Promise<T>;
  };
  /** Spec 2782 product events (enums and counts only); none when absent. */
  analytics?: AgentsAnalytics;
  /** LIV-1: a tab's screen and latest hook report, so the watchdog sees a busy agent move. */
  progressProbe?: ProgressProbe;
  archiveTerminalObservation?: (ref: TabRef) => Promise<ArchiveTerminalObservation | null>;
  /** Tests drive the watchdog by hand. */
  watchdogAutostart?: boolean;
  /** Extra sources injected at startup (never imported). */
  inboxSources?: ReadonlyArray<(deps: { inbox: InboxService; ownerId: string }) => GatewayInboxSource>;
  now?: () => Date;
}): Promise<AgentOrchestrationServices> {
  const { db, ownerId } = options;
  await bootstrapAgentsDatabase(db);
  const stream = createAgentsStreamHub({ db, ...(options.now ? { now: () => options.now!().getTime() } : {}) });
  const inbox = createInboxService({ db, ...(options.now ? { now: options.now } : {}), onChange: (change) => stream.notify(change.ownerId) });
  const approvalsService = createApprovalsService({ ...(options.analytics ? { analytics: options.analytics } : {}),
    db, inbox, computerId: options.computerId, ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner),
  });
  // One queue per tab for the terminal's "blocked" item and an approval registering on that tab.
  const serializeTab = createTabSerializer();
  const approvals = serializeApprovalRegistration(approvalsService, serializeTab);
  const spawn = createSpawnService({ ...(options.analytics ? { analytics: options.analytics } : {}),
    db, inbox, homePath: options.homePath ?? "/nonexistent", computerId: options.computerId, ...(options.now ? { now: options.now } : {}),
    onChange: (owner) => stream.notify(owner),
    runner: options.runner ?? { run: async () => { throw new AgentsError("unavailable"); } },
  });
  // Spawns a previous gateway never finished: end their terminals and free their request ids.
  await spawn.reconcile(ownerId).catch((error: unknown) => {
    console.warn("[agents] spawn reconcile failed:", error instanceof Error ? error.name : "unknown_error");
  });
  const unavailable = async () => { throw new AgentsError("unavailable"); };
  // A fenced or shared project refuses the terminal call: a typed 409 for every caller, never a 503.
  const fenced = <A extends unknown[]>(call: (...args: A) => Promise<void>) => async (...args: A): Promise<void> => {
    try {
      await call(...args);
    } catch (error: unknown) {
      throw fenceAgentsError(error);
    }
  };
  const sendText = options.sendText ? fenced(options.sendText) : undefined;
  const terminate = options.terminate ? fenced(options.terminate) : undefined;
  const interrupt = options.interrupt ? fenced(options.interrupt) : undefined;
  const nodes = createNodesService({
    db, sendText: sendText ?? unavailable, terminate: terminate ?? unavailable, envelope: terminalAgentEnvelope,
    ...(interrupt ? { interrupt } : {}),
    ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner),
  });
  const waitGraph = createWaitGraphService({ ...(options.analytics ? { analytics: options.analytics } : {}), db, inbox, computerId: options.computerId, ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner) });
  const watchdog = startWatchdog({ ...(options.analytics ? { analytics: options.analytics } : {}),
    db, inbox, waitGraph, ownerId, computerId: options.computerId, ...(options.now ? { now: options.now } : {}),
    ...(options.watchdogAutostart === false ? { autostart: false } : {}),
    ...(options.progressProbe ? { progressProbe: options.progressProbe } : {}), onChange: (owner) => stream.notify(owner),
  });
  const races = createRaceService({ ...(options.analytics ? { analytics: options.analytics } : {}),
    db, spawn, nodes, worktrees: options.worktrees ?? { create: async () => ({ ok: false }) },
    ...(options.homePath ? { homePath: options.homePath } : {}),
    ...(options.testRunner ? { testRunner: options.testRunner } : {}),
    ...(options.projectAdmission ? { admitProject: (projectId, kind, operation) => options.projectAdmission!.forProject(projectId, kind, operation) } : {}),
    ...(options.git ? { git: options.git } : {}), ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner),
  });
  await races.reconcile(ownerId);
  const decisions = createDecisionsService({
    db, inbox, computerId: options.computerId, envelope: terminalAgentEnvelope, ...(sendText ? { sendText } : {}),
    waitGraph, waitParty: (owner, tab) => spawn.forTab(owner, tab),
    ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner),
  });
  const broadcasts = createBroadcastService({ db, nodes, ...(options.now ? { now: options.now } : {}) });
  const reviewBatches = createReviewBatchesService({ db, nodes, spawn, ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner) });
  const handoffs = createHandoffsService({ db, inbox, nodes, spawn, computerId: options.computerId, ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner) });
  const projectTests = createProjectTestsService({
    homePath: options.homePath ?? "/nonexistent", ...(options.now ? { now: options.now } : {}),
    ...(options.projectAdmission ? { admit: (dir, operation) => options.projectAdmission!.forPath(dir, "run", operation) } : {}),
  });
  const sessions = createSessionsService({ db, nodes, computerId: options.computerId, archiveTerminalObservation: options.archiveTerminalObservation, ...(options.now ? { now: options.now } : {}), onChange: (owner) => stream.notify(owner) });
  const sources: GatewayInboxSource[] = [];
  if (options.terminalEvents) {
    sources.push(createTerminalStatusInboxSource({ hub: options.terminalEvents, inbox, ownerId, computerId: options.computerId, nodes, serializeTab, hasOpenApproval: (ref) => approvals.hasOpenItemForTab(ownerId, ref) }));
  }
  for (const factory of options.inboxSources ?? []) sources.push(factory({ inbox, ownerId }));
  for (const source of sources) source.start();

  const maintenance = setInterval(() => {
    void Promise.all([inbox.sweep(), stream.sweepEvents(), sessions.sweep(ownerId)]).catch((error: unknown) => {
      console.warn("[agents] maintenance sweep failed:", error instanceof Error ? error.name : "unknown_error");
    });
  }, MAINTENANCE_MS);
  maintenance.unref?.();
  // Holds and decision deadlines pass even when nobody polls (a killed hook, an unread gate):
  // expire them within seconds so nothing waits on a dead card (LIV, ORC-3).
  const holdSweep = setInterval(() => {
    void approvals.sweep(ownerId).catch((error: unknown) => {
      console.warn("[agents] approval sweep failed:", error instanceof Error ? error.name : "unknown_error");
    });
    void decisions.sweep(ownerId).catch((error: unknown) => {
      console.warn("[agents] decision sweep failed:", error instanceof Error ? error.name : "unknown_error");
    });
  }, 5_000);
  holdSweep.unref?.();

  let closed = false;
  return {
    ownerId,
    computerId: options.computerId,
    inbox,
    approvals,
    approvalDecisions: createApprovalDecisionPort(approvals, ownerId),
    spawn,
    nodes,
    waitGraph,
    watchdog,
    races,
    projectTests,
    decisions,
    broadcasts,
    reviewBatches,
    handoffs,
    sessions,
    stream,
    async close() {
      if (closed) return;
      closed = true;
      stream.shutdown();
      clearInterval(maintenance);
      clearInterval(holdSweep);
      await watchdog.close();
      await races.close();
      await projectTests.close();
      decisions.close();
      approvals.close();
      await spawn.close();
      await Promise.all(sources.map((source) => source.close()));
      await stream.settled(ownerId);
    },
  };
}
