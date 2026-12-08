import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { appSlugFromManifestPath, APPS_CREATED_SLUG } from "@matrix-os/contracts";
import type { FileChangeEvent } from "../watcher.js";
import type { NewAppPlacementResult } from "./placement.js";

const MAX_PENDING = 64;
const MAX_STARTUP_APPS = 512;

export interface AppsCreatedWatcherOptions {
  watcher: { on(listener: (event: FileChangeEvent) => void): void };
  placeNew: (slug: string) => Promise<NewAppPlacementResult>;
  homePath: string;
  /** Lets the app's build finish writing before the catalog is read. */
  settleMs?: number;
  /** A manifest seen before its entry file retries this many times. */
  retries?: number;
  retryMs?: number;
  /** On startup, apps whose manifest is younger than this are placed if they never were. */
  startupWindowMs?: number;
  now?: () => number;
}

/**
 * Watches `apps/<slug>/matrix.json` appearing (spec 2787 A3) and places the new
 * app on the Desktop once. Pending work is bounded and drained on shutdown; a
 * startup pass covers an app created just before a restart.
 */
export function createAppsCreatedWatcher(options: AppsCreatedWatcherOptions) {
  const settleMs = options.settleMs ?? 750;
  const retries = options.retries ?? 3;
  const retryMs = options.retryMs ?? 2_000;
  const now = options.now ?? Date.now;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;

  function schedule(slug: string, delay: number, attemptsLeft: number): void {
    if (closed || timers.has(slug) || timers.size >= MAX_PENDING) return;
    const timer = setTimeout(() => {
      timers.delete(slug);
      if (closed) return;
      void options.placeNew(slug).then((result) => {
        // A manifest before its entry file (not-found) and a temporary failure (repository error,
        // exhausted revision conflicts) both retry with a growing delay; the add event won't come again.
        if ((result === "not-found" || result === "failed") && attemptsLeft > 0) {
          schedule(slug, retryMs * 2 ** (retries - attemptsLeft), attemptsLeft - 1);
        }
      }, (error: unknown) => {
        console.warn("[apps-created] Placement failed:", error instanceof Error ? error.name : "UnknownError");
        if (attemptsLeft > 0) schedule(slug, retryMs * 2 ** (retries - attemptsLeft), attemptsLeft - 1);
      });
    }, delay);
    timer.unref?.();
    timers.set(slug, timer);
  }

  options.watcher.on((change) => {
    if (change.event !== "add") return;
    const slug = appSlugFromManifestPath(change.path);
    if (slug) schedule(slug, settleMs, retries);
  });

  async function reconcileRecent(): Promise<void> {
    const windowMs = options.startupWindowMs ?? 60_000;
    let names: string[];
    try {
      names = (await readdir(join(options.homePath, "apps"))).slice(0, MAX_STARTUP_APPS);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
      console.warn("[apps-created] Startup scan failed:", error instanceof Error ? error.name : "UnknownError");
      return;
    }
    for (const name of names) {
      if (closed) return;
      if (!APPS_CREATED_SLUG.test(name)) continue;
      try {
        const info = await stat(join(options.homePath, "apps", name, "matrix.json"));
        if (now() - info.mtimeMs <= windowMs) schedule(name, 0, retries);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
          console.warn("[apps-created] Startup stat failed:", error instanceof Error ? error.name : "UnknownError");
        }
      }
    }
  }

  return {
    reconcileRecent,
    pendingCount: () => timers.size,
    close(): void {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
