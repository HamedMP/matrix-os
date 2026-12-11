/**
 * Fixed-window counters keyed by token hash or owner (spec 2794 §6, §9):
 * LRU-capped at 4,096 keys and swept every minute by the owner of the timer.
 */
export const RATE_LIMIT_MAX_KEYS = 4_096;

export interface RateLimiter {
  /** True when this hit is allowed. */
  hit(key: string): boolean;
  sweep(): void;
  clear(): void;
  size(): number;
}

export function createRateLimiter(options: { limit: number; windowMs: number; now?: () => number; maxKeys?: number }): RateLimiter {
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? RATE_LIMIT_MAX_KEYS;
  const windows = new Map<string, { start: number; count: number }>();
  return {
    hit(key) {
      const at = now();
      const current = windows.get(key);
      if (current && at - current.start < options.windowMs) {
        windows.delete(key);
        windows.set(key, current);
        if (current.count >= options.limit) return false;
        current.count += 1;
        return true;
      }
      windows.delete(key);
      if (windows.size >= maxKeys) {
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      windows.set(key, { start: at, count: 1 });
      return true;
    },
    sweep() {
      const at = now();
      for (const [key, window] of windows) if (at - window.start >= options.windowMs) windows.delete(key);
    },
    clear() {
      windows.clear();
    },
    size() {
      return windows.size;
    },
  };
}
