/**
 * Starts the blackboard domain (spec 2797 → Integration wiring → Startup).
 * `server.ts` calls this once. Every fallible step runs before any route is
 * mounted, so a half-started module never leaves live routes. Shutdown stops
 * timers and drains subscribers; the shared owner pool is never closed here.
 */
import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import type { Kysely } from "kysely";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { composeSystemPrompt, loadBlackboardSkill, scaffoldOwnerBlock } from "@matrix-os/kernel";
import { BuildOrchestrator } from "../app-runtime/build-orchestrator.js";
import { invalidateManifestCache } from "../app-runtime/manifest-loader.js";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import type { FundedAiFundingSummaryReader } from "../funded-ai-funding-summary-client.js";
import { isDelegatedRunPrincipal, type RequestPrincipal } from "../request-principal.js";
import { ComposeService, type ComposeRunner } from "./compose.js";
import { createComposeRoutes } from "./compose-routes.js";
import { createComposeRunner } from "./compose-runner.js";
import type { ComposeOwnAi } from "./compose-own-ai.js";
import { createSourceSampler, samplingPermissions } from "./compose-sources.js";
import { ComposeTurnStore } from "./compose-store.js";
import { createBlackboardGate } from "./flag.js";
import { LiveSources } from "./live.js";
import { createBlackboardOps, type BlackboardOpsDeps } from "./ops/index.js";
import { ViewGrantStore } from "./ops/grants.js";
import { ViewPermissions } from "./ops/permissions.js";
import { BlackboardMirror } from "./mirror.js";
import { BlackboardRepository } from "./repository.js";
import { createBlackboardRoutes } from "./routes.js";
import { BlackboardService } from "./service.js";
import { createSourceResolver, SourceCache } from "./sources.js";
import { BlackboardSubscriptionHub } from "./subscriptions.js";
import { createBlockCatalog, viewValidator } from "./validate.js";
import { createActionRoutes } from "./action-routes.js";
import { createOwnerBlockRoutes } from "./owner-block-routes.js";
import { OwnerBlockStore } from "./owner-block-store.js";
import { orchestratorBuilder, OwnerBlocks, type OwnerBlockBuilder } from "./owner-blocks.js";
import { createStarterRoutes } from "./starter-routes.js";
import { StarterLibrary } from "./starters.js";
import { BuiltinViewLibrary } from "./builtins.js";
import { SuggestedAppLibrary } from "./suggested.js";
import { TrustBroker } from "./trust.js";
import { BlockForks } from "./forks.js";
import { ForkStore } from "./fork-store.js";
import { createForkRoutes } from "./fork-routes.js";
import { DesignCritic, type CriticScorer, type ViewScreenshotter } from "./critic.js";
import { createFundedCriticScorer } from "./critic-scorer.js";
import { PublishService } from "./publish.js";
import { createPublishRoutes } from "./publish-routes.js";
import { createPublishTables, PostgresGalleryStore, PublicationStore, type GalleryStore, type PageHost } from "./publish-store.js";

const PURGE_EVERY_MS = 24 * 60 * 60_000;
const MIRROR_RETRY_EVERY_MS = 5 * 60_000;
const CACHE_SWEEP_EVERY_MS = 60_000;
const COMPOSE_SWEEP_EVERY_MS = 60_000;
const TRUST_SWEEP_EVERY_MS = 60_000;
const BLOCK_SWEEP_EVERY_MS = 24 * 60 * 60_000;
const PAGE_REFRESH_EVERY_MS = 5 * 60_000;

interface StartupLog {
  warn(message: string, detail?: Record<string, string>): void;
  error(message: string, detail?: Record<string, string>): void;
}

