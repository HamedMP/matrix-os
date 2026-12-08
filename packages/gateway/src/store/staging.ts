import { lstat, opendir, rm } from "node:fs/promises";
import { join } from "node:path";
import { StoreError } from "@matrix-os/contracts/store";

/** Installs and updates staging at once on this computer; one more is `busy`. */
export const STAGING_SLOTS = 4;
/** Install staging nobody is writing for this long was left by a crash or a stopped gateway. */
export const STAGING_MAX_AGE_MS = 60 * 60_000;
const SWEEP_INTERVAL_MS = 10 * 60_000;
const SWEEP_MAX_ENTRIES = 500;

/**
 * The staging folders an install or update is writing right now (absolute paths). Bounded by
 * STAGING_SLOTS; an entry leaves when its install settles, so nothing here outlives its work.
 */
const activeStages = new Set<string>();

/** Reserves a staging folder for a running install; call the returned function when it settles. */
export function enterStage(stage: string): () => void {
  if (activeStages.size >= STAGING_SLOTS) throw new StoreError("busy");
  activeStages.add(stage);
  return () => { activeStages.delete(stage); };
}

/**
 * Removes abandoned install staging: folders under data/store-staging/installs that no running
 * install owns and that were last written more than an hour ago. A failed install removes its own
 * staging; this covers a crash or a restart in the middle of one.
 * - Only `installs` is swept. Drafts (data/store-staging/drafts) belong to the drafts module and
 *   are never removed by age; install checkpoints are removed by the reconcile at start.
 * - Symlink-safe: every entry is lstat-ed. A symlink is neither followed nor removed, a staging
 *   root that is not a real folder is not swept at all, and removal never follows a link inside.
 * - Bounded: at most 500 entries a run. The timer is unref'd and cleared by close().
 */
export function createStoreStagingSweeper(options: { homePath: string; intervalMs?: number; maxAgeMs?: number; now?: () => number }) {
  const root = join(options.homePath, "data/store-staging/installs");
  const now = options.now ?? Date.now;
  const maxAgeMs = options.maxAgeMs ?? STAGING_MAX_AGE_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<number> | null = null;
  let closed = false;

  async function sweep(): Promise<number> {
    let rootInfo;
    try { rootInfo = await lstat(root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return 0;
    let removed = 0;
    let seen = 0;
    for await (const entry of await opendir(root)) {
      if (closed || (seen += 1) > SWEEP_MAX_ENTRIES) break;
      const path = join(root, entry.name);
      if (activeStages.has(path)) continue;
      let info;
      try { info = await lstat(path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      if (info.isSymbolicLink() || now() - info.mtimeMs < maxAgeMs) continue;
      // The root is checked again right before each removal: swapped for a link, nothing is removed.
      const current = await lstat(root);
      if (current.isSymbolicLink() || current.ino !== rootInfo.ino || current.dev !== rootInfo.dev) break;
      await rm(path, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }

  /** One sweep at a time: a run that is still going is the run a second caller gets. */
  function sweepOnce(): Promise<number> {
    running ??= sweep().finally(() => { running = null; });
    return running;
  }

  return {
    sweepOnce,
    start(): void {
      if (closed || timer) return;
      timer = setInterval(() => {
        sweepOnce().catch((error: unknown) => console.warn("[store] staging sweep failed", error instanceof Error ? error.name : "UnknownError"));
      }, options.intervalMs ?? SWEEP_INTERVAL_MS);
      timer.unref();
    },
    close(): void {
      closed = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type StoreStagingSweeper = ReturnType<typeof createStoreStagingSweeper>;
