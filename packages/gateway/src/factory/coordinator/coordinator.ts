/**
 * The factory coordinator on the owner's main computer (spec 2730 "Stage
 * engine", "Always listening"): claims cards, drives runs through their
 * stages, applies card automation and commands, polls the ship gate, and
 * serves `/api/factory/*`. Built by the integrator with
 * `createFactoryCoordinator(...)`; `start()` reconciles every unfinished run,
 * then starts the reconcile tick and ship poller; `stop()` stops loops and
 * drains event subscribers.
 */
import type { Hono } from "hono";
import {
  FactoryError, factoryErrorBody,
  type FactoryCommandName, type FactoryRelayMessageOf, type RunSource,
} from "@matrix-os/contracts/factory";
import type { FactoryRegistry } from "../files/registry.js";
import type { EmployeeIdentityService } from "../identity/service.js";
import type { LinkedAccountsService } from "../identity/linked-accounts.js";
import type { FactoryDeliverHandlers, FactoryRelay, FactoryRelayResult } from "../relay/types.js";
import type { FactoryRepository, QuestionRow, RunRow } from "../store/repository.js";
import { createCardAutomation } from "./automation.js";
import { createFactoryClaims } from "./claims.js";
import { createFactoryCommands } from "./commands.js";
import { defaultLog, defaultNewId, type CoordinatorContext } from "./context.js";
import { FactoryEngine } from "./engine.js";
import { createFactoryEventHub, type FactoryEventHub } from "./events.js";
import { createFactoryReconciler } from "./reconcile.js";
import { createFactoryRoutes } from "./routes.js";
import { createRunLock } from "./run-lock.js";
import { createShipPoller } from "./ship.js";
import { createStageEventHandler, type RespondStageEvents } from "./stage-events.js";
import { createCoordinatorStartup, type RunRepairResult } from "./startup.js";
import { createStoreThreadsPort } from "./threads-port.js";
import { probeProvisioningEmployees } from "./employee-status.js";
import type {
  CoordinatorThreadsPort, FactoryAccessPort, FactoryBoardEvents, FactoryBoardPort, FactoryClaimResult, FactoryCommandActor,
  FactoryCommandResult, FactoryDevGithubTokenPort, FactoryGithubReader, FactoryPrEvent, FactoryReworkInput,
} from "./types.js";

export interface FactoryCoordinatorOptions {
  ownerId: string;
  store: FactoryRepository;
  registry: FactoryRegistry;
  relay: FactoryRelay;
  board: FactoryBoardPort;
  access: FactoryAccessPort;
  /** The thread service (owner C); defaults to writing straight to the store. */
  threads?: CoordinatorThreadsPort;
  github?: FactoryGithubReader | null;
  boardEvents?: FactoryBoardEvents;
  events?: FactoryEventHub;
  /** True on the owner's primary computer; routes answer 404 elsewhere. */
  isPrimary?: boolean;
  localMode?: boolean;
  integrations?: { github: boolean; linear: boolean; slack: boolean };
  /** Local test mode only: where the setup notice saves the development GitHub token. */
  devGithubToken?: FactoryDevGithubTokenPort | null;
  /** Whether the owner may use the factory (the platform's software-factory flag); null when unknown. Omitted, always yes. */
  platformAccess?: () => Promise<boolean | null>;
  runUrl?(runId: string): string | null;
  /** Employee avatars and persona (Slack, Linear); omitted leaves the avatar routes unavailable. */
  identity?: EmployeeIdentityService | null;
  /** Control Tower "Linked accounts"; omitted leaves those routes unavailable. */
  linkedAccounts?: LinkedAccountsService | null;
  now?(): Date;
  log?(message: string, error?: unknown): void;
}

