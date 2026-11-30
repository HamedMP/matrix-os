/**
 * In-process per-run serialization. The coordinator is the only writer of run
 * state, but its entry points (runner events, commands, the reconcile tick,
 * the ship poller) run concurrently; holding one run's lock while deciding and
 * acting keeps their read-decide-write steps from interleaving. Re-entrant
 * through AsyncLocalStorage, so a command applied inside an event is safe.
 * Database guards (revisions, unique indexes) still protect every write.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const MAX_KEYS = 4096;

export type RunLock = <T>(runId: string, fn: () => Promise<T>) => Promise<T>;

export function createRunLock(): RunLock {
  const tails = new Map<string, Promise<unknown>>();
  const held = new AsyncLocalStorage<ReadonlySet<string>>();
  return async function withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const current = held.getStore();
    if (current?.has(runId)) return fn();
    if (!tails.has(runId) && tails.size >= MAX_KEYS) {
      // Every key is removed when its chain drains, so this only trips under extreme fan-out.
      throw new Error("Too many concurrent factory runs");
    }
    const previous = tails.get(runId) ?? Promise.resolve();
    const next = new Set(current ?? []);
    next.add(runId);
    const result = previous.then(() => held.run(next, fn), () => held.run(next, fn));
    const tail = result.then(() => undefined, () => undefined);
    tails.set(runId, tail);
    void tail.then(() => {
      if (tails.get(runId) === tail) tails.delete(runId);
    });
    return result;
  };
}