export interface BlackboardStartupOptions {
  app: Hono;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  /** The owner Postgres handle. Shared: this module never destroys it. */
  kysely: Kysely<any> | null;
  homePath: string;
  /** The machine owner, whose space is mirrored to home/shell. */
  ownerId: string | undefined;
  getUserId: (c: Context) => string;
  /** The caller's principal; sources and live sources run their operations as it. */
  getPrincipal?: (c: Context) => RequestPrincipal;
  /** Backing modules of the App OS operations views use. Each is optional. */
  ops?: Omit<BlackboardOpsDeps, "permissions" | "views" | "machineOwners" | "log">;
  /** Owners of this machine: only they reach operations over its data. */
  machineOwners?: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  /** Compose turns (B3). Without a provider snapshot reader, compose routes answer 503. */
  compose?: {
    providers?: { getSnapshot(options?: { signal?: AbortSignal }): Promise<AiProviderSnapshotV3> };
    fundedCredentialProvider?: MatrixFundedCredentialProvider;
    fundedAdmission?: FundedAdmissionQueue;
    fundingSummary?: FundedAiFundingSummaryReader;
    /** The owner's own subscriptions without tools (the Codex login), through App AI: single-shot turns. */
    ownAi?: ComposeOwnAi;
    /** Replaces the model runner (tests and the integration lane). */
    run?: ComposeRunner;
    /** Replaces the critic's model call (tests). By default it runs on the funded relay when one is configured. */
    criticScorer?: CriticScorer;
    /** A headless browser for the critic's screenshot. None ships with the gateway, so the critic reads static HTML. */
    screenshotter?: ViewScreenshotter;
  };
  /** Replaces the owner-made block build pipeline (tests). */
  blockBuilder?: OwnerBlockBuilder;
  /**
   * Publishing (E3). `pages` is the matrix.page host; without one, page
   * publishing answers 503. `gallery` defaults to this machine's gallery in
   * owner Postgres.
   */
  publishing?: { pages?: PageHost & { url(id: string): string }; gallery?: GalleryStore };
  log?: StartupLog;
}

export interface BlackboardHandle {
  close(): Promise<void>;
}

