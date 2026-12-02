/**
 * `registerFactoryServices` (spec 2730 plan, owner I): the one place the
 * gateway wires the software factory.
 *
 * - Primary slot: coordinator, conversation, Linear/Slack adapters and the
 *   factory designer's kernel binding, reached through the platform relay.
 * - Factory computer (`MATRIX_PROVISIONING_CLASS=factory`): the runner.
 * - Local test mode (`MATRIX_FACTORY_LOCAL_EMPLOYEES=1` on a development
 *   gateway, on by default on a preview computer): both, joined by the
 *   in-memory relay, with GitHub through the development token
 *   (`MATRIX_FACTORY_DEV_GITHUB_TOKEN` or `~/system/factory/dev-github-token`,
 *   which Control Tower's setup notice saves).
 *
 * `createFactoryWiring()` is built early so chat adapters, the chat
 * orchestrator and the board's event publisher can be wired before the
 * factory starts; `start()` mounts the routes; `close()` runs at shutdown
 * (loops, then runners, then subscribers; the owner database is closed by its owner).
 */
import { Hono } from "hono";
import type { Kysely } from "kysely";
import { FACTORY_API_BASE, FACTORY_DELIVER_PATH, factoryErrorBody } from "@matrix-os/contracts/factory";
import type { ChatRepository } from "../chat/repository.js";
import { createFactoryBoardEventSource, type ProjectSlugLookup } from "../factory/coordinator/index.js";
import { createFactoryDeliverRoute } from "../factory/relay/deliver-route.js";
import { createDevGithubTokenStore } from "../factory/runner/dev-github-token.js";
import { createFactoryDeliverDispatcher } from "../factory/relay/dispatch.js";
import { createInMemoryFactoryRelay } from "../factory/relay/in-memory.js";
import { createPlatformFactoryRelay } from "../factory/relay/platform-client.js";
import { createFactoryPlatformAccess } from "../factory/relay/platform-access.js";
import type { FactoryRelay } from "../factory/relay/types.js";
import type { FactoryGithubApi, FactoryGithubTokens } from "../factory/runner/github-api.js";
import type { FactoryGit } from "../factory/runner/git.js";
import type { FactoryTerminalPort, FactoryTerminalRuntime } from "../factory/runner/terminal-port.js";
import type { FactoryChatMode } from "../factory/threads/chat-mode.js";
import type { FactoryRepository } from "../factory/store/repository.js";
import type { FactoryDb } from "../factory/store/schema.js";
import type { ProjectTaskRepository } from "../project-tasks/repository.js";
import type { ProjectTaskService } from "../project-tasks/service.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import { createFactoryCoordinatorServices, type FactoryCoordinatorServices } from "./factory-coordinator-services.js";
import type { FactoryEnv } from "./factory-env.js";
import { resolveFactoryStartupEnv } from "./factory-platform-secrets.js";
import { createFactoryGithubReader } from "./factory-github-reader.js";
import { createFactoryKernelAccess } from "./factory-kernel-bindings.js";
import type { FactoryCollaborationAccess } from "./factory-members.js";
import {
  buildFactoryRunner, createLocalEmployeePool, createRunnerTokens, createRunnerUsage, createTerminalPortForServices,
  type FactoryRunnerDeps, type LocalEmployeePool,
} from "./factory-runner-services.js";

export interface FactoryStartInput {
  app: Hono;
  homePath: string;
  env: NodeJS.ProcessEnv;
  /** The single terminal/board owner of this computer; null turns the factory off. */
  ownerId: string | null;
  store: FactoryRepository | null;
  db: Kysely<any> | null;
  projectTasks: ProjectTaskRepository | null;
  projects: ProjectSlugLookup;
  taskService: ProjectTaskService | null;
  chatRepository: ChatRepository | null;
  /** Spec 2689 project access for project members; null or omitted leaves the owner the only member. */
  collaboration?: FactoryCollaborationAccess | null;
  terminalAgents: TerminalAgentServices | null;
  terminalRuntime: FactoryTerminalRuntime;
  /** Index new AI usage before a stage's final usage sample; bounded, and omitted when usage history is off. */
  usageRefresh?: () => Promise<void>;
  /** Test seams: replace the harness terminal, git, GitHub API and tokens. */
  testing?: {
    terminal?: FactoryTerminalPort; git?: FactoryGit; githubApi?: FactoryGithubApi; tokens?: FactoryGithubTokens;
    githubFetch?: typeof fetch; platformFetch?: typeof fetch; githubApiBase?: string; shippedRolesDir?: string; runnerOverrides?: FactoryRunnerDeps["overrides"];
  };
}

