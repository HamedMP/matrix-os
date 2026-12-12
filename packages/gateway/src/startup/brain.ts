import { hostname } from "node:os";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import type { BrainDatabase } from "../brain/database.js";
import { BrainEventBus } from "../brain/events.js";
import { createBrainFeatureGate, isBrainIngestKilled, type BrainFeatureGate } from "../brain/flags.js";
import { bootstrapBrainDatabase } from "../brain/migrations.js";
import { createBrainRoutes, type BrainRuntime } from "../brain/vault-routes.js";
import { VaultService } from "../brain/vault-service.js";
import { VaultIndex } from "../brain/indexer/vault-index.js";
import { indexFromDisk, reconcileVault } from "../brain/indexer/reconcile.js";
import { VaultWatcher, type VaultWatchMode } from "../brain/indexer/watcher.js";
import { BrainSearchService } from "../brain/search/service.js";
import { BrainLinksService } from "../brain/links-service.js";
import { BrainGraphService } from "../brain/graph-service.js";
import { vaultRoot } from "../brain/path-policy.js";
import { BrainCaptureService, type BrainCapturePort } from "../brain/capture-service.js";
import { BrainSettingsService } from "../brain/settings-service.js";
import { BrainDailyService } from "../brain/daily-service.js";
import { BrainAskService, type BrainAnswerPort } from "../brain/ask/service.js";
import { createBrainSearchPort, type BrainSearchPort } from "../brain/search-port.js";

/** Paths with index work queued at once; beyond it the watcher rescans instead. */
export const MAX_INDEX_QUEUE = 2_000;
export const BRAIN_TEMP_SWEEP_INTERVAL_MS = 10 * 60_000;

export interface StartBrainOptions {
  app: Hono;
  homePath: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the owner pool is shared across many schemas
  db: Kysely<any> | null;
  ownerIds: readonly string[];
  env?: NodeJS.ProcessEnv;
  flags?: BrainFeatureGate;
  /** The model behind Ask; null means Ask answers `no_route` and search still works. */
  answer?: BrainAnswerPort | null;
}

