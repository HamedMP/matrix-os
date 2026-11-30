/**
 * Live factory events for Control Tower (`/api/factory/events`, spec 2730
 * "Resource management"). Events are signals only; clients refetch through the
 * access-checked routes. The registry holds at most 256 subscribers, evicts
 * stale ones by last touch, isolates and evicts failing senders, and drains on
 * shutdown.
 */
import { FACTORY_LIMITS, type FactoryLiveEvent } from "@matrix-os/contracts/factory";

export interface FactoryEventSubscriber {
  /** Projects the subscriber may see run events for; `all` for the owner. */
  projectIds: readonly string[] | "all";
  owner: boolean;
  send(event: FactoryLiveEvent): void;
  /** Called once when the subscriber is evicted or the hub shuts down. */
  close?(): void;
}

export interface FactoryEventPublish {
  event: FactoryLiveEvent;
  /** The run's project; null for events every member may see (employees). */
  projectId: string | null;
  /** Owner-only events (file versions). */
  ownerOnly?: boolean;
}

export interface FactoryEventHub {
  subscribe(subscriber: FactoryEventSubscriber): { dispose(): void; touch(): void } | null;
  publish(input: FactoryEventPublish): void;
  sweep(): number;
  size(): number;
  shutdown(): void;
}

interface Entry {
  subscriber: FactoryEventSubscriber;
  lastTouched: number;
}

export function createFactoryEventHub(options: {
  max?: number;
  staleMs?: number;
  now?: () => number;
  log?: (message: string) => void;
} = {}): FactoryEventHub {
  const max = options.max ?? FACTORY_LIMITS.subscribers;
  const staleMs = options.staleMs ?? 90_000;
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((message: string) => console.warn(`[factory-events] ${message}`));
  const entries = new Map<number, Entry>();
  let nextId = 1;
  let closed = false;

  function evict(id: number): void {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    try {
      entry.subscriber.close?.();
    } catch (error) {
      log(`subscriber close failed: ${error instanceof Error ? error.name : typeof error}`);
    }
  }

  function sweep(): number {
    const cutoff = now() - staleMs;
    let evicted = 0;
    for (const [id, entry] of entries) {
      if (entry.lastTouched < cutoff) {
        evict(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  function visible(entry: Entry, input: FactoryEventPublish): boolean {
    if (input.ownerOnly) return entry.subscriber.owner;
    if (input.projectId === null || entry.subscriber.projectIds === "all") return true;
    return entry.subscriber.projectIds.includes(input.projectId);
  }

  return {
    subscribe(subscriber) {
      if (closed) return null;
      if (entries.size >= max) sweep();
      if (entries.size >= max) {
        // Evict the least recently touched subscriber rather than refusing the newest one.
        let oldest: [number, Entry] | null = null;
        for (const pair of entries) if (!oldest || pair[1].lastTouched < oldest[1].lastTouched) oldest = pair;
        if (oldest) evict(oldest[0]);
      }
      const id = nextId++;
      const entry: Entry = { subscriber, lastTouched: now() };
      entries.set(id, entry);
      return {
        dispose: () => { entries.delete(id); },
        touch: () => { entry.lastTouched = now(); },
      };
    },
    publish(input) {
      if (closed) return;
      const dead: number[] = [];
      for (const [id, entry] of entries) {
        if (!visible(entry, input)) continue;
        try {
          entry.subscriber.send(input.event);
        } catch (error) {
          log(`subscriber send failed: ${error instanceof Error ? error.name : typeof error}`);
          dead.push(id);
        }
      }
      for (const id of dead) evict(id);
    },
    sweep,
    size: () => entries.size,
    shutdown() {
      closed = true;
      for (const id of [...entries.keys()]) evict(id);
    },
  };
}
