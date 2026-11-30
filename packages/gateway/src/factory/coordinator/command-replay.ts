/**
 * Replays a run command's original result when a client retries the same
 * `clientRequestId` (for example after a lost response), so the retry never
 * acts again. Results are kept in memory per caller, run and request id:
 * bounded (LRU) and expiring after 15 minutes. The coordinator is a single
 * process and every command for a run holds that run's lock, so a duplicate
 * that arrives while the first is applying waits and then replays.
 */
import type { FactoryErrorCode } from "@matrix-os/contracts/factory";

const MAX_ENTRIES = 1024;
const TTL_MS = 15 * 60_000;

export type CommandReplayOutcome =
  | { ok: true; body: unknown }
  | { ok: false; code: FactoryErrorCode; status: number };

export interface CommandReplay {
  get(key: string): CommandReplayOutcome | undefined;
  set(key: string, outcome: CommandReplayOutcome): void;
}

export function commandReplayKey(userId: string, runId: string, clientRequestId: string): string {
  return `${userId}\u0000${runId}\u0000${clientRequestId}`;
}

export function createCommandReplay(now: () => Date = () => new Date()): CommandReplay {
  const entries = new Map<string, { outcome: CommandReplayOutcome; at: number }>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (now().getTime() - entry.at > TTL_MS) {
        entries.delete(key);
        return undefined;
      }
      return entry.outcome;
    },
    set(key, outcome) {
      entries.delete(key);
      entries.set(key, { outcome, at: now().getTime() });
      while (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
}
