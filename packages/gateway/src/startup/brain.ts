import { hostname } from "node:os";
import { Hono } from "hono";
import { PRODUCT_ANALYTICS_PORT, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { safeBrainAnalytics } from "../brain/analytics.js";
import { BRAIN_CAPTURE_PORT, BRAIN_DAILY_PORT, BRAIN_ENTITIES_PORT, BRAIN_FILE_MOVES_PORT, BRAIN_SEARCH_PORT, DESKTOP_PLACE_NEW_PORT, FEATURE_GATE_PORT, type BrainDailyPort, type BrainEntitiesPort } from "../brain/ports.js";
import { BrainDateSchema } from "@matrix-os/contracts/brain";
import { createKernelBrainAnswer } from "../brain/ask/kernel-answer.js";
import type { Kysely } from "kysely";
import type { BrainDatabase } from "../brain/database.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { createBrainFileMoves, type BrainFileMovesPort } from "../brain/file-moves.js";
import { BrainSourcePurgeService } from "../brain/sources/purge-service.js";
import { BrainEventBus } from "../brain/events.js";
import { createBrainFeatureGate, isBrainIngestKilled, type BrainFeatureGate } from "../brain/flags.js";
import { bootstrapBrainDatabase } from "../brain/migrations.js";
import { createBrainRoutes, type BrainRuntime } from "../brain/vault-routes.js";
import { VaultService } from "../brain/vault-service.js";
import { VaultIndex } from "../brain/indexer/vault-index.js";
import { indexFromDisk, reconcileVault } from "../brain/indexer/reconcile.js";
import { VaultWatcher, type VaultWatchMode } from "../brain/indexer/watcher.js";
import { BrainSearchService } from "../brain/search/service.js";
import { BrainAppSources } from "../brain/search/app-sources.js";
import { BrainLinksService } from "../brain/links-service.js";
import { BrainGraphService } from "../brain/graph-service.js";
import { vaultRoot } from "../brain/path-policy.js";
import { BrainCaptureService, type BrainCapturePort } from "../brain/capture-service.js";
import { BrainSettingsService } from "../brain/settings-service.js";
import { BrainOnboardingService } from "../brain/onboarding/session-repository.js";
import { BrainSuggestionService, isOwnerAppInstalled, type BrainAppPlacer } from "../brain/onboarding/suggestions.js";
import { HerVoiceBridge, type HerVoicePorts } from "../brain/onboarding/her-voice.js";
import { VOICE_INTERVIEW_PORT } from "../voice/live/studio.js";
import { BrainDailyService } from "../brain/daily-service.js";
import { BrainEntityRepository } from "../brain/entities/repository.js";
import { BrainAskService, type BrainAnswerPort } from "../brain/ask/service.js";
import { createBrainSearchPort, type BrainSearchPort } from "../brain/search-port.js";

export const BRAIN_TEMP_SWEEP_INTERVAL_MS = 10 * 60_000;

/** Paths with index work queued at once; beyond it the watcher rescans instead. */
export const MAX_INDEX_QUEUE = 2_000;

export interface StartBrainOptions {
  app: Hono;
  homePath: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the owner pool is shared across many schemas
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  flags?: BrainFeatureGate;
  /** The model behind Ask; null means Ask answers `no_route` and search still works. */
  answer?: BrainAnswerPort | null;
  /** WS-14's interview ports, read lazily (voice starts after Brain); absent means typed-only Her. */
  voicePorts?: () => HerVoicePorts | null;
  /** Tests and perf lanes may start without the vault watcher (default on). */
  watchVault?: boolean;
  /** WS-9 desktop.icons.placeNew, read when an app is accepted; null leaves it in the launcher only. */
  appPlacer?: () => BrainAppPlacer | null;
  /** The composer's gateway.productAnalytics capture, read per event; null sends nothing. */
  analytics?: () => ((event: string, props: Record<string, string | number | boolean>) => void) | null;
}

export interface BrainHandle {
  /** BrainCapturePort for WS-13 (Telegram/WhatsApp) and Chat; null while Brain is unavailable. */
  capturePort: BrainCapturePort | null;
  fileMovesPort: BrainFileMovesPort | null;
  /** BrainSearchPort for WS-5 Chat and kernel memory_search; null while the index is unavailable. */
  searchPort: BrainSearchPort | null;
  /** brain.daily / brain.entities for WS-6 routines; null while Brain is unavailable. */
  dailyPort: BrainDailyPort | null;
  entitiesPort: BrainEntitiesPort | null;
  runtime: BrainRuntime | null;
  /** Resolves once queued watcher work has been indexed (tests). */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Starts Brain and mounts `/api/brain`. A failure in any step logs the cause and leaves the routes
 * answering 503 `unavailable`; it never blocks gateway start. Shutdown drains event subscribers;
 * the gateway's pool owner closes the database afterwards.
 */
export async function startBrain(options: StartBrainOptions): Promise<BrainHandle> {
  const env = options.env ?? process.env;
  const flags = options.flags ?? createBrainFeatureGate(env);
  const computerName = () => env.MATRIX_COMPUTER_NAME ?? env.MATRIX_HANDLE ?? hostname();
  let runtime: BrainRuntime | null = null;
  let fileMovesPort: BrainFileMovesPort | null = null;
  let watcher: VaultWatcher | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;
  try {
    if (!options.db) throw new Error("owner database is not configured");
    const db = options.db as Kysely<BrainDatabase>;
    const analytics = safeBrainAnalytics(options.analytics ?? (() => null));
    await bootstrapBrainDatabase(db, { timeoutMs: 10_000 });
    const events = new BrainEventBus({ db });
    const ownerId = options.ownerIds[0];
    const moves = ownerId ? createBrainFileMoves(db, ownerId, options.homePath) : null;
    if (moves && ownerId) {
      fileMovesPort = moves;
      await withOwnerFileMutation(options.homePath, () => moves.recover(ownerId));
    }
    const vault = new VaultService({
      homePath: options.homePath,
      prepareMove: moves && ownerId ? (move, heldLocks) => moves.prepare(ownerId, [move], heldLocks) : undefined,
      recoverMovePaths: moves && ownerId ? paths => moves.recoverPaths(ownerId, paths) : undefined,
      onChange: (change) => {
        if (!ownerId) return;
        void events.append(ownerId, { type: "brain.note.changed", payload: change }).catch((error: unknown) => {
          console.warn("[brain] note event failed:", error instanceof Error ? error.name : typeof error);
        });
      },
    });
    const swept = await vault.sweepTemps();
    if (swept > 0) console.info(`[brain] removed ${swept} stray note temp files`);
    // Then every 10 min, single-flight, so a temp left just before a restart is still removed (P-1).
    let sweeping = false;
    sweepTimer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      void vault.sweepTemps()
        .catch((error: unknown) => console.warn("[brain] temp sweep failed:", error instanceof Error ? error.name : typeof error))
        .finally(() => { sweeping = false; });
    }, BRAIN_TEMP_SWEEP_INTERVAL_MS);
    sweepTimer.unref();
    const captures = new BrainCaptureService({ db, vault, analytics });
    const settings = ownerId ? new BrainSettingsService(db, ownerId) : null;
    // Paused or ingest-killed: nothing new is learned; resume rescans, so nothing is missed either.
    const stopLearning = () => isBrainIngestKilled(env) || Boolean(settings?.isPausedCached());
    if (settings) {
      await settings.get();
      // Pause events carry the committed row and are appended in commit order (one chain).
      let pauseEvents: Promise<unknown> = Promise.resolve();
      settings.onChange(async (committed) => {
        pauseEvents = pauseEvents.then(() => events.append(ownerId!, { type: "brain.paused", payload: { paused: committed.paused, revision: committed.revision } }))
          .catch((error: unknown) => console.warn("[brain] pause event failed:", error instanceof Error ? error.name : typeof error));
        if (!committed.paused) { watcher?.requestRescan(); return; }
        // Indexing checks the pause before every file; wait for the in-flight batch to notice.
        await watcher?.idle();
      });
    }
    const sources = ownerId && moves ? new BrainSourcePurgeService({
      db, ownerId, vault,
      recoverFileMoves: sourceId => withOwnerFileMutation(options.homePath, () => moves.recover(ownerId, sourceId)),
    }) : null;
    runtime = { vault, sources, events, index: null, capture: { captures, daily: new BrainDailyService(vault, captures), vault }, settings, answer: options.answer ?? null,
      onboarding: null, entities: ownerId ? new BrainEntityRepository(db, vault, (owner, change) => events.append(owner, { type: "brain.entity.changed", payload: change })) : null };
    const sessions = new BrainOnboardingService(db, options.answer ?? null, undefined, analytics);
    runtime.onboarding = {
      sessions, suggestions: new BrainSuggestionService(db, options.appPlacer ?? (() => null), undefined, (app) => isOwnerAppInstalled(options.homePath, app)),
      voice: options.voicePorts ? new HerVoiceBridge(options.voicePorts, sessions, options.ownerIds) : null,
    };
    if (ownerId) {
      try {
        const index = new VaultIndex(db, ownerId);
        // Index work is ordered per path (save hooks and watcher share one queue) and always re-reads
        // the file, so a delayed hook can never publish an older snapshot over a newer one.
        const indexing = new Map<string, Promise<void>>();
        const indexPath = (path: string): Promise<void> => {
          // Bounded: past the cap the path is left to a rescan (which re-reads every file) rather than queued.
          if (!indexing.has(path) && indexing.size >= MAX_INDEX_QUEUE) {
            watcher?.requestRescan();
            return Promise.resolve();
          }
          const next = (indexing.get(path) ?? Promise.resolve())
            .then(async () => { await indexFromDisk(options.homePath, index, path, () => !stopLearning()); })
            .catch((error: unknown) => console.warn("[brain] index update failed:", error instanceof Error ? error.name : typeof error));
          indexing.set(path, next);
          void next.finally(() => { if (indexing.get(path) === next) indexing.delete(path); });
          return next;
        };
        let mode: VaultWatchMode | "off" = "off";
        let limitReached = false;
        const reconcile = async () => {
          if (stopLearning()) return;
          const result = await reconcileVault(options.homePath, vault, index, stopLearning);
          if (!result.stopped) limitReached = result.truncated;
        };
        // The watcher starts with the vault (at boot, or on the first save); its ready event reconciles.
        const ensureWatcher = () => {
          if (watcher || options.watchVault === false) return;
          watcher = new VaultWatcher({
            root: vaultRoot(options.homePath),
            onPaths: async (paths) => {
              // Paused: nothing new is learned; resume rescans, so nothing is missed either.
              for (const path of paths) {
                if (stopLearning()) return;
                await indexPath(path);
              }
            },
            onRescan: reconcile,
            onModeChange: (next) => { mode = next; },
          });
          watcher.start();
        };
        // Save hooks honour the ingest kill switch too, and never start the watcher while it is on.
        vault.setHooks({
          afterWrite: async (path) => {
            if (stopLearning()) return;
            await indexPath(path);
            ensureWatcher();
          },
          afterRemove: async (path) => {
            if (isBrainIngestKilled(env)) return;
            await indexPath(path);
          },
        });
        if (await vault.isInitialized()) ensureWatcher();
        let indexedCount = 0;
        const apps = new BrainAppSources(db, options.homePath, computerName);
        const search = new BrainSearchService({ db, index, computerName, apps });
        runtime.index = {
          search,
          graph: new BrainGraphService(db, index),
          ask: new BrainAskService({ db, index, answer: options.answer ?? null, apps, analytics }),
          links: new BrainLinksService({ db, vault, index }),
          state: () => {
            void index.liveCount().then((count) => { indexedCount = count; }, (error: unknown) => {
              console.warn("[brain] index count failed:", error instanceof Error ? error.name : typeof error);
            });
            return { mode, indexed: indexedCount, limitReached };
          },
        };
      } catch (error: unknown) {
        console.warn("[brain] index startup failed; search answers unavailable:", error instanceof Error ? error.message : typeof error);
      }
    }
  } catch (error: unknown) {
    console.warn("[brain] startup failed; Brain routes answer unavailable:", error instanceof Error ? error.message : typeof error);
  }
  const started = runtime;
  started?.sources?.start();
  options.app.route("/api/brain", createBrainRoutes({
    runtime: () => started, flags, ownerIds: options.ownerIds,
    computerName,
  }));
  return {
    runtime: started,
    fileMovesPort,
    capturePort: started?.capture.captures ?? null,
    searchPort: started?.index ? createBrainSearchPort(started.index.search) : null,
    dailyPort: started ? { get: (ownerId, localDate) => started.capture.daily.get(ownerId, BrainDateSchema.parse(localDate)) } : null,
    entitiesPort: started?.entities ? { list: (ownerId, filter) => started.entities!.list(ownerId, filter) } : null,
    idle: async () => { await watcher?.idle(); },
    async close() {
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      started?.onboarding?.voice?.close();
      await started?.sources?.close();
      started?.events.close();
      await watcher?.close();
    },
  };
}

