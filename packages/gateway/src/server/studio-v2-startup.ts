import type { createNodeWebSocket } from "@hono/node-ws";
import type { AppAiRouteRuntime } from "../app-ai/runtime.js";
import { Hono } from "hono";
import type { Kysely } from "kysely";
import type { startUsageHistory } from "../ai-usage/history-service.js";
import type { AiProviderService } from "../ai-providers/service.js";
import type { PushAdapter } from "../channels/push.js";
import type { createGatewayOfficeDocuments } from "../office/gateway-wiring.js";
import type { OsViewStateRepository } from "../os-view-state/repository.js";
import type { getOptionalRequestPrincipal, requireRequestPrincipal } from "../request-principal.js";
import type { BotServices } from "../startup/bots.js";
import type { createGatewayHomeMirrorLifecycle } from "../sync/home-mirror-lifecycle.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import type { Watcher } from "../watcher.js";
import type { createFundedAiServices } from "./funded-ai-services.js";
import type { ServerMessage } from "./types.js";
import { startOfficeStudio } from "../office/gateway-wiring.js";
import { startDiscoveryStudio } from "../startup/discovery.js";
import { startGrowthStudio } from "../growth/register.js";
import { startRabbitsStudio } from "../startup/rabbits-studio.js";
import { startBrainStudio } from "../startup/brain.js";
import { startDesktopFilesStudio } from "./ws9-routes.js";
import { startLifecycleStudio } from "../lifecycle/register.js";

import { startVoiceStudio } from "../voice/live/studio.js";
import { publicApiStudioModule } from "../public-api/studio-module.js";
import { startAgentsStudio } from "./agents-routes.js";
import { startMobileStudio } from "../mobile/studio.js";
import { startHerdrParityStudio } from "../terminal-agent/herdr-parity-studio.js";
import { startStudioPortsStudio } from "../studio-ports/studio.js";
import { startStudioSourceControlStudio } from "../studio-source-control/studio.js";

/**
 * Studio v2 startup composer (program spec 2780, ownership: gateway `server.ts` line budget).
 *
 * `server.ts` builds one {@link StudioV2StartupContext} and calls {@link startStudioV2} once.
 * Each workstream mounts its gateway routes and services from a module in its own files
 * and adds exactly ONE line to {@link STUDIO_V2_MODULES}. Modules start in list order and
 * close in reverse order. A module that throws or hangs is logged and skipped, so one
 * workstream cannot take the gateway down. Each module registers on its own router.
 * The gateway mounts that router after the module succeeds. Every module still gates
 * its routes behind its Studio v2 flag.
 * A start that resolves after its timeout has its handle closed when it arrives.
 */
export interface StudioV2StartupContext {
  app: Hono;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  env: Readonly<Record<string, string | undefined>>;
  homePath: string;
  /** Owner Postgres (`kyselyInstance`). */
  kysely: Kysely<any> | null;
  /** Chat repository Postgres handle (`chatRepository.kysely`). */
  chatKysely: Kysely<any> | null;
  /** Owner database services handle (`ownerDatabaseServices.kyselyInstance`). */
  ownerKysely: Kysely<any> | null;
  ownerId: string | undefined;
  ownerIds: readonly string[];
  browserAgentTabs?: import("../browser-lab/routes.js").BrowserLabHandle["agentTabs"];
  handle: string | undefined;
  requirePrincipal: typeof requireRequestPrincipal;
  optionalPrincipal: typeof getOptionalRequestPrincipal;
  broadcastToOwner: (ownerId: string, message: ServerMessage) => void;
  watcher: Watcher;
  osViewState: OsViewStateRepository | null;
  botServices: BotServices | undefined;
  admitBotContinuation?: import("../bots/continuations.js").BotContinuationAdmitter;
  organizationPrecondition?: Pick<import("../collaboration/organization-precondition.js").OrganizationPrecondition, "require">;
  pushAdapter: PushAdapter;
  appAiRoutes?: AppAiRouteRuntime | null;
  fundedCredentialProvider: ReturnType<typeof createFundedAiServices>["fundedCredentialProvider"];
  readFleetAccounts?: import("../agents/mission/fleet-accounts.js").ReadMissionFleetAccounts;
  managedCredit?: import("../agents/mission/operations.js").MissionCreditSource;
  /** Platform API signing public key from the gateway's host snapshot, including rotations. */
  readApiPublicKey?: () => Promise<string | null | undefined>;
  terminalAgents: TerminalAgentServices;
  officeDocuments: ReturnType<typeof createGatewayOfficeDocuments>;
  homeMirrorReadiness: ReturnType<typeof createGatewayHomeMirrorLifecycle>["readiness"];
  usageHistory: ReturnType<typeof startUsageHistory> | undefined;
  /** Product analytics (PostHog `gateway_product`). Enums, counts and booleans only: no ids, content or paths. */
  captureProductEvent: (event: string, properties?: Record<string, string | number | boolean | undefined>) => void;
  /** Read-only provider V3 snapshot (accounts, access sources). Never mutate providers from a module. */
  aiProviders: Pick<AiProviderService, "getSnapshot">;
  /** WS-5's Chat run path, bound to `lifecycle.accountSwitch` by the ws5 module (5.5 mid-task switch). */
  chatAccountSwitch?: Pick<import("../chat/account-switch-binding.js").ChatAccountSwitchBinding, "bind"> | null;
  /** WS-5's tool-free commit message drafts for Source control (Figma 3h.1); null when canonical Chat is off. */
  commitMessageDrafter?: import("../chat/commit-message-draft.js").CommitMessageDrafter | null;
}

