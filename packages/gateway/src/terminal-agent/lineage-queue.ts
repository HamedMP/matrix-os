import { boundedOperation } from "../bounded-operation.js";

type LineageWrite = (signal: AbortSignal) => Promise<void>;
const MAX_PENDING_LINEAGE = 64;
const LAUNCH_DEADLINE_MS = 60_000;
const WRITE_DEADLINE_MS = 10_000;

/** Reserve the ordering slot before starting a process that can spawn its own children. */
export function createTerminalLineageQueue(lifetime: AbortSignal) {
  let tail = Promise.resolve();
  let pending = 0;
  return {
    reserve(): ((write?: LineageWrite) => void) | null {
      if (lifetime.aborted || pending >= MAX_PENDING_LINEAGE) return null;
      const { promise, resolve } = Promise.withResolvers<LineageWrite | undefined>();
      pending += 1;
      tail = tail.then(async () => {
        const write = await boundedOperation(() => promise, LAUNCH_DEADLINE_MS, lifetime);
        if (write) await boundedOperation(write, WRITE_DEADLINE_MS, lifetime);
      }).catch((error: unknown) => {
        if (!lifetime.aborted) console.warn("[gateway] terminal lineage unavailable:", error instanceof Error ? error.name : "unknown_error");
      }).finally(() => { pending -= 1; });
      return resolve;
    },
    settled: () => tail,
  };
}