export interface FactoryRunningServices {
  env: FactoryEnv;
  coordinator: FactoryCoordinatorServices | null;
  localEmployees: LocalEmployeePool | null;
}

const log = (message: string, error?: unknown) => console.warn(`[factory] ${message}`, error instanceof Error ? error.name : "");

function unavailableRoutes(): Hono {
  const app = new Hono();
  app.all(`${FACTORY_API_BASE}/*`, (c) => c.json(factoryErrorBody("factory_unavailable"), 503));
  return app;
}

export function createFactoryWiring() {
  const kernelAccess = createFactoryKernelAccess();
  const boardSignals = createFactoryBoardEventSource();
  let chatMode: FactoryChatMode | null = null;
  const closers: Array<() => Promise<void> | void> = [];
  let running: FactoryRunningServices | null = null;
  let startRequested = false;

  async function start(input: FactoryStartInput): Promise<FactoryRunningServices> {
    if (running || startRequested) throw new Error("FactoryServicesAlreadyStarted");
    startRequested = true;
    // Main computers installed before the factory fetch their secrets once here (see factory-platform-secrets.ts).
    const env = await resolveFactoryStartupEnv(input.env, {
      log: (message) => console.warn(message), ...(input.testing?.platformFetch ? { fetchImpl: input.testing.platformFetch } : {}),
    });
    running = { env, coordinator: null, localEmployees: null };
    if (env.role === "off") return running;
    const { store } = input;
    if (!store || !input.db || !input.ownerId) {
      log("owner database or owner unavailable; factory routes answer factory_unavailable");
      if (env.role === "coordinator") input.app.route("/", unavailableRoutes());
      return running;
    }
    const terminal = input.testing?.terminal
      ?? (input.terminalAgents ? createTerminalPortForServices(input.terminalAgents, input.terminalRuntime, input.homePath) : null);
    if (env.role === "runner") {
      if (!terminal) {
        log("terminal agents unavailable; the runner is off");
        return running;
      }
      const tokens = input.testing?.tokens ?? createRunnerTokens({ kind: "platform", ...env.platform });
      const runner = buildFactoryRunner({
        homePath: input.homePath, store, terminal, tokens, usage: createRunnerUsage(input.db, input.ownerId, input.usageRefresh), provisioningClass: "factory", localMode: false, log,
        ...(input.testing?.git ? { git: input.testing.git } : {}), ...(input.testing?.githubApi ? { github: input.testing.githubApi } : {}),
        ...(input.testing?.runnerOverrides ? { overrides: input.testing.runnerOverrides } : {}),
      }, env.slot, createPlatformFactoryRelay(env.platform));
      input.app.route("/", runner.localRoutes());
      input.app.route("/", createFactoryDeliverRoute({
        verify: { machineId: env.platform.machineId, secret: env.platform.relaySecret }, role: "runner", handlers: runner.handlers(), log,
      }));
      closers.push(() => runner.close());
      await runner.reconcileOnStart();
      return running;
    }

    // Coordinator (primary computer).
    if (!input.projectTasks) {
      input.app.route("/", unavailableRoutes());
      return running;
    }
    const local = env.localEmployees;
    const memory = local ? createInMemoryFactoryRelay() : null;
    const devToken = local ? createDevGithubTokenStore({ homePath: input.homePath, envToken: local.devGithubToken, log }) : null;
    if (devToken) await devToken.load();
    // In local test mode the token is read on each mint, so one pasted after startup is used without a restart.
    const githubTokens = input.testing?.tokens
      ?? (devToken ? createRunnerTokens({ kind: "dev", token: () => devToken.current() })
        : env.platform ? createRunnerTokens({ kind: "platform", ...env.platform }) : null);
    // Local stages share this computer with the owner's chats and each other: its usage cannot be told apart, so they charge none (cost `unknown`).
    const pool = memory && terminal && githubTokens
      ? createLocalEmployeePool({
          memory, homePath: input.homePath, store, terminal, tokens: githubTokens, usage: null, localMode: true, log,
          ...(input.testing?.git ? { git: input.testing.git } : {}), ...(input.testing?.githubApi ? { github: input.testing.githubApi } : {}),
          ...(input.testing?.runnerOverrides ? { overrides: input.testing.runnerOverrides } : {}),
        })
      : null;
    if (memory && !pool) log("local employees need terminal agents; local runners are off");
    const relay: FactoryRelay = pool ? pool.coordinatorRelay(env.slot)
      : env.platform ? createPlatformFactoryRelay(env.platform)
      : { send: async () => ({ status: 503, body: factoryErrorBody("factory_unavailable") }) };
    const services = createFactoryCoordinatorServices({
      ownerId: input.ownerId, homePath: input.homePath, store, db: input.db as FactoryDb, relay,
      projectTasks: input.projectTasks, projects: input.projects, taskService: input.taskService, chatRepository: input.chatRepository,
      collaboration: input.collaboration ?? null,
      github: githubTokens ? {
        tokens: githubTokens,
        reader: createFactoryGithubReader({
          tokens: githubTokens, resolveTokenLogin: Boolean(local), log: (message) => log(message),
          ...(input.testing?.githubFetch ? { fetchImpl: input.testing.githubFetch } : {}),
          ...(input.testing?.githubApiBase ? { apiBase: input.testing.githubApiBase } : {}),
        }),
      } : null,
      boardSignals, platform: env.platform, localMode: Boolean(local), log,
      // Outside local test mode the platform says whether the owner may use the factory (the software-factory flag);
      // without platform access that answer is unknown, so the status reports factory_unavailable.
      ...(!local ? { platformAccess: env.platform ? (() => {
        const access = createFactoryPlatformAccess({
          ...env.platform, log, ...(input.testing?.platformFetch ? { fetchImpl: input.testing.platformFetch } : {}),
        });
        return () => access.enabled();
      })() : async () => null } : {}),
      devGithubToken: devToken ? {
        present: () => devToken.present(),
        async save(token) {
          await devToken.save(token);
          githubTokens?.clear();
          log("development GitHub token saved");
        },
      } : null,
      ...(input.testing?.shippedRolesDir ? { shippedRolesDir: input.testing.shippedRolesDir } : {}),
      ...(input.testing?.platformFetch ? { platformFetch: input.testing.platformFetch } : {}),
    });
    running.coordinator = services;
    running.localEmployees = pool;
    if (memory) memory.register(env.slot, createFactoryDeliverDispatcher({ role: "coordinator", handlers: services.handlers, log }));
    // Local runner routes first: the coordinator's `/api/factory/*` middleware requires a person.
    if (pool) input.app.route("/", pool.localRoutes());
    input.app.route("/", services.routes());
    if (env.platform) {
      input.app.route("/", createFactoryDeliverRoute({
        verify: { machineId: env.platform.machineId, secret: env.platform.relaySecret }, role: "coordinator", handlers: services.handlers, log,
      }));
    } else {
      input.app.post(FACTORY_DELIVER_PATH, (c) => c.json(factoryErrorBody("factory_unavailable"), 503));
    }
    const ownerId = input.ownerId;
    // Only the owner's own personal runs get the designer tools; members reach the factory through its routes.
    kernelAccess.bind((binding) => (binding.owner.ownerId === ownerId ? services.kernelBindings(binding) : Promise.resolve(null)));
    chatMode = services.conversation.chatMode;
    // Shutdown order: coordinator loops and subscribers, then local runners, then the relay and token caches.
    closers.push(async () => {
      chatMode = null;
      await services.stop();
    });
    if (pool) closers.push(() => pool.close());
    if (memory) closers.push(() => memory.clear());
    closers.push(() => githubTokens?.clear());
    if (pool) await pool.start();
    await services.start();
    return running;
  }

  return {
    kernelAccess,
    boardSignals,
    start,
    /** Card chats in factory mode route new turns to the coordinator once the factory has started. */
    wrapChatOrchestrator<O extends object>(orchestrator: O): O {
      let wrapped: O | null = null;
      return new Proxy(orchestrator, {
        get(target, property) {
          if (chatMode && (property === "admitTurn" || property === "enqueueQueuedTurn")) {
            wrapped ??= chatMode.wrapOrchestrator(target as never) as O;
            return Reflect.get(wrapped, property);
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    /** Board events schedule a coordinator reconcile (signals carry no data). */
    teeBoardEvents<P extends { publish(input: { type: string; scope?: { taskId?: string } }): Promise<void> }>(publisher: P): P {
      return {
        ...publisher,
        publish: (event: Parameters<P["publish"]>[0]) => {
          boardSignals.emit({ type: event.type, ...(event.scope?.taskId ? { taskId: event.scope.taskId } : {}) });
          return publisher.publish(event);
        },
      };
    },
    async close(): Promise<void> {
      for (const close of closers.splice(0)) {
        try {
          await close();
        } catch (error: unknown) {
          log("factory shutdown step failed", error);
        }
      }
    },
  };
}

export type FactoryWiring = ReturnType<typeof createFactoryWiring>;