/**
 * A typed service one module provides to others, e.g. WS-4 agent approvals for WS-17
 * mobile push actions. The producer defines the token in its own files; a consumer
 * that cannot import it yet may define a token with the same id and shape.
 */
export interface StudioV2Port<T> {
  readonly id: string;
  /** Type-only marker; never set. */
  readonly __type?: T;
}

export function defineStudioV2Port<T>(id: string): StudioV2Port<T> {
  return { id };
}

export interface StudioV2Ports {
  /** Drops every provided port (gateway shutdown). Later get() calls return null. */
  clear(): void;
  /** Throws if another module already provides this port. */
  provide<T>(port: StudioV2Port<T>, value: T): void;
  /** The provided value, or null. Read lazily (at request time), not during start. */
  get<T>(port: StudioV2Port<T>): T | null;
}

export const STUDIO_V2_MAX_PORTS = 64;

function createStudioV2Ports(): StudioV2Ports {
  const values = new Map<string, unknown>();
  return {
    provide(port, value) {
      if (values.has(port.id)) throw new Error(`Studio v2 port already provided: ${port.id}`);
      if (values.size >= STUDIO_V2_MAX_PORTS) throw new Error("Too many Studio v2 ports");
      values.set(port.id, value);
    },
    get<T>(port: StudioV2Port<T>): T | null {
      return values.has(port.id) ? (values.get(port.id) as T) : null;
    },
    clear() {
      values.clear();
    },
  };
}

type StudioV2ModuleServices = Omit<StudioV2StartupContext, "app"> & { ports: StudioV2Ports };

export type StudioV2ModuleContext = StudioV2ModuleServices & { app: Hono };

/** Provided by the composer itself, before any module starts. */
export const PRODUCT_ANALYTICS_PORT = defineStudioV2Port<{
  capture(event: string, properties: Record<string, string | number | boolean>): void;
}>("gateway.productAnalytics");

export interface StudioV2ModuleHandle {
  close?: () => void | Promise<void>;
}

export interface StudioV2Module {
  /** `ws<N>-<area>`, unique. */
  id: string;
  start: (services: StudioV2ModuleServices, app: Hono) => Promise<StudioV2ModuleHandle | void>;
}

/**
 * One line per workstream, in start order. Keep entries additive: a workstream
 * edits only its own line.
 */
export const STUDIO_V2_MODULES: readonly StudioV2Module[] = [
  publicApiStudioModule,
  { id: "ws4-agents", start(ctx, app: Hono) { return startAgentsStudio({ ...ctx, app }); } },
  { id: "ws10-office", start(ctx, app: Hono) { return startOfficeStudio({ ...ctx, app }); } },
  { id: "ws12-discover", start(ctx, app: Hono) { return startDiscoveryStudio({ ...ctx, app }); } },
  { id: "ws16-growth", start(ctx, app: Hono) { return startGrowthStudio({ ...ctx, app }); } },
  { id: "ws6-rabbits", start(ctx, app: Hono) { return startRabbitsStudio({ ...ctx, app }); } },
  { id: "ws17-mobile", start(ctx, app: Hono) { return startMobileStudio({ ...ctx, app }); } },
  { id: "ws7-brain", start(ctx, app: Hono) { return startBrainStudio({ ...ctx, app }); } },
  { id: "ws9-desktop-files", start(ctx, app: Hono) { return startDesktopFilesStudio({ ...ctx, app }); } },
  { id: "ws15-lifecycle", start(ctx, app: Hono) { return startLifecycleStudio({ ...ctx, app }); } },
  { id: "herdr-parity", start(ctx, app: Hono) { return startHerdrParityStudio({ ...ctx, app }); } },
  { id: "ws5-chat-account-switch", start: (ctx, app) => import("../chat/account-switch-studio.js").then((m) => m.startChatAccountSwitchStudio({ ...ctx, app })) },
  { id: "ws14-voice", start(ctx, app: Hono) { return startVoiceStudio({ ...ctx, app }); } },
  { id: "ws1-terminals", start: (ctx, app) => import("../terminal/studio-module.js").then((m) => m.startTerminalsStudio({ ...ctx, app })) },
  { id: "ws18-academy", start: (ctx, app) => import("../academy/studio.js").then((m) => m.startAcademyStudio({ ...ctx, app })) },
  { id: "cloud-compute-import", start: (ctx, app) => import("./compute-import-studio.js").then((m) => m.startComputeImportStudio({ ...ctx, app })) },
  { id: "fid-studio-ports", start(ctx, app: Hono) { return startStudioPortsStudio({ ...ctx, app }); } },
  { id: "fid-studio-source-control", start(ctx, app: Hono) { return startStudioSourceControlStudio({ ...ctx, app }); } },
];

