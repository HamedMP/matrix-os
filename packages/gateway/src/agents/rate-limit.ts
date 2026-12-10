/**
 * Token buckets for spawn (spec 2782 Resource management): rate-limited, not
 * count-capped. Buckets live in an LRU map capped at 4,096 keys; idle buckets
 * expire after 10 minutes.
 */
export const RATE_LIMIT_MAX_KEYS = 4_096;
const IDLE_MS = 10 * 60_000;

interface Bucket { tokens: number; at: number }

export interface RateLimiter {
  /** Takes one token from every key, or none if any is empty. */
  take(keys: ReadonlyArray<{ key: string; perMinute: number; burst: number }>): boolean;
  size(): number;
  clear(): void;
}

export function createRateLimiter(now: () => number = Date.now): RateLimiter {
  const buckets = new Map<string, Bucket>();
  function refill(key: string, perMinute: number, burst: number): Bucket {
    const at = now();
    const existing = buckets.get(key);
    const bucket = existing && at - existing.at < IDLE_MS
      ? { tokens: Math.min(burst, existing.tokens + ((at - existing.at) / 60_000) * perMinute), at }
      : { tokens: burst, at };
    buckets.delete(key);
    buckets.set(key, bucket);
    while (buckets.size > RATE_LIMIT_MAX_KEYS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
    return bucket;
  }
  return {
    take(keys) {
      const refilled = keys.map((entry) => refill(entry.key, entry.perMinute, entry.burst));
      if (refilled.some((bucket) => bucket.tokens < 1)) return false;
      for (const bucket of refilled) bucket.tokens -= 1;
      return true;
    },
    size: () => buckets.size,
    clear: () => buckets.clear(),
  };
}
