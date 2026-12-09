import { watch, type FSWatcher } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createStreamReplayLog } from "@matrix-os/contracts/public-api";
import { registerStreamSource } from "../public-api/streams.js";

type ThemeEvent = { kind: "catalog" | "active" };
const DEBOUNCE_MS = 200;
const MAX_BACKOFF_MS = 60_000;

/**
 * Watches `~/system/themes` and `system/theme.json` and publishes
 * `themes.events` (spec 2773 T4). Events are coalesced over 200 ms; a watcher
 * error restarts with backoff (1 s → 60 s) and the catalog keeps answering
 * from disk meanwhile. `close()` stops everything (gateway shutdown).
 */
export function startThemeWatcher(homePath: string, options: { onCatalogChange?: () => Promise<unknown> } = {}): { close(): void } {
  const log = createStreamReplayLog<ThemeEvent>({ epoch: `t${Date.now().toString(36)}`, maxEvents: 1_000 });
  const listeners = new Set<(frame: ReturnType<typeof log.append>) => void>();
  const unregister = registerStreamSource<ThemeEvent>("themes.events", {
    log: () => log,
    subscribe: (_principal, listener) => {
      if (listeners.size >= 1_000) throw new Error("Theme SSE capacity reached");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const pending = new Set<ThemeEvent["kind"]>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let backoff = 1_000;
  let closed = false;
  const watchers: FSWatcher[] = [];

  const emit = (kind: ThemeEvent["kind"]) => {
    pending.add(kind);
    flushTimer ??= setTimeout(() => {
      flushTimer = null;
      if (pending.has("catalog") && options.onCatalogChange) {
        options.onCatalogChange().catch((error: unknown) => console.warn("[themes] catalog check failed", error instanceof Error ? error.name : "UnknownError"));
      }
      for (const each of pending) {
        const frame = log.append({ kind: each });
        for (const listener of [...listeners]) {
          try { listener(frame); }
          catch (error: unknown) { console.warn("[themes] listener failed", error instanceof Error ? error.name : "UnknownError"); }
        }
      }
      pending.clear();
    }, DEBOUNCE_MS);
  };

  const stopWatchers = () => { for (const watcher of watchers.splice(0)) watcher.close(); };
  const start = async () => {
    if (closed) return;
    try {
      const themes = join(homePath, "system", "themes");
      await mkdir(themes, { recursive: true });
      if (closed) return;
      const onError = (error: unknown) => {
        console.warn("[themes] watcher stopped", error instanceof Error ? error.name : "UnknownError");
        stopWatchers();
        retryTimer = setTimeout(() => { retryTimer = null; void start(); }, backoff);
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      };
      watchers.push(watch(themes, { persistent: false }, () => emit("catalog")).on("error", onError));
      watchers.push(watch(join(homePath, "system"), { persistent: false }, (_event, name) => {
        if (name === "theme.json") emit("active");
      }).on("error", onError));
      backoff = 1_000;
    } catch (error: unknown) {
      console.warn("[themes] watcher could not start", error instanceof Error ? error.name : "UnknownError");
      retryTimer = setTimeout(() => { retryTimer = null; void start(); }, backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    }
  };
  void start();
  return {
    close() {
      closed = true;
      unregister();
      stopWatchers();
      if (flushTimer) clearTimeout(flushTimer);
      if (retryTimer) clearTimeout(retryTimer);
      listeners.clear();
    },
  };
}