export interface BrainHandle {
  /** BrainCapturePort for WS-13 (Telegram/WhatsApp) and Chat; null while Brain is unavailable. */
  capturePort: BrainCapturePort | null;
  /** BrainSearchPort for WS-5 Chat and kernel memory_search; null while the index is unavailable. */
  searchPort: BrainSearchPort | null;
  runtime: BrainRuntime | null;
  /** Resolves once queued watcher work has been indexed (tests). */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Mounts `/api/brain` and starts its vault work only while the owner gate is on. A cold off gate can
 * start on the first authorized request after enablement. Shutdown drains event subscribers;
 * the gateway's pool owner closes the database afterwards.
 */
export async function startBrain(options: StartBrainOptions): Promise<BrainHandle> {
  const env = options.env ?? process.env;
  const ownerFlags = options.flags ?? createBrainFeatureGate(env);
  const computerName = () => env.MATRIX_COMPUTER_NAME ?? env.MATRIX_HANDLE ?? hostname();
  let runtime: BrainRuntime | null = null;
  let watcher: VaultWatcher | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;
  let sweep: Promise<void> | null = null;
  let closed = false;
  let initializing: Promise<void> | null = null;
  let needsRescan = false;
  let resumeWatcher: (() => Promise<boolean>) | undefined;
  let searchPort: BrainSearchPort | null = null;

  const isEnabled: BrainFeatureGate["isEnabled"] = async (flag) => {
    if (closed) return false;
    const on = await ownerFlags.isEnabled(flag);
    if (closed) return false;
    if (flag !== "studio_v2_brain") return on;
    if (!on) needsRescan = true;
    else if (needsRescan && await resumeWatcher?.()) needsRescan = false;
    return on;
  };

  const enabled = () => isEnabled("studio_v2_brain");

  async function initialize() {
    try {
      if (!options.db) throw new Error("owner database is not configured");
      const db = options.db as Kysely<BrainDatabase>;
      await bootstrapBrainDatabase(db);
      const events = new BrainEventBus({ db });
      const ownerId = options.ownerIds[0];
      const vault = new VaultService({
        homePath: options.homePath,
        onChange: (change) => {
          if (!ownerId) return;
          void events.append(ownerId, { type: "brain.note.changed", payload: change }).catch((error: unknown) => {
            console.warn("[brain] note event failed:", error instanceof Error ? error.name : typeof error);
          });
        },
      });
      const sweepTemps = async () => {
        if (!(await enabled())) return;
        const count = await vault.sweepTemps();
        if (count > 0) console.info(`[brain] removed ${count} stray note temp files`);
      };
      await sweepTemps();
      // Then every 10 min, single-flight, so a temp left just before a restart is still removed (P-1).
      sweepTimer = setInterval(() => {
        if (sweep) return;
        sweep = sweepTemps()
          .catch((error: unknown) => console.warn("[brain] temp sweep failed:", error instanceof Error ? error.name : typeof error))
          .finally(() => { sweep = null; });
      }, BRAIN_TEMP_SWEEP_INTERVAL_MS);
      sweepTimer.unref();
      const captures = new BrainCaptureService({ db, vault });
      const settings = ownerId ? new BrainSettingsService(db, ownerId) : null;
      // Paused or ingest-killed: nothing new is learned; resume rescans, so nothing is missed either.
      const indexBlocked = () => closed || isBrainIngestKilled(env) || Boolean(settings?.isPausedCached());
      const stopLearning = async () => indexBlocked() || !(await enabled());
      if (settings) {
        await settings.get();
        // Pause events carry the committed row and are appended in commit order (one chain).
        let pauseEvents: Promise<unknown> = Promise.resolve();
        settings.onChange(async (committed) => {
          pauseEvents = pauseEvents.then(() => events.append(ownerId!, { type: "brain.paused", payload: { paused: committed.paused, revision: committed.revision } }))
            .catch((error: unknown) => console.warn("[brain] pause event failed:", error instanceof Error ? error.name : typeof error));
          if (!committed.paused) {
            if (await enabled()) await resumeWatcher?.();
            return;
          }
          // Indexing checks the pause before every file; wait for the in-flight batch to notice.
          await watcher?.idle();
        });
      }
      runtime = { vault, events, index: null, capture: { captures, daily: new BrainDailyService(vault, captures), vault }, settings, answer: options.answer ?? null };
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
              .then(async () => { if (await enabled()) await indexFromDisk(options.homePath, index, path); })
              .catch((error: unknown) => console.warn("[brain] index update failed:", error instanceof Error ? error.name : typeof error));
            indexing.set(path, next);
            void next.finally(() => { if (indexing.get(path) === next) indexing.delete(path); });
            return next;
          };
          let mode: VaultWatchMode | "off" = "off";
          let limitReached = false;
          const reconcile = async () => {
            if (await stopLearning()) return;
            const result = await reconcileVault(options.homePath, vault, index, stopLearning);
            if (!result.stopped) limitReached = result.truncated;
          };
          // The watcher starts with the vault (at boot, or on the first save); its ready event reconciles.
          const ensureWatcher = () => {
            if (watcher) return;
            watcher = new VaultWatcher({
              root: vaultRoot(options.homePath),
              onPaths: async (paths) => {
                // Paused: nothing new is learned; resume rescans, so nothing is missed either.
                for (const path of paths) {
                  if (await stopLearning()) return;
                  await indexPath(path);
                }
              },
              onRescan: reconcile,
              onModeChange: (next) => { mode = next; },
            });
            watcher.start();
          };
          resumeWatcher = async () => {
            if (indexBlocked()) return false;
            try {
              if (!watcher && !(await vault.isInitialized())) return false;
              if (indexBlocked()) return false;
              const existed = watcher !== null;
              ensureWatcher();
              if (existed) watcher?.requestRescan();
              return true;
            } catch (error: unknown) {
              console.warn("[brain] watcher resume failed:", error instanceof Error ? error.name : typeof error);
              return false;
            }
          };
          // Save hooks honour the ingest kill switch too, and never start the watcher while it is on.
          vault.setHooks({
            afterWrite: async (path) => {
              if (isBrainIngestKilled(env) || !(await enabled())) return;
              await indexPath(path);
              if (await enabled()) ensureWatcher();
            },
            afterRemove: async (path) => {
              if (isBrainIngestKilled(env) || !(await enabled())) return;
              await indexPath(path);
            },
          });
          if (await vault.isInitialized() && !(await stopLearning())) ensureWatcher();
          let indexedCount = 0;
          const search = new BrainSearchService({ db, index, computerName });
          searchPort = createBrainSearchPort(search);
          runtime.index = {
            search,
            graph: new BrainGraphService(db, index),
            ask: new BrainAskService({ db, index, answer: options.answer ?? null }),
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
  }

  const ensureReady = async () => {
    if (closed) return;
    initializing ??= initialize();
    await initializing;
  };
  if (await enabled()) await ensureReady();
  options.app.route("/api/brain", createBrainRoutes({
    runtime: () => runtime, flags: { isEnabled }, ownerIds: options.ownerIds, ensureReady,
    computerName, runtimeIdentity: { machineId: env.MATRIX_MACHINE_ID, runtimeSlot: env.MATRIX_RUNTIME_SLOT ?? "primary" },
  }));
  return {
    get runtime() { return runtime; },
    get capturePort() { return runtime?.capture.captures ?? null; },
    get searchPort() { return searchPort; },
    idle: async () => { await watcher?.idle(); },
    async close() {
      closed = true;
      await initializing;
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      await sweep;
      runtime?.events.close();
      await watcher?.close();
    },
  };
}