export interface StudioV2Started {
  started: string[];
  failed: string[];
  close: () => Promise<void>;
}

interface RunOptions {
  log: (message: string, moduleId: string, error: unknown) => void;
  startTimeoutMs?: number;
  closeTimeoutMs?: number;
}

export const STUDIO_V2_MODULE_START_TIMEOUT_MS = 30_000;
export const STUDIO_V2_MODULE_CLOSE_TIMEOUT_MS = 10_000;

class StudioV2ModuleTimeoutError extends Error {
  constructor(id: string, ms: number, phase: "start" | "close" = "start") {
    super(`Studio v2 module ${id} did not ${phase} within ${ms} ms`);
    this.name = "StudioV2ModuleTimeoutError";
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function startWithTimeout(module: StudioV2Module, ctx: StudioV2ModuleServices, app: Hono, ms: number, log: RunOptions["log"]) {
  const work = Promise.resolve().then(() => module.start(ctx, app));
  try {
    return await withTimeout(work, ms, () => new StudioV2ModuleTimeoutError(module.id, ms));
  } catch (error: unknown) {
    if (error instanceof StudioV2ModuleTimeoutError) {
      // The start keeps running; close whatever it returns once it settles.
      work.then(
        async (late) => {
          try {
            await late?.close?.();
          } catch (closeError: unknown) {
            log("Studio v2 module failed to close", module.id, closeError);
          }
        },
        (lateError: unknown) => log("Studio v2 module failed to start", module.id, lateError),
      );
    }
    throw error;
  }
}

const ROUTE_METHODS = ["route", "get", "post", "put", "patch", "delete", "all", "use", "on", "options", "mount", "basePath"] as const;

/**
 * The app a module sees. Route registration works only while that module's start is
 * running; after it times out, fails, or startup ends, registering throws, so no route
 * appears after the gateway starts serving.
 */
function sealableApp(app: Hono, moduleId: string): () => void {
  let open = true;
  for (const method of ROUTE_METHODS) {
    const register = app[method];
    Object.defineProperty(app, method, {
      value: (...args: unknown[]) => {
        if (!open) throw new Error(`Studio v2 module ${moduleId} registered a route after startup ended`);
        return Reflect.apply(register, app, args);
      },
    });
  }
  return () => { open = false; };
}

export async function runStudioV2Modules(
  ctx: StudioV2StartupContext,
  modules: readonly StudioV2Module[],
  options: RunOptions,
): Promise<StudioV2Started> {
  const ids = new Set<string>();
  for (const module of modules) {
    if (ids.has(module.id)) throw new Error(`Duplicate Studio v2 module id: ${module.id}`);
    ids.add(module.id);
  }
  const timeoutMs = options.startTimeoutMs ?? STUDIO_V2_MODULE_START_TIMEOUT_MS;
  const { app: gateway, ...services } = ctx;
  const moduleCtx: StudioV2ModuleServices = { ...services, ports: createStudioV2Ports() };
  if (typeof ctx.captureProductEvent === "function") {
    const capture = ctx.captureProductEvent;
    moduleCtx.ports.provide(PRODUCT_ANALYTICS_PORT, { capture: (event, properties) => capture(event, properties) });
  }
  const started: string[] = [];
  const failed: string[] = [];
  const handles: Array<{ id: string; handle: StudioV2ModuleHandle }> = [];
  for (const module of modules) {
    const app = new Hono();
    const seal = sealableApp(app, module.id);
    try {
      const handle = await startWithTimeout(module, moduleCtx, app, timeoutMs, options.log);
      if (handle) handles.push({ id: module.id, handle });
      if (app.routes.length) gateway.route("/", app);
      started.push(module.id);
    } catch (error: unknown) {
      failed.push(module.id);
      options.log("Studio v2 module failed to start", module.id, error);
    } finally {
      seal();
    }
  }
  return {
    started,
    failed,
    async close() {
      const closeMs = options.closeTimeoutMs ?? STUDIO_V2_MODULE_CLOSE_TIMEOUT_MS;
      for (const { id, handle } of [...handles].reverse()) {
        try {
          await withTimeout(Promise.resolve().then(() => handle.close?.()), closeMs,
            () => new StudioV2ModuleTimeoutError(id, closeMs, "close"));
        } catch (error: unknown) {
          options.log("Studio v2 module failed to close", id, error);
        }
      }
      handles.length = 0;
      moduleCtx.ports.clear();
    },
  };
}

export function startStudioV2(ctx: StudioV2StartupContext, log: RunOptions["log"]): Promise<StudioV2Started> {
  return runStudioV2Modules(ctx, STUDIO_V2_MODULES, { log });
}
