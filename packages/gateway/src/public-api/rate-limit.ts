/** Per-token call budget (spec 2773: 120 calls a minute), LRU-capped at 10k tokens with a 10-minute idle TTL. */
export const TOKEN_CALLS_PER_MINUTE = 120;
export const MAX_TOKEN_BUCKETS = 10_000;
const IDLE_TTL_MS = 10 * 60_000;

export function createTokenRateLimiter(options: { perMinute?: number; max?: number; now?: () => number } = {}) {
  const perMinute = options.perMinute ?? TOKEN_CALLS_PER_MINUTE;
  const max = options.max ?? MAX_TOKEN_BUCKETS;
  const now = options.now ?? Date.now;
  const buckets = new Map<string, { since: number; count: number; touched: number }>();
  return {
    /** True when the call may go ahead. */
    take(tokenId: string): boolean {
      const at = now();
      let bucket = buckets.get(tokenId);
      if (!bucket || at - bucket.since >= 60_000 || at - bucket.touched > IDLE_TTL_MS) bucket = { since: at, count: 0, touched: at };
      buckets.delete(tokenId);
      bucket.count += 1;
      bucket.touched = at;
      buckets.set(tokenId, bucket);
      while (buckets.size > max) buckets.delete(buckets.keys().next().value!);
      return bucket.count <= perMinute;
    },
    size: () => buckets.size,
  };
}
