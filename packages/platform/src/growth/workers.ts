import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

/**
 * Single-flight periodic workers (spec 2793 §9): each pass runs under a
 * transaction-scoped try-advisory-lock, so two platform workers never run the
 * same pass at once. Timers are unref'd and cleared on stop; stop waits for
 * an in-flight pass so the pool can close after it.
 */
export interface GrowthWorker {
  name: string;
  intervalMs: number;
  run: (db: PlatformDB, at: Date, signal: AbortSignal) => Promise<unknown>;
  /**
   * False for passes that make external calls (email, Clerk): they must not
   * run inside the lock's transaction, and use row leases (SKIP LOCKED) instead.
   */
  singleFlight?: boolean;
}

export interface RunningWorkers {
  stop(): Promise<void>;
}

/** Runs one pass if no other instance holds its lock; returns false when skipped. */
export async function runSingleFlight(db: PlatformDB, worker: GrowthWorker, at: Date, signal = new AbortController().signal): Promise<boolean> {
  if (signal.aborted) return false;
  if (worker.singleFlight === false) {
    await worker.run(db, at, signal);
    return true;
  }
  return db.transaction(async (trx) => {
    const lock = await sql<{ locked: boolean }>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`matrix:growth:worker:${worker.name}`}, 0)) AS locked
    `.execute(trx.executor);
    if (!lock.rows[0]?.locked || signal.aborted) return false;
    await worker.run(trx, at, signal);
    return true;
  });
}

export function startGrowthWorkers(input: {
  db: PlatformDB;
  workers: GrowthWorker[];
  now?: () => Date;
  log?: (message: string) => void;
}): RunningWorkers {
  const now = input.now ?? (() => new Date());
  const log = input.log ?? ((message: string) => console.warn(message));
  const controller = new AbortController();
  const workers = input.workers.map((worker) => {
    let pass: Promise<unknown> | undefined;
    const tick = () => {
      if (pass || controller.signal.aborted) return;
      pass = runSingleFlight(input.db, worker, now(), controller.signal).catch((error: unknown) => {
        log(`[growth] worker ${worker.name} failed: ${error instanceof Error ? error.name : 'unknown'}`);
      }).finally(() => {
        pass = undefined;
      });
    };
    const timer = setInterval(tick, worker.intervalMs);
    timer.unref?.();
    return { timer, drain: () => pass };
  });
  return {
    async stop() {
      controller.abort();
      for (const { timer } of workers) clearInterval(timer);
      await Promise.allSettled(workers.map(({ drain }) => drain()));
    },
  };
}
