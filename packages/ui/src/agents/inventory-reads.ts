import { AgentsClientError } from "./agents-client.js";

/** INB-5 bounds concurrent reads across computers, including retries and workspace lookups. */
export function createInventoryReads(computers: number) {
  // Each inventory can have an Activity page, node list and project lookup waiting.
  const maxQueued = computers * 3;
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function read<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    if (active < 8) active++;
    else await new Promise<void>((resolve, reject) => {
      if (waiting.length >= maxQueued) throw new AgentsClientError("unavailable");
      function acquire() {
        signal.removeEventListener("abort", cancel);
        resolve();
      }
      function cancel() {
        const index = waiting.indexOf(acquire);
        if (index >= 0) waiting.splice(index, 1);
        reject(signal.reason);
      }
      waiting.push(acquire);
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      signal.throwIfAborted();
      return await operation();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
