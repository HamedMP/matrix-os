import { watch, type FSWatcher } from "chokidar";
import { relative, sep } from "node:path";
import { BRAIN_TEMP_NAME } from "../path-policy.js";

export const BRAIN_WATCH_DEBOUNCE_MS = 150;
export const BRAIN_WATCH_MAX_PENDING = 10_000;
const POLL_INTERVAL_MS = 5_000;

export type VaultWatchMode = "native" | "polling";

export interface VaultWatcherOptions {
  root: string;
  onPaths(paths: string[]): Promise<void>;
  onRescan(): Promise<void>;
  onModeChange?(mode: VaultWatchMode): void;
  debounceMs?: number;
  maxPending?: number;
  /** Tests force the polling fallback. */
  forcePolling?: boolean;
}

function ignored(root: string) {
  return (path: string) => {
    const rel = relative(root, path);
    if (rel === "") return false;
    return rel.split(sep).some((segment) => segment.startsWith(".") || BRAIN_TEMP_NAME.test(segment));
  };
}

/**
 * A dedicated chokidar instance on `~/brain` with native events. On a watch-limit error it falls
 * back to 5 s polling and reports the degraded mode. Pending paths are debounced in a capped map;
 * overflow drops the map and asks for one full rescan instead.
 */
export class VaultWatcher {
  private watcher: FSWatcher | null = null;
  private readonly pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private rescan = false;
  private running: Promise<void> = Promise.resolve();
  private closed = false;
  mode: VaultWatchMode = "native";

  constructor(private readonly options: VaultWatcherOptions) {}

  start(): void {
    this.open(this.options.forcePolling ? "polling" : "native");
  }

  private open(mode: VaultWatchMode): void {
    this.mode = mode;
    this.options.onModeChange?.(mode);
    const watcher = watch(this.options.root, {
      ignoreInitial: true,
      // A link inside the vault is never walked or watched: nothing outside ~/brain is indexed.
      followSymlinks: false,
      usePolling: mode === "polling",
      interval: POLL_INTERVAL_MS,
      ignored: ignored(this.options.root),
      awaitWriteFinish: false,
    });
    watcher.on("add", (path) => this.queue(path));
    watcher.on("change", (path) => this.queue(path));
    watcher.on("unlink", (path) => this.queue(path));
    watcher.on("unlinkDir", () => this.requestRescan());
    // Catch up on anything written before the watcher was listening.
    watcher.on("ready", () => this.requestRescan());
    watcher.on("error", (error: unknown) => {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (mode === "native" && (code === "ENOSPC" || code === "EMFILE")) {
        console.warn("[brain] vault watcher hit the watch limit; polling every 5 s");
        void watcher.close().then(() => { if (!this.closed) { this.open("polling"); this.requestRescan(); } });
        return;
      }
      console.warn("[brain] vault watcher error:", code || (error instanceof Error ? error.name : typeof error));
    });
    this.watcher = watcher;
  }

  private queue(absolute: string): void {
    if (!absolute.toLowerCase().endsWith(".md")) return;
    const rel = relative(this.options.root, absolute).split(sep).join("/");
    if (this.pending.size >= (this.options.maxPending ?? BRAIN_WATCH_MAX_PENDING)) {
      this.pending.clear();
      this.rescan = true;
    } else {
      this.pending.add(rel);
    }
    this.schedule();
  }

  requestRescan(): void {
    this.rescan = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.running.then(() => this.flush()).catch((error: unknown) => {
        console.warn("[brain] vault index update failed:", error instanceof Error ? error.name : typeof error);
      });
    }, this.options.debounceMs ?? BRAIN_WATCH_DEBOUNCE_MS);
  }

  private async flush(): Promise<void> {
    if (this.rescan) {
      this.rescan = false;
      this.pending.clear();
      await this.options.onRescan();
      return;
    }
    const paths = [...this.pending];
    this.pending.clear();
    if (paths.length > 0) await this.options.onPaths(paths);
  }

  /** Resolves once queued work has been applied (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.timer || this.pending.size > 0) await new Promise((done) => setTimeout(done, 20));
    await this.running;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.watcher?.close();
    await this.running;
  }
}
