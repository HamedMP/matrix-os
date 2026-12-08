import { Hono } from "hono";
import { PRODUCT_ANALYTICS_PORT, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { safeBrainAnalytics } from "../brain/analytics.js";
import { BRAIN_CAPTURE_PORT, BRAIN_DAILY_PORT, BRAIN_ENTITIES_PORT, BRAIN_FILE_MOVES_PORT, BRAIN_SEARCH_PORT, DESKTOP_PLACE_NEW_PORT, FEATURE_GATE_PORT, type BrainDailyPort, type BrainEntitiesPort } from "../brain/ports.js";
import { BrainDateSchema } from "@matrix-os/contracts/brain";
import { BRAIN_ONBOARDING_BUILT_IN_AI_ID, createKernelBrainAnswer } from "../brain/ask/kernel-answer.js";
import type { Kysely } from "kysely";
import type { BrainDatabase } from "../brain/database.js";
import { FREE_ONBOARDING_ALLOWANCE, FREE_ONBOARDING_ALLOWANCE_PORT, type BrainPorts } from "../brain/ports.js";
import { BrainSourcesService } from "../brain/sources/service.js";
import type { BrainGoogleAskPolicy } from "../brain/ask/google-policy.js";
import type { BrainGoogleSourcesPort } from "../brain/sources/google.js";
import { BrainEventBus } from "../brain/events.js";
import { createBrainFileMoves, type BrainFileMovesPort } from "../brain/file-moves.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { createBrainFeatureGate, isBrainIngestKilled, type BrainFeatureGate } from "../brain/flags.js";
import { bootstrapBrainDatabase } from "../brain/migrations.js";
import { createBrainRoutes, type BrainRuntime } from "../brain/vault-routes.js";
import { VaultService } from "../brain/vault-service.js";
import { VaultIndex } from "../brain/indexer/vault-index.js";
import { indexFromDisk, reconcileVault, type IndexFromDiskResult } from "../brain/indexer/reconcile.js";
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
export const BRAIN_VAULT_POLL_MS = 5_000;

export interface StartBrainOptions {
  app: Hono;
  homePath: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the owner pool is shared across many schemas
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  flags?: BrainFeatureGate;
  ports?: BrainPorts;
  googleSources?: BrainGoogleSourcesPort;
  revokeGoogleSource?: BrainGoogleSourcesPort["revoke"];
  googleAskPolicy?: BrainGoogleAskPolicy;
  sourceNow?: () => Date;
  /** The model behind Ask; null means Ask answers `no_route` and search still works. */
  answer?: BrainAnswerPort | null;
  onboardingAnswer?: BrainAnswerPort | null;
  /** WS-14's interview ports, read lazily (voice starts after Brain); absent means typed-only Her. */
  voicePorts?: () => HerVoicePorts | null;
  /** Tests and perf lanes may start without the vault watcher (default on). */
  watchVault?: boolean;
  /** WS-9 desktop.icons.placeNew, read when an app is accepted; null leaves it in the launcher only. */
  appPlacer?: () => BrainAppPlacer | null;
  /** The composer's gateway.productAnalytics capture, read per event; null sends nothing. */
  analytics?: () => ((event: string, props: Record<string, string | number | boolean>) => void) | null;
  /** How often to look for a vault created after boot and for the flag turning on (default 5 s). */
  vaultPollMs?: number;
  /** Tests lower the index file cap (default 50,000). */
  maxIndexedNotes?: number;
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
  const computerName = () => env.MATRIX_COMPUTER_NAME?.trim()
    || ((env.MATRIX_RUNTIME_SLOT ?? "primary") === "primary" ? "Main computer" : "This computer");
  let runtime: BrainRuntime | null = null;
  let fileMovesPort: BrainFileMovesPort | null = null;
  let watcher: VaultWatcher | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;
  let gateTimer: NodeJS.Timeout | null = null;
  let closed = false;
  /** Asks for a full reconcile; set once the index is up. */
  let rescan: () => void = () => undefined;
  /** Resolves once the index writes queued right now have finished; set once the index is up. */
  let indexWritesSettled: () => Promise<void> = async () => undefined;
  /** Reconciles that run without a watcher; awaited by `idle` and `close`. */
  let background: Promise<void> = Promise.resolve();
  /** The bus as soon as it exists: a later startup step can fail before the runtime owns it. */
  let startedEvents: BrainEventBus | null = null;
  try {
    if (!options.db) throw new Error("owner database is not configured");
    const db = options.db as Kysely<BrainDatabase>;
    const analytics = safeBrainAnalytics(options.analytics ?? (() => null));
    await bootstrapBrainDatabase(db, { timeoutMs: 10_000 });
    const events = new BrainEventBus({ db });
    startedEvents = events;
    const ownerId = options.ownerIds[0];
    const moves = ownerId ? createBrainFileMoves(db, ownerId, options.homePath) : null;
    fileMovesPort = moves;
    if (moves && ownerId) {
      await withOwnerFileMutation(options.homePath, () => moves.recover(ownerId));
    }
    const vault = new VaultService({
      homePath: options.homePath,
      prepareMove: moves && ownerId ? (move, heldLocks) => moves.prepare(ownerId, [move], heldLocks) : undefined,
      recoverMovePaths: moves && ownerId ? (paths) => moves.recoverPaths(ownerId, paths) : undefined,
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
    const captures = new BrainCaptureService({ db, vault, analytics, events });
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
        // Resume reconciles: saves, captures and outside edits made while paused are indexed now.
        if (!committed.paused) { rescan(); return; }
        // Indexing checks the pause before every file and again before each write commits. A write
        // that passed that last check just before the pause may still be committing: the pause is
        // confirmed only after it (and the watcher's batch) has finished, so nothing is published
        // after the owner is told Brain is paused.
        await Promise.all([watcher?.idle(), indexWritesSettled()]);
      });
    }
    const sources = ownerId && moves && settings ? new BrainSourcesService({
      db, ownerId, google: options.googleSources, revokeGoogle: options.revokeGoogleSource,
      flags, settings, events, vault, now: options.sourceNow,
      recoverFileMoves: (sourceId) => withOwnerFileMutation(options.homePath, () => moves.recover(ownerId, sourceId)),
      ingestKilled: () => isBrainIngestKilled(env),
    }) : null;
    sources?.start();
    runtime = { sources, vault, googleAskEnabled: Boolean(options.googleAskPolicy), events, index: null, capture: { captures, daily: new BrainDailyService(vault, captures), vault }, settings, answer: options.answer ?? null,
      onboarding: null, entities: ownerId ? new BrainEntityRepository(db, vault, (owner, change) => events.append(owner, { type: "brain.entity.changed", payload: change })) : null };
    const sessions = new BrainOnboardingService(
      db, options.onboardingAnswer ?? null, undefined, analytics, options.ports?.[FREE_ONBOARDING_ALLOWANCE], events,
    );
    runtime.onboarding = {
      sessions, suggestions: new BrainSuggestionService(db, options.appPlacer ?? (() => null), undefined, (app) => isOwnerAppInstalled(options.homePath, app)),
      voice: options.voicePorts ? new HerVoiceBridge(options.voicePorts, sessions, options.ownerIds) : null,
    };
    if (ownerId) {
      try {
        const index = new VaultIndex(db, ownerId, null, options.maxIndexedNotes);
        // The Brain flag gates every way of learning, like the pause and the ingest kill switch. A
        // gate that cannot be read counts as off (fail closed).
        const flagOn = async (): Promise<boolean> => {
          try {
            return await flags.isEnabled("studio_v2_brain");
          } catch (error: unknown) {
            console.warn("[brain] flag check failed:", error instanceof Error ? error.name : typeof error);
            return false;
          }
        };
        const learningOff = async (): Promise<boolean> => stopLearning() || !(await flagOn());
        const stillLearning = async (): Promise<boolean> => !(await learningOff());
        // Index work is ordered per path (save hooks, watcher and reconcile share one queue) and always
        // re-reads the file, so a delayed step can never publish an older snapshot over a newer one,
        // and a reconcile step can never remove a note a save is indexing.
        const indexing = new Map<string, Promise<void>>();
        const enqueue = async (path: string, bounded: boolean, removed = false): Promise<IndexFromDiskResult | null> => {
          if (removed) {
            while (!indexing.has(path) && indexing.size >= MAX_INDEX_QUEUE) await Promise.race(indexing.values());
          }
          // Bounded: past the cap the path is left to a rescan (which re-reads every file) rather than
          // queued. Reconcile is exempt: it waits for each path, so it adds one entry at a time.
          if (bounded && !indexing.has(path) && indexing.size >= MAX_INDEX_QUEUE) {
            rescan();
            return Promise.resolve(null);
          }
          // The gate is read again when the job starts (it may have waited behind another job for
          // this path since it was queued) and once more by the fence, right before its write commits.
          const run = (indexing.get(path) ?? Promise.resolve()).then(async () => {
            if (removed) return (await index.removeNote(path)) ? "removed" : "unchanged";
            return indexFromDisk(options.homePath, index, path, stillLearning, !(await learningOff()));
          });
          const settled = run.then(() => undefined, (error: unknown) => {
            console.warn("[brain] index update failed:", error instanceof Error ? error.name : typeof error);
          });
          indexing.set(path, settled);
          void settled.finally(() => { if (indexing.get(path) === settled) indexing.delete(path); });
          return run;
        };
        indexWritesSettled = async () => { await Promise.all([...indexing.values()]); };
        // Hooks and the watcher never fail on an index error (it is logged by the queue).
        const indexPath = (path: string): Promise<void> => enqueue(path, true).then(() => undefined, () => undefined);
        let mode: VaultWatchMode | "off" = "off";
        let scanTruncated = false;
        const reconcile = async () => {
          if (await learningOff()) return;
          let overLimit = false;
          // Pause, the kill switch and the flag are all read before every file.
          const result = await reconcileVault(options.homePath, vault, index, learningOff, async (path) => {
            const outcome = await enqueue(path, false);
            if (outcome === "over_limit") overLimit = true;
            return outcome;
          });
          if (result.stopped) return;
          scanTruncated = result.truncated;
          // A full scan that admitted every note clears an earlier overflow report.
          if (!overLimit) index.resetLimit();
        };
        // Without a watcher (tests, or the vault not there yet) a rescan runs here, one at a time.
        let reconcileQueued = false;
        rescan = () => {
          if (watcher) { watcher.requestRescan(); return; }
          if (reconcileQueued || closed) return;
          reconcileQueued = true;
          background = background.then(() => { reconcileQueued = false; return reconcile(); })
            .catch((error: unknown) => console.warn("[brain] vault rescan failed:", error instanceof Error ? error.name : typeof error));
        };
        // The watcher starts with the vault (at boot, on the first save, or when the vault appears),
        // and never while the Brain flag is off or ingest is killed. Its ready event reconciles.
        const ensureWatcher = async () => {
          if (watcher || closed || options.watchVault === false) return;
          if (isBrainIngestKilled(env) || !(await flagOn())) return;
          if (watcher || closed) return;
          watcher = new VaultWatcher({
            root: vaultRoot(options.homePath),
            onPaths: async (paths) => {
              // Paused or switched off: nothing new is learned; resume rescans, so nothing is missed either.
              for (const path of paths) {
                await indexPath(path);
              }
            },
            onRescan: reconcile,
            onModeChange: (next) => { mode = next; },
          });
          watcher.start();
        };
        // Writes respect the learning gates. Removals invalidate the mirror regardless of the gates.
        vault.setHooks({
          afterWrite: async (path) => {
            if (await learningOff()) return;
            await indexPath(path);
            await ensureWatcher();
          },
          afterRemove: async (path) => {
            await enqueue(path, false, true);
          },
        });
        if (await vault.isInitialized()) await ensureWatcher();
        if (options.watchVault !== false) {
          // One bounded poll covers what no file event can: a vault created later by sync or the
          // terminal (Brain never creates ~/brain at boot), and the flag or kill switch being turned
          // on. It costs one lstat per tick while there is no watcher, and nothing to read after.
          let polling = false;
          let wasOn: boolean | null = null;
          gateTimer = setInterval(() => {
            if (polling || closed) return;
            polling = true;
            void (async () => {
              const on = !isBrainIngestKilled(env) && (await flagOn());
              if (on && !watcher) {
                if (await vault.isInitialized()) await ensureWatcher();
              } else if (on && wasOn === false) {
                rescan();
              }
              wasOn = on;
            })()
              .catch((error: unknown) => console.warn("[brain] vault poll failed:", error instanceof Error ? error.name : typeof error))
              .finally(() => { polling = false; });
          }, options.vaultPollMs ?? BRAIN_VAULT_POLL_MS);
          gateTimer.unref();
        }
        let indexedCount = 0;
        const apps = new BrainAppSources(db, options.homePath, computerName);
        const search = new BrainSearchService({ db, index, computerName, apps });
        runtime.index = {
          search,
          graph: new BrainGraphService(db, index),
          ask: new BrainAskService({
            db, index, vault, answer: options.answer ?? null, apps, analytics, googlePolicy: options.googleAskPolicy,
            personalSourcesEnabled: () => flags.isEnabled("brain_personal_apps"),
          }),
          links: new BrainLinksService({ db, vault, index }),
          state: () => {
            void index.liveCount().then((count) => { indexedCount = count; }, (error: unknown) => {
              console.warn("[brain] index count failed:", error instanceof Error ? error.name : typeof error);
            });
            // Over the cap by the full scan, or by any single save or watcher update since.
            return { mode, indexed: indexedCount, limitReached: scanTruncated || index.limitReached };
          },
        };
      } catch (error: unknown) {
        console.warn("[brain] index startup failed; search answers unavailable:", error instanceof Error ? error.message : typeof error);
      }
    }
  } catch (error: unknown) {
    console.warn("[brain] startup failed; Brain routes answer unavailable:", error instanceof Error ? error.message : typeof error);
    if (!runtime) {
      // Nothing will serve Brain, and `close()` reaches the bus only through the runtime: stop the
      // bus's heartbeat and retention timers and the temp sweep here.
      startedEvents?.close();
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
    }
  }
  const started = runtime;
  options.app.route("/api/brain", createBrainRoutes({
    runtime: () => started, flags, ownerIds: options.ownerIds,
    computerName,
  }));
  return {
    runtime: started,
    capturePort: started?.capture.captures ?? null,
    fileMovesPort,
    searchPort: started?.index ? createBrainSearchPort(started.index.search) : null,
    dailyPort: started ? { get: (ownerId, localDate) => started.capture.daily.get(ownerId, BrainDateSchema.parse(localDate)) } : null,
    entitiesPort: started?.entities ? { list: (ownerId, filter) => started.entities!.list(ownerId, filter) } : null,
    idle: async () => { await started?.sources?.idle(); await watcher?.idle(); await background; },
    async close() {
      closed = true;
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      started?.onboarding?.voice?.close();
      if (gateTimer) clearInterval(gateTimer);
      gateTimer = null;
      await started?.sources?.close();
      started?.events.close();
      await watcher?.close();
      await background;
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
    // Ask runs on the owner's selected app-AI route (Q-3/S-5); without app AI it answers no_route.
    answer: createKernelBrainAnswer({ appAi: () => ctx.appAiRoutes ?? null }),
    onboardingAnswer: createKernelBrainAnswer({ appAi: () => ctx.appAiRoutes ?? null, builtIn: BRAIN_ONBOARDING_BUILT_IN_AI_ID }),
    // WS-15 starts after Brain, so the allowance port is read per turn; absent means local rules.
    ports: {
      [FREE_ONBOARDING_ALLOWANCE]: {
        reserve: (ownerId, turnId) => ctx.ports.get(FREE_ONBOARDING_ALLOWANCE_PORT)?.reserve(ownerId, turnId) ?? Promise.resolve("exhausted" as const),
        release: async (ownerId, turnId) => { await ctx.ports.get(FREE_ONBOARDING_ALLOWANCE_PORT)?.release(ownerId, turnId); },
      },
    },
    appPlacer: () => ctx.ports.get(DESKTOP_PLACE_NEW_PORT),
    analytics: () => {
      const port = ctx.ports.get(PRODUCT_ANALYTICS_PORT);
      return port ? (event, props) => port.capture(event, props) : null;
    },
    voicePorts: () => ctx.ports.get(VOICE_INTERVIEW_PORT),
    googleSources: ctx.brainGoogle?.sources,
    googleAskPolicy: ctx.brainGoogle?.askPolicy,
    ...(ctx.brainGoogle?.revokeSource ? { revokeGoogleSource: ctx.brainGoogle.revokeSource } : {}),
  });
  try {
    ctx.brainGoogle?.onPurgeHandler?.((command, signal) => {
      if (!brain.runtime?.sources) return Promise.reject(new Error("Brain source purge is unavailable"));
      return brain.runtime.sources.purgeDelivery(command, signal);
    });
    if (brain.capturePort) ctx.ports.provide(BRAIN_CAPTURE_PORT, brain.capturePort);
    if (brain.fileMovesPort) ctx.ports.provide(BRAIN_FILE_MOVES_PORT, brain.fileMovesPort);
    if (brain.searchPort) ctx.ports.provide(BRAIN_SEARCH_PORT, brain.searchPort);
    if (brain.dailyPort) ctx.ports.provide(BRAIN_DAILY_PORT, brain.dailyPort);
    if (brain.entitiesPort) ctx.ports.provide(BRAIN_ENTITIES_PORT, brain.entitiesPort);
    ctx.app.route("/", routes);
  } catch (error: unknown) {
    await brain.close();
    throw error;
  }
  return { close: () => brain.close() };
}
