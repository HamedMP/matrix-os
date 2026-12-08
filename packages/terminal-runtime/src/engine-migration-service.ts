import type { TerminalEngineMigration } from "./engine-migration.js";

const INTERVAL_MS = 10 * 60_000;

/** The caller starts this after restore and listen. No pass is awaited by startup. */
export function startEngineMigrationLifecycle(options: { run(): Promise<unknown> }) {
  let interval: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  let closed = false;

  function launch(): void {
    if (closed || active) return;
    active = Promise.resolve().then(() => options.run()).then(() => undefined, (error: unknown) => {
      console.warn("[terminal-runtime] engine migration pass failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { active = undefined; });
  }

  function stop(): void {
    clearInterval(interval);
    interval = undefined;
  }

  return {
    start(immediate = true) {
      if (closed || interval) return;
      interval = setInterval(launch, INTERVAL_MS).unref();
      if (immediate) launch();
    },
    stop,
    launch,
    async close() {
      closed = true;
      stop();
      await active;
    },
  };
}


export function createEngineMigrationControl(migration?: TerminalEngineMigration) {
  const lifecycle = startEngineMigrationLifecycle({
    async run() {
      await migration?.run();
      if (!await migration?.needsPass()) lifecycle.stop();
    },
  });
  return {
    async start() { if (await migration?.enabled()) lifecycle.start(); },
    async dispatch(action: "request" | "migrate" | "rollback", signal?: AbortSignal): Promise<boolean> {
      if (!migration) return false;
      if (action === "request") {
        if (!await migration.enabled()) return false;
        lifecycle.start(false);
        lifecycle.launch();
      } else if (action === "rollback") {
        lifecycle.stop();
        await migration.rollback(signal);
      } else {
        const result = await migration.resume();
        if (result.failed) throw new Error("One or more terminal migrations failed");
        if (await migration.needsPass()) lifecycle.start(false);
      }
      return true;
    },
    async close() {
      const closing = lifecycle.close();
      migration?.stop();
      await closing;
      await migration?.drain();
    },
  };
}
