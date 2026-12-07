/** Hourly, as the background worker's reconciler (spec 2707). */
const RECONCILE_INTERVAL_MS = 3_600_000;

export interface InlineOwnedTunnelWorkDeps {
  /** One bounded pass over due tunnel work (create, reissue, delete). */
  workPass: () => Promise<unknown>;
  /** One orphan-cleanup page; returns the page to start from next time. */
  reconcilePass: (startPage: number) => Promise<number>;
  log: (message: string, err?: unknown) => void;
  now?: () => number;
  reconcileIntervalMs?: number;
}

/**
 * Tunnel work for a platform process that runs no background worker (Cloud Run
 * web replicas, the preview platform). Owner and machine requests call it, so
 * queued deletes and reissues finish after enrollment polls stop. One work pass
 * runs at a time per process; claims are leased, so a worker elsewhere stays
 * safe. The hourly orphan cleanup runs on its own and is never awaited, so a
 * long scan cannot hold back another computer's tunnel. It never throws:
 * failures are logged and the work stays queued for the next call.
 */
export function createInlineOwnedTunnelWork(deps: InlineOwnedTunnelWorkDeps): () => Promise<void> {
  const now = deps.now ?? Date.now;
  const interval = deps.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS;
  let working: Promise<void> | null = null;
  let cleaning: Promise<void> | null = null;
  let lastReconcile = Number.NEGATIVE_INFINITY;
  let nextPage = 1;

  async function workPass(): Promise<void> {
    try {
      await deps.workPass();
    } catch (err: unknown) {
      deps.log('[owned-machines] inline tunnel work failed', err);
    }
  }

  async function cleanup(): Promise<void> {
    try {
      nextPage = await deps.reconcilePass(nextPage);
    } catch (err: unknown) {
      deps.log('[owned-machines] inline tunnel reconcile failed', err);
    }
  }

  function startCleanupIfDue(): void {
    const at = now();
    if (cleaning || at - lastReconcile < interval) return;
    lastReconcile = at;
    cleaning = cleanup().finally(() => { cleaning = null; });
  }

  return () => {
    working ??= workPass().finally(() => { working = null; });
    startCleanupIfDue();
    return working;
  };
}
