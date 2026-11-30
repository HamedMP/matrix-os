/**
 * Runner composition (spec 2730 "Runner", "Local test mode"). On a factory
 * computer one runner serves this computer's slot through the platform relay.
 * In local test mode a pool runs one in-process runner per local employee
 * slot (`local-<hash>`), joined to the coordinator by the in-memory relay;
 * runners there share one database, so each event is sent as the slot of the
 * employee that holds its stage run.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { factoryErrorBody, type FactoryRelayMessage } from "@matrix-os/contracts/factory";
import { createFactoryDeliverDispatcher } from "../factory/relay/dispatch.js";
import type { InMemoryFactoryRelay } from "../factory/relay/in-memory.js";
import type { FactoryRelay, FactoryRelayResult } from "../factory/relay/types.js";
import { createFactoryGit, type FactoryGit } from "../factory/runner/git.js";
import {
  createFactoryGithubApi, createFactoryGithubTokens, type FactoryGithubApi, type FactoryGithubTokenSource, type FactoryGithubTokens,
} from "../factory/runner/github-api.js";
import { createFactoryRunner, type FactoryRunner, type FactoryRunnerOptions } from "../factory/runner/runner.js";
import { createFactoryTerminalPort, type FactoryTerminalPort, type FactoryTerminalRuntime } from "../factory/runner/terminal-port.js";
import { createUsageHistoryWindow, type FactoryUsageSource } from "../factory/runner/usage.js";
import type { FactoryRepository } from "../factory/store/repository.js";
import { createTerminalAgentRegistry } from "../terminal-agent/registry.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";

const MAX_LOCAL_RUNNERS = 16;
/** Above the runner's own per-route limit (16 KiB), so the runner's limit decides. */
const LOCAL_PROXY_BODY_BYTES = 64 * 1024;

/** The pieces every runner on this computer shares. Tests replace any of them. */
export interface FactoryRunnerDeps {
  homePath: string;
  store: FactoryRepository;
  terminal: FactoryTerminalPort;
  git?: FactoryGit;
  github?: FactoryGithubApi;
  tokens: FactoryGithubTokens;
  usage: FactoryUsageSource | null;
  provisioningClass?: string;
  localMode: boolean;
  log?: (message: string, error?: unknown) => void;
  overrides?: Partial<FactoryRunnerOptions>;
}

export function createTerminalPortForServices(services: TerminalAgentServices, runtime: FactoryTerminalRuntime, homePath: string): FactoryTerminalPort {
  return createFactoryTerminalPort({
    agents: services.agents, verbs: services.verbs, status: services.status,
    registry: createTerminalAgentRegistry({ homePath }), runtime,
  });
}

export function createRunnerTokens(source: FactoryGithubTokenSource): FactoryGithubTokens {
  return createFactoryGithubTokens({ source });
}

/** `refresh` indexes new usage before a stage's final sample (bounded by the history service). */
export function createRunnerUsage(db: Kysely<any> | null, ownerId: string | null, refresh?: () => Promise<void>): FactoryUsageSource | null {
  return db && ownerId ? { ...createUsageHistoryWindow({ db, ownerId }), ...(refresh ? { refresh } : {}) } : null;
}

