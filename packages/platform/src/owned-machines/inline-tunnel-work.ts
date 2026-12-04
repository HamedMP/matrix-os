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
 * queued deletes and reissues finish after enrollment polls stop. One pass runs
 * at a time per process; claims are leased, so a worker elsewhere stays safe.
 * It never throws: failures are logged and the work stays queued for the next call.
 */
export function createInlineOwnedTunnelWork(deps: InlineOwnedTunnelWorkDeps): () => Promise<void> {
  const now = deps.now ?? Date.now;
  const interval = deps.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS;
  let inflight: Promise<void> | null = null;
  let lastReconcile = Number.NEGATIVE_INFINITY;
  let nextPage = 1;

  async function pass(): Promise<void> {
    try {
      await deps.workPass();
    } catch (err: unknown) {
      deps.log('[owned-machines] inline tunnel work failed', err);
    }
    const at = now();
    if (at - lastReconcile < interval) return;
    lastReconcile = at;
    try {
      nextPage = await deps.reconcilePass(nextPage);
    } catch (err: unknown) {
      deps.log('[owned-machines] inline tunnel reconcile failed', err);
    }
  }

  return () => {
    inflight ??= pass().finally(() => { inflight = null; });
    return inflight;
  };
}
