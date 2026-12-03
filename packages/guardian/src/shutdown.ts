// Graceful shutdown inside a fixed budget (R19). The container's stop grace is
// about 10 s, so every step is capped: the triage drain gets at most 7 s, open
// HTTP connections are dropped shortly after, the pool is destroyed on every
// path, and a hard deadline exits before the budget ends even if that hangs.

export const SHUTDOWN_BUDGET_MS = 10_000;
const TRIAGE_DRAIN_MAX_MS = 7_000;
const FORCE_CLOSE_AFTER_DRAIN_MS = 500;
const HARD_EXIT_MARGIN_MS = 500;

export interface ShutdownDeps {
  /** Stops pollers and detector loops; must be synchronous. */
  stopLoops(): void;
  /** Stops the triage queue and resolves within `timeoutMs`. */
  drainTriage(timeoutMs: number): Promise<void>;
  closeServer(callback: (error?: Error) => void): void;
  closeAllConnections(): void;
  /** Resolves true when the pool closed cleanly. */
  destroyDb(): Promise<boolean>;
  exit(code: number): void;
}

export function runShutdown(deps: ShutdownDeps, budgetMs = SHUTDOWN_BUDGET_MS): void {
  const drainMs = Math.min(TRIAGE_DRAIN_MAX_MS, budgetMs - 3_000);
  let finished = false;
  let exited = false;
  const exit = (code: number) => {
    if (exited) return;
    exited = true;
    clearTimeout(force);
    clearTimeout(hard);
    deps.exit(code);
  };
  const finish = async (code: number) => {
    if (finished) return;
    finished = true;
    clearTimeout(force);
    const ok = await deps.destroyDb();
    exit(code !== 0 || !ok ? 1 : 0);
  };

  deps.stopLoops();
  const triageDrained = deps.drainTriage(drainMs);

  const force = setTimeout(() => {
    console.error("[guardian] http drain timed out, closing connections");
    deps.closeAllConnections();
    void finish(1);
  }, drainMs + FORCE_CLOSE_AFTER_DRAIN_MS);
  force.unref?.();
  const hard = setTimeout(() => {
    console.error("[guardian] shutdown budget exhausted, exiting");
    exit(1);
  }, budgetMs - HARD_EXIT_MARGIN_MS);
  hard.unref?.();

  deps.closeServer((closeError) => {
    if (closeError) console.error("[guardian] http close failed:", closeError.message);
    void triageDrained.then(() => finish(closeError ? 1 : 0));
  });
}