export interface FactoryCoordinator {
  claimCard(taskId: string, source: RunSource): Promise<FactoryClaimResult>;
  /** Same as `claimCard`: intake paths (Linear, Slack, Control Tower) call it after creating or linking a card. */
  startRunFromCard(taskId: string, source: RunSource): Promise<FactoryClaimResult>;
  applyCommand(runId: string, command: FactoryCommandName, actor: FactoryCommandActor): Promise<FactoryCommandResult>;
  answerQuestion(questionId: string, answer: string, actor: FactoryCommandActor & { authorName?: string }): Promise<QuestionRow>;
  requestRework(runId: string, input: FactoryReworkInput): Promise<RunRow>;
  /** The thread service recorded a member's answer (first answer wins): resume the waiting stage. */
  onQuestionAnswered(question: QuestionRow): Promise<void>;
  /** A member message reached an agent on the run (counted as an intervention). */
  noteIntervention(runId: string): Promise<void>;
  onStageEvent(message: FactoryRelayMessageOf<"stage.event">, origin?: { slot: string }): Promise<FactoryRelayResult>;
  onEmployeeStatus(message: FactoryRelayMessageOf<"employee.status">, origin?: { slot: string }): Promise<FactoryRelayResult>;
  onPrEvent(event: FactoryPrEvent): Promise<void>;
  /** Deliver-route handlers for the coordinator's inbound relay types (provider events are added by their adapters). */
  handlers(): FactoryDeliverHandlers;
  routes(): Hono;
  events: FactoryEventHub;
  /** Replace the thread port once the thread service exists (it needs the coordinator for commands). */
  setThreads(threads: CoordinatorThreadsPort): void;
  /** Route respond-step events to the conversation, which gates actions on member authorship. */
  setRespondEvents(handler: RespondStageEvents | null): void;
  reconcileOnStart(): Promise<RunRepairResult[]>;
  tick(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createFactoryCoordinator(options: FactoryCoordinatorOptions): FactoryCoordinator {
  const now = options.now ?? (() => new Date());
  const events = options.events ?? createFactoryEventHub();
  const ctx: CoordinatorContext = {
    ownerId: options.ownerId, store: options.store, registry: options.registry, relay: options.relay, board: options.board,
    threads: options.threads ?? createStoreThreadsPort({ store: options.store, events, now }), github: options.github ?? null,
    events, now, newId: defaultNewId, log: options.log ?? defaultLog, runUrl: options.runUrl ?? (() => null), runLock: createRunLock(),
  };
  const engine = new FactoryEngine(ctx);
  const ship = createShipPoller(ctx, engine);
  const automation = createCardAutomation(ctx, engine, ship);
  const claims = createFactoryClaims(ctx, engine);
  const commands = createFactoryCommands(ctx, engine);
  let respondEvents: RespondStageEvents | null = null;
  const stageEvent = createStageEventHandler(ctx, engine, { respondEvents: () => respondEvents });
  const reconciler = createFactoryReconciler({
    ctx, engine, automation, claims, ship, ...(options.boardEvents ? { boardEvents: options.boardEvents } : {}),
    probeProvisioning: () => probeProvisioningEmployees(ctx, (message, origin) => coordinator.onEmployeeStatus(message, origin)),
  });
  const startup = createCoordinatorStartup(ctx, engine, automation);
  let routes: Hono | null = null;
  // Only in local test mode: outside it the setup route answers local_mode_refused.
  const devGithubToken = options.localMode ? options.devGithubToken ?? null : null;

  async function lockFor<T>(runId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
    return runId ? ctx.runLock(runId, fn) : fn();
  }

  const coordinator: FactoryCoordinator = {
    claimCard: (taskId, source) => claims.claimCard(taskId, source),
    startRunFromCard: (taskId, source) => claims.claimCard(taskId, source),
    applyCommand: (runId, command, actor) => ctx.runLock(runId, () => commands.applyCommand(runId, command, actor)),
    async answerQuestion(questionId, answer, actor) {
      const question = await ctx.store.getQuestion(questionId);
      if (!question) throw new FactoryError("not_found", 404);
      return ctx.runLock(question.run_id, () => commands.answerQuestion(questionId, answer, actor));
    },
    requestRework: (runId, input) => ctx.runLock(runId, () => engine.rework(runId, input)),
    onQuestionAnswered: (question) => ctx.runLock(question.run_id, () => commands.questionAnswered(question)),
    noteIntervention: (runId) => ctx.runLock(runId, () => commands.noteIntervention(runId)),
    async onStageEvent(message, origin) {
      const row = await ctx.store.getStageRun(message.stageRunId);
      return lockFor(row?.run_id ?? message.stageRunId, () => stageEvent(message, origin));
    },
    async onEmployeeStatus(message, origin) {
      const employee = await ctx.store.getEmployee(message.employeeId);
      if (!employee || employee.retired_at) return { status: 404, body: factoryErrorBody("not_found") };
      if ((origin && employee.runtime_slot !== origin.slot) || employee.runtime_slot !== message.slot) {
        return { status: 403, body: factoryErrorBody("forbidden") };
      }
      const status = message.status === "retired" ? employee.status : message.status;
      const updated = await ctx.store.setEmployeeStatus(employee.id, { status: status as never, lastSeenAt: now() });
      if (updated) {
        events.publish({ event: { type: "employee.updated", employeeId: updated.id, revision: Number(updated.revision), at: now().toISOString() }, projectId: null });
      }
      if (message.status === "ready") reconciler.onSignal();
      return { status: 200, body: { ok: true } };
    },
    onPrEvent: (event) => ship.onPrEvent(event),
    handlers: () => ({
      "stage.event": (message, origin) => coordinator.onStageEvent(message, origin),
      "employee.status": (message, origin) => coordinator.onEmployeeStatus(message, origin),
    }),
    routes() {
      routes ??= createFactoryRoutes({
        ctx, access: options.access, commands: {
          ...commands,
          applyCommand: (runId, command, actor) => coordinator.applyCommand(runId, command, actor),
          answerQuestion: (questionId, answer, actor) => coordinator.answerQuestion(questionId, answer, actor),
        },
        claims, isPrimary: options.isPrimary ?? true, localMode: options.localMode ?? false, devGithubToken,
        employeeStatus: (message, origin) => coordinator.onEmployeeStatus(message, origin),
        identity: options.identity ?? null, linkedAccounts: options.linkedAccounts ?? null,
        ...(options.platformAccess ? { platformAccess: options.platformAccess } : {}),
        status: () => {
          const integrations = options.integrations ?? { github: Boolean(options.github), linear: false, slack: false };
          if (!devGithubToken) return { localMode: options.localMode ?? false, integrations, localSetup: null };
          const githubToken = devGithubToken.present();
          return { localMode: true, integrations: { ...integrations, github: githubToken }, localSetup: { githubToken } };
        },
      });
      return routes;
    },
    events,
    setThreads(threads) {
      ctx.threads = threads;
    },
    setRespondEvents(handler) {
      respondEvents = handler;
    },
    reconcileOnStart: () => startup(),
    tick: () => reconciler.tick(),
    async start() {
      await startup();
      reconciler.start();
    },
    async stop() {
      await reconciler.stop();
      events.shutdown();
    },
  };
  return coordinator;
}