/**
 * WS-7's Studio v2 module (program D18): mounts `/api/brain` from the shared startup context and
 * answers Ask on the owner's kernel AI access. One line in STUDIO_V2_MODULES; closes in reverse order.
 */
export async function startBrainStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  // Composer contract: every fallible step first, routes mounted last (Hono cannot unmount).
  const routes = new Hono();
  // D25: WS-2's gate when present (read lazily, per request); the MATRIX_FLAGS mirror only without it.
  const fallback = createBrainFeatureGate(ctx.env);
  const flags: BrainFeatureGate = {
    isEnabled: async (flag) => {
      const gate = ctx.ports.get(FEATURE_GATE_PORT);
      return gate ? gate.isEnabled(flag) : fallback.isEnabled(flag);
    },
  };
  const brain = await startBrain({
    app: routes, homePath: ctx.homePath, db: ctx.kysely, ownerIds: ctx.ownerIds, env: ctx.env, flags,
    answer: createKernelBrainAnswer({ homePath: ctx.homePath, fundedProvider: ctx.fundedCredentialProvider, env: ctx.env as NodeJS.ProcessEnv }),
    appPlacer: () => ctx.ports.get(DESKTOP_PLACE_NEW_PORT),
    analytics: () => {
      const port = ctx.ports.get(PRODUCT_ANALYTICS_PORT);
      return port ? (event, props) => port.capture(event, props) : null;
    },
    voicePorts: () => ctx.ports.get(VOICE_INTERVIEW_PORT),
  });
  try {
    ctx.botServices?.onBrainPurgeHandler?.((command, signal) => {
      if (!brain.runtime?.sources) return Promise.reject(new Error("Brain source purge is unavailable"));
      return brain.runtime.sources.purgeDelivery(command, signal);
    });
    if (brain.fileMovesPort) ctx.ports.provide(BRAIN_FILE_MOVES_PORT, brain.fileMovesPort);
    if (brain.capturePort) ctx.ports.provide(BRAIN_CAPTURE_PORT, brain.capturePort);
    if (brain.searchPort) ctx.ports.provide(BRAIN_SEARCH_PORT, brain.searchPort);
    if (brain.dailyPort) ctx.ports.provide(BRAIN_DAILY_PORT, brain.dailyPort);
    if (brain.entitiesPort) ctx.ports.provide(BRAIN_ENTITIES_PORT, brain.entitiesPort);
  } catch (error: unknown) {
    await brain.close();
    throw error;
  }
  ctx.app.route("/", routes);
  return { close: () => brain.close() };
}
