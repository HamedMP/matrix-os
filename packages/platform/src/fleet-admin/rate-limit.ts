/**
 * Spec 2731 §8.3: per-actor token buckets, bounded by actor count with LRU
 * eviction and a TTL so idle actors do not accumulate.
 */
export const FLEET_RATE_LIMIT_MAX_ACTORS = 1_000;
export const FLEET_RATE_LIMIT_IDLE_TTL_MS = 15 * 60_000;

export interface FleetRateLimiter {
  allow(actorId: string): boolean;
  readonly size: number;
}

export function createFleetRateLimiter(options: {
  capacity: number;
  refillPerMs: number;
  now?: () => number;
  maxActors?: number;
}): FleetRateLimiter {
  const now = options.now ?? Date.now;
  const maxActors = options.maxActors ?? FLEET_RATE_LIMIT_MAX_ACTORS;
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    allow(actorId) {
      const t = now();
      for (const [id, bucket] of buckets) {
        if (t - bucket.at <= FLEET_RATE_LIMIT_IDLE_TTL_MS) break;
        buckets.delete(id);
      }
      const previous = buckets.get(actorId);
      const tokens = previous
        ? Math.min(options.capacity, previous.tokens + (t - previous.at) * options.refillPerMs)
        : options.capacity;
      buckets.delete(actorId);
      const allowed = tokens >= 1;
      buckets.set(actorId, { tokens: allowed ? tokens - 1 : tokens, at: t });
      while (buckets.size > maxActors) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
      return allowed;
    },
    get size() { return buckets.size; },
  };
}

/** 120 reads per minute per actor. */
export function createFleetReadLimiter(now?: () => number): FleetRateLimiter {
  return createFleetRateLimiter({ capacity: 120, refillPerMs: 120 / 60_000, ...(now ? { now } : {}) });
}