const consoleLog: StartupLog = {
  warn: (message, detail) => console.warn(message, detail ?? ""),
  error: (message, detail) => console.error(message, detail ?? ""),
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export async function startBlackboard(options: BlackboardStartupOptions): Promise<BlackboardHandle | null> {
  const log = options.log ?? consoleLog;
  if (!options.kysely) {
    log.warn("[blackboard] no owner database; blackboard routes are not mounted");
    return null;
  }

  // 1-2. Storage.
  const catalog = createBlockCatalog();
  const repository = new BlackboardRepository(options.kysely, { validate: viewValidator(catalog) });
  const turnStore = new ComposeTurnStore(repository.kysely);
  const blockStore = new OwnerBlockStore(repository.kysely);
  const forkStore = new ForkStore(repository.kysely);
  try {
    await repository.bootstrap();
    await blockStore.bootstrap();
    await forkStore.bootstrap();
    await createPublishTables(repository.kysely);
    // 3. Turns a previous process left running end as failed.
    const orphans = await turnStore.failOrphans();
    if (orphans > 0) log.warn("[blackboard] marked interrupted compose turns failed", { count: String(orphans) });
  } catch (error) {
    log.error("[blackboard] storage failed to start; blackboard routes are not mounted", { error: errorName(error) });
    return null;
  }

  // 4. Gate, hub, mirror, service.
  const gate = createBlackboardGate({ env: options.env, fetch: options.fetch });
  let live: LiveSources | null = null;
  const hub = new BlackboardSubscriptionHub({
    onView(event) {
      if (!live) return;
      if (event.type === "released") return live.release(event.ownerId, event.viewId);
      if (!event.principal) return;
      live.attach(event.ownerId, event.viewId, event.principal)
        .catch((error: unknown) => log.warn("[blackboard] live sources failed", { error: errorName(error) }));
    },
  });
  const mirror = options.ownerId ? new BlackboardMirror({ homePath: options.homePath, repository, log }) : null;
  if (mirror && options.ownerId) {
    try {
      const imported = await mirror.importIfEmpty(options.ownerId);
      if (imported > 0) log.warn("[blackboard] imported views from home/shell", { count: String(imported) });
    } catch (error) {
      log.error("[blackboard] home/shell import failed; continuing with Postgres", { error: errorName(error) });
    }
  }
  const service = new BlackboardService({ repository, catalog, hub, mirror, mirrorOwnerId: options.ownerId ?? null, log });

  // Owner-made blocks (rung 3): built with the app build pipeline, one build per owner.
  const ownerBlocks = new OwnerBlocks({
    homePath: options.homePath, store: blockStore, scaffold: scaffoldOwnerBlock, log,
    builder: options.blockBuilder ?? orchestratorBuilder(new BuildOrchestrator({ concurrency: 1 })),
    onChanged(ownerId) {
      invalidateManifestCache();
      hub.broadcastOwner(ownerId, { type: "blocks.changed" });
    },
  });

  // Forks of built-in blocks (rung 4): the kernel's blocks_create goes through them.
  const forks = new BlockForks({ service, catalog, blocks: ownerBlocks, store: forkStore, homePath: options.homePath, log });

  // 6. App OS operations, source resolution and live sources.
  const permissions = new ViewPermissions({
    views: repository, grants: new ViewGrantStore(repository.kysely),
    blockScopes: async (ownerId) => new Map((await ownerBlocks.list(ownerId)).map((block) => [block.type, block.manifest.scopes])),
  });
  const ops = createBlackboardOps({
    ...options.ops, permissions, views: service, log,
    ...(options.machineOwners ? { machineOwners: options.machineOwners } : {}),
  });
  // Trust prompts for risky scopes: answers arrive on the owner's own socket.
  const trust = new TrustBroker({ permissions, broadcast: (ownerId, frame) => hub.broadcastOwner(ownerId, frame), log });
  hub.listenTrustAnswers(({ ownerId, id, answer }) => {
    trust.answer(ownerId, id, answer).catch((error: unknown) => log.warn("[blackboard] trust answer failed", { error: errorName(error) }));
  });
  const cache = new SourceCache();
  const resolver = createSourceResolver({ ops, cache, log });
  const publish = new PublishService({
    repository, service, catalog, resolver, trust, log, homePath: options.homePath, blocks: ownerBlocks,
    store: new PublicationStore(repository.kysely),
    gallery: options.publishing?.gallery ?? new PostgresGalleryStore(repository.kysely),
    pages: options.publishing?.pages ?? null,
    notify: (ownerId, frame) => hub.broadcastOwner(ownerId, frame),
  });
  live = new LiveSources({ ops, views: repository, resolver, log, broadcast: (ownerId, viewId, frame) => hub.broadcastView(ownerId, viewId, frame) });
  const liveSources = live;
  service.onViewSaved = (ownerId, viewId) => {
    liveSources.restart(ownerId, viewId).catch((error: unknown) => log.warn("[blackboard] live sources restart failed", { error: errorName(error) }));
  };

  // 6. Compose turns: the kernel tool factory gets these dependencies per turn, resolved now.
  const composeOptions = options.compose;
  const fundedProvider = composeOptions?.fundedCredentialProvider;
  // The `matrix-blackboard` skill joins every compose turn's system prompt; without the file, turns run on the instructions alone.
  const system = composeOptions?.providers ? composeSystemPrompt(await loadBlackboardSkill()) : undefined;
  const criticScorer = composeOptions?.criticScorer ?? (fundedProvider
    ? createFundedCriticScorer({ provider: fundedProvider, ...(composeOptions?.fundedAdmission ? { admission: composeOptions.fundedAdmission } : {}) })
    : null);
  const critic = criticScorer
    ? new DesignCritic({ catalog, scorer: criticScorer, log, ...(composeOptions?.screenshotter ? { screenshotter: composeOptions.screenshotter } : {}) })
    : null;
  const compose = composeOptions?.providers ? new ComposeService({
    repository, service, hub, catalog, store: turnStore, providers: composeOptions.providers, log,
    ownerBlocks: { list: (ownerId) => ownerBlocks.list(ownerId), create: (ownerId, input) => forks.createBlock(ownerId, input) },
    ...(critic ? { critic } : {}),
    ...(system ? { system } : {}),
    ...(fundedProvider && composeOptions.fundingSummary ? { funded: { summary: composeOptions.fundingSummary } } : {}),
    ...(composeOptions.ownAi ? { ownAi: composeOptions.ownAi } : {}),
    sampleSources: createSourceSampler(createBlackboardOps({
      ...options.ops, permissions: samplingPermissions, views: service, log,
      ...(options.machineOwners ? { machineOwners: options.machineOwners } : {}),
    })),
    run: composeOptions.run ?? createComposeRunner({
      homePath: options.homePath, env: options.env as NodeJS.ProcessEnv,
      ...(fundedProvider ? { funded: { provider: fundedProvider, ...(composeOptions.fundedAdmission ? { admission: composeOptions.fundedAdmission } : {}) } } : {}),
      ...(composeOptions.ownAi ? { ownAi: composeOptions.ownAi } : {}),
    }),
  }) : null;

  // 5. Timers: purge old soft-deleted views daily; retry a lagging mirror.
  const timers: Array<ReturnType<typeof setInterval>> = [];
  timers.push(setInterval(() => {
    repository.purgeDeletedViews().catch((error: unknown) => log.error("[blackboard] purge failed", { error: errorName(error) }));
  }, PURGE_EVERY_MS));
  if (mirror && options.ownerId) {
    const ownerId = options.ownerId;
    timers.push(setInterval(() => {
      if (!mirror.pending()) return;
      mirror.sync(ownerId).catch((error: unknown) => log.error("[blackboard] mirror retry failed", { error: errorName(error) }));
    }, MIRROR_RETRY_EVERY_MS));
  }
  timers.push(setInterval(() => cache.sweep(), CACHE_SWEEP_EVERY_MS));
  timers.push(setInterval(() => {
    trust.sweep();
    publish.tokens.sweep();
  }, TRUST_SWEEP_EVERY_MS));
  // 5. The matrix.page refresh scheduler: pages refresh at most hourly, checked every five minutes.
  timers.push(setInterval(() => {
    publish.refreshDue().catch((error: unknown) => log.error("[blackboard] page refresh failed", { error: errorName(error) }));
  }, PAGE_REFRESH_EVERY_MS));
  timers.push(setInterval(() => {
    ownerBlocks.sweep().catch((error: unknown) => log.error("[blackboard] owner-made block sweep failed", { error: errorName(error) }));
  }, BLOCK_SWEEP_EVERY_MS));
  if (compose) timers.push(setInterval(() => compose.sweep(), COMPOSE_SWEEP_EVERY_MS));
  for (const timer of timers) timer.unref?.();

  // 7. Routes last.
  options.app.route("/api/blackboard", createComposeRoutes({
    compose, gate, getUserId: options.getUserId, isComposeCaller: (c) => !isDelegatedRunPrincipal(c),
    ...(options.getPrincipal ? { getPrincipal: options.getPrincipal } : {}),
  }));
  options.app.route("/api/blackboard", createActionRoutes({
    service, ops, trust, gate, getUserId: options.getUserId,
    ...(options.getPrincipal ? { getPrincipal: options.getPrincipal } : {}),
  }));
  options.app.route("/api/blackboard", createPublishRoutes({
    publish, gate, getUserId: options.getUserId,
    ...(options.getPrincipal ? { getPrincipal: options.getPrincipal } : {}),
  }));
  options.app.route("/api/blackboard", createOwnerBlockRoutes({ blocks: ownerBlocks, trust, gate, getUserId: options.getUserId }));
  options.app.route("/api/blackboard", createStarterRoutes({
    service, starters: new StarterLibrary({ homePath: options.homePath }), builtins: new BuiltinViewLibrary({ homePath: options.homePath }),
    suggested: new SuggestedAppLibrary({ homePath: options.homePath }),
    gate, getUserId: options.getUserId, log,
  }));
  options.app.route("/api/blackboard", createForkRoutes({ forks, gate, getUserId: options.getUserId }));
  options.app.route("/api/blackboard", createBlackboardRoutes({
    service, gate, getUserId: options.getUserId, data: resolver,
    ...(options.getPrincipal ? { getPrincipal: options.getPrincipal } : {}),
  }));
  options.app.get("/ws/blackboard", options.upgradeWebSocket((c) => {
    const connectionId = `bb_${randomBytes(12).toString("hex")}`;
    let ownerId: string | null = null;
    let principal: RequestPrincipal | undefined;
    try {
      ownerId = options.getUserId(c);
      principal = options.getPrincipal?.(c);
    } catch (error) {
      log.warn("[blackboard/ws] upgrade without an owner", { error: errorName(error) });
    }
    return {
      async onOpen(_event, ws) {
        const refuse = () => {
          try {
            ws.send(JSON.stringify({ type: "error", error: "Realtime request failed" }));
          } finally {
            ws.close();
          }
        };
        try {
          if (!ownerId || !(await gate.isEnabled())) return refuse();
          hub.connect({ connectionId, ownerId, ...(principal ? { principal } : {}), send: (message) => ws.send(message) });
          ws.send(JSON.stringify({ type: "ready" }));
          // Prompts asked before this shell connected.
          for (const frame of trust.frames(ownerId)) ws.send(frame);
        } catch (error) {
          log.warn("[blackboard/ws] connection refused", { error: errorName(error) });
          refuse();
        }
      },
      onMessage(event) {
        hub.receive(connectionId, typeof event.data === "string" ? event.data : "");
      },
      onClose() {
        hub.disconnect(connectionId);
      },
    };
  }));

  return {
    async close() {
      compose?.close();
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
      live?.close();
      cache.clear();
      trust.close();
      publish.tokens.clear();
      hub.close();
    },
  };
}
