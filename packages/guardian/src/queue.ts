import { hasServerSignal, hasTriageSignal, type GuardianSignal } from "./signals.js";

// Bounded, deduplicated per-user triage work. Diagnosis and case handling
// plug in as the handler. A user is triaged only when a server-observed
// warning or error backs it (R17, C1): client (PostHog) signals and server
// `info` context (healthy journey transitions) never create an item.
// At most one handler runs per user, because the handler reads and rewrites
// that user's saved memory; different users still run in parallel.

const STOP_TIMEOUT_MS = 30_000;

export interface TriageItem {
  key: string;
  clerkUserId: string;
  /** The signal that created the item. */
  signal: GuardianSignal;
  /** The user's recent signals at the time the handler starts. */
  signals: GuardianSignal[];
}

/** Resolves once the item's case is saved; rejects when nothing was saved, so the item can be offered again. */
export type TriageHandler = (item: TriageItem) => Promise<void>;
/** `client_only`: no server signal at all; `context_only`: server signals, but none at warning or above. */
export type EnqueueResult = "queued" | "duplicate" | "client_only" | "context_only" | "stopped";

export interface TriageQueueOptions {
  handler: TriageHandler;
  recentSignals: (clerkUserId: string) => GuardianSignal[];
  concurrency?: number;
  maxQueued?: number;
  dedupCap?: number;
  /** Called with the signal of an item dropped (queue full) or whose handler failed, so its producer can offer it again. */
  onDrop?: (signal: GuardianSignal) => void;
}

export interface TriageQueue {
  enqueue(signal: GuardianSignal): EnqueueResult;
  /** Starts nothing new; resolves when in-flight handlers finish or after `timeoutMs` (default 30 s). */
  stop(timeoutMs?: number): Promise<void>;
  stats(): { running: number; queued: number };
}

/** `clerkUserId:errorClass:YYYY-MM-DDTHH` in UTC, from the signal's own time. */
export function triageKey(signal: GuardianSignal): string {
  const ms = Date.parse(signal.at);
  const hour = new Date(Number.isNaN(ms) ? Date.now() : ms).toISOString().slice(0, 13);
  return `${signal.clerkUserId}:${signal.errorClass}:${hour}`;
}

function errorLabel(err: unknown): string {
  return err instanceof Error ? err.name : "unknown";
}

export function createTriageQueue(options: TriageQueueOptions): TriageQueue {
  const concurrency = options.concurrency ?? 20;
  const maxQueued = options.maxQueued ?? 500;
  const dedupCap = options.dedupCap ?? 10_000;
  const pending: TriageItem[] = [];
  // Insertion-ordered; the oldest key is evicted past the cap.
  const seen = new Set<string>();
  // Users with a handler in flight; bounded by `concurrency`.
  const activeUsers = new Set<string>();
  let running = 0;
  let stopped = false;
  let idle: (() => void) | null = null;

  function remember(key: string): void {
    seen.add(key);
    while (seen.size > dedupCap) {
      const oldest = seen.values().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
  }

  // Forgets the item's key and tells its producer, so a later signal can create the item again.
  function release(item: TriageItem): void {
    seen.delete(item.key);
    try {
      options.onDrop?.(item.signal);
    } catch (err: unknown) {
      console.error("[guardian] triage drop handler failed:", errorLabel(err));
    }
  }

  async function run(item: TriageItem): Promise<void> {
    try {
      const signals = options.recentSignals(item.clerkUserId);
      if (!hasTriageSignal([...signals, item.signal])) return;
      await options.handler({ ...item, signals });
    } catch (err: unknown) {
      console.error("[guardian] triage handler failed:", errorLabel(err));
      release(item);
    } finally {
      activeUsers.delete(item.clerkUserId);
      running -= 1;
      if (running === 0 && idle) idle();
      pump();
    }
  }

  function pump(): void {
    for (let i = 0; !stopped && running < concurrency && i < pending.length; ) {
      const item = pending[i]!;
      if (activeUsers.has(item.clerkUserId)) {
        i += 1;
        continue;
      }
      pending.splice(i, 1);
      activeUsers.add(item.clerkUserId);
      running += 1;
      void run(item);
    }
  }

  return {
    enqueue(signal) {
      if (stopped) return "stopped";
      const key = triageKey(signal);
      if (seen.has(key)) return "duplicate";
      const recent = [...options.recentSignals(signal.clerkUserId), signal];
      if (!hasTriageSignal(recent)) return hasServerSignal(recent) ? "context_only" : "client_only";
      remember(key);
      pending.push({ key, clerkUserId: signal.clerkUserId, signal, signals: [] });
      if (pending.length > maxQueued) {
        console.warn("[guardian] triage queue full, dropped the oldest item");
        release(pending.shift()!);
      }
      pump();
      return "queued";
    },
    stop(timeoutMs = STOP_TIMEOUT_MS) {
      stopped = true;
      pending.length = 0;
      if (running === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          console.error("[guardian] triage stop timed out with handlers in flight");
          idle = null;
          resolve();
        }, timeoutMs);
        idle = () => {
          clearTimeout(timer);
          idle = null;
          resolve();
        };
      });
    },
    stats: () => ({ running, queued: pending.length }),
  };
}