export function buildFactoryRunner(deps: FactoryRunnerDeps, slot: string, relay: FactoryRelay): FactoryRunner {
  return createFactoryRunner({
    homePath: deps.homePath, slot, store: deps.store, relay, terminal: deps.terminal,
    git: deps.git ?? createFactoryGit({ homePath: deps.homePath }),
    github: deps.github ?? createFactoryGithubApi(),
    tokens: deps.tokens, usage: deps.usage, localMode: deps.localMode,
    ...(deps.provisioningClass ? { provisioningClass: deps.provisioningClass } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...deps.overrides,
  });
}

/** A relay that sends each runner event as the slot of the employee holding its stage run. */
function localRunnerRelay(memory: InMemoryFactoryRelay, store: FactoryRepository, fallbackSlot: string): FactoryRelay {
  async function originFor(message: FactoryRelayMessage): Promise<string> {
    if (message.type === "employee.status") return message.slot;
    if (message.type !== "stage.event") return fallbackSlot;
    const stage = await store.getStageRun(message.stageRunId);
    const employee = stage?.employee_id ? await store.getEmployee(stage.employee_id) : undefined;
    return employee?.runtime_slot ?? fallbackSlot;
  }
  return {
    async send(targetSlot, message, options) {
      return memory.relay(await originFor(message)).send(targetSlot, message, options);
    },
  };
}

export interface LocalEmployeePool {
  /** The coordinator's relay: delivering to a `local-` slot starts that slot's runner first. */
  coordinatorRelay(coordinatorSlot: string): FactoryRelay;
  /** `/api/factory/local/*` for every local runner (each answers only for its own active stage). */
  localRoutes(): Hono;
  start(): Promise<void>;
  idle(): Promise<void>;
  close(): Promise<void>;
}

export function createLocalEmployeePool(deps: FactoryRunnerDeps & {
  memory: InMemoryFactoryRelay;
  /** Tests replace the runner; production builds the real one. */
  buildRunner?: (slot: string, relay: FactoryRelay, store: FactoryRepository) => FactoryRunner;
}): LocalEmployeePool {
  const log = deps.log ?? ((message: string) => console.warn(`[factory-local] ${message}`));
  const runners = new Map<string, { runner: FactoryRunner; routes: Hono; unregister: () => void }>();
  const build = deps.buildRunner ?? ((slot: string, relay: FactoryRelay, store: FactoryRepository) => buildFactoryRunner({ ...deps, store, localMode: true }, slot, relay));
  let closed = false;
  let fallbackSlot: string | null = null;
  /** Runners share one inbox and worktree folder: each restart reconcile sees only its employee's stages (others go to the first runner), and no sweep removes a run any runner still works on. */
  const runOf = (row: { message: unknown }) => (row.message as { message?: { runId?: string } } | null)?.message?.runId;
  const storeFor = (slot: string): FactoryRepository => new Proxy(deps.store, { get: (target, key) => key === "inboxEndedBefore"
    ? async (before: Date) => { const live = new Set((await target.inboxUnfinished()).map(runOf)); return (await target.inboxEndedBefore(before)).filter((row) => !live.has(runOf(row))); }
    : key === "inboxUnfinished"
    ? async () => (await Promise.all((await target.inboxUnfinished()).map(async (row) => {
      const stage = await target.getStageRun(row.stage_run_id);
      const owner = stage?.employee_id ? (await target.getEmployee(stage.employee_id))?.runtime_slot : undefined;
      return (owner && runners.has(owner) ? owner : fallbackSlot) === slot ? [row] : [];
    }))).flat()
    : ((value: unknown) => (typeof value === "function" ? value.bind(target) : value))(Reflect.get(target, key, target)) });

  /** At the cap, close runners whose employee was retired (retire is refused while a stage is active, so they are idle). */
  async function evictRetired(): Promise<void> {
    for (const [slot, entry] of [...runners]) {
      if (await deps.store.findEmployeeBySlot(slot)) continue;
      runners.delete(slot);
      entry.unregister();
      await entry.runner.close();
    }
  }

  async function ensure(slot: string): Promise<FactoryRunner | null> {
    const existing = runners.get(slot);
    if (existing) return existing.runner;
    if (closed || !slot.startsWith("local-")) return null;
    if (runners.size >= MAX_LOCAL_RUNNERS) await evictRetired();
    const raced = runners.get(slot);
    if (raced) return raced.runner;
    if (closed || runners.size >= MAX_LOCAL_RUNNERS) return null;
    const runner = build(slot, localRunnerRelay(deps.memory, deps.store, slot), storeFor(slot));
    const unregister = deps.memory.register(slot, createFactoryDeliverDispatcher({ role: "runner", handlers: runner.handlers(), log }));
    runners.set(slot, { runner, routes: runner.localRoutes(), unregister });
    return runner;
  }

  return {
    coordinatorRelay(coordinatorSlot) {
      const relay = deps.memory.relay(coordinatorSlot);
      return {
        async send(targetSlot, message, options): Promise<FactoryRelayResult> {
          if (targetSlot.startsWith("local-") && !(await ensure(targetSlot))) return { status: 503, body: factoryErrorBody("dispatch_unreachable") };
          return relay.send(targetSlot, message, options);
        },
      };
    },
    localRoutes() {
      const app = new Hono();
      const limit = bodyLimit({ maxSize: LOCAL_PROXY_BODY_BYTES, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) });
      app.post("/api/factory/local/*", limit, async (c) => {
        const body = await c.req.arrayBuffer();
        let last: Response | null = null;
        for (const { routes } of runners.values()) {
          const response = await routes.request(c.req.url, { method: "POST", headers: c.req.raw.headers, body });
          // Each runner refuses stages it does not hold (403); the first that holds it answers.
          if (response.status !== 403) return response;
          last = response;
        }
        return last ?? c.json(factoryErrorBody("forbidden"), 403);
      });
      return app;
    },
    async start() {
      const employees = await deps.store.listEmployees();
      for (const employee of employees) if (employee.local) await ensure(employee.runtime_slot);
      fallbackSlot = runners.keys().next().value ?? null;
      for (const { runner } of [...runners.values()]) await runner.reconcileOnStart();
    },
    async idle() {
      for (const { runner } of runners.values()) await runner.idle();
    },
    async close() {
      closed = true;
      for (const { runner, unregister } of runners.values()) {
        unregister();
        await runner.close();
      }
      runners.clear();
    },
  };
}
