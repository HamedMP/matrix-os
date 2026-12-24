export const VOICE_SESSION_CREATES_PER_MINUTE = 10;
export const MAX_RATE_LIMITED_OWNERS = 256;

/** Fixed one-minute window per owner, capped at 256 owners (least recently used evicted). */
export function createOwnerRateLimiter({ limit = VOICE_SESSION_CREATES_PER_MINUTE, windowMs = 60_000, maxOwners = MAX_RATE_LIMITED_OWNERS, now = Date.now }: {
  limit?: number; windowMs?: number; maxOwners?: number; now?: () => number;
} = {}) {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    /** True when this call is allowed; counts it. */
    take(ownerId: string): boolean {
      const at = now();
      let window = windows.get(ownerId);
      windows.delete(ownerId);
      if (!window || at - window.start >= windowMs) window = { start: at, count: 0 };
      windows.set(ownerId, window);
      while (windows.size > maxOwners) {
        const oldest = windows.keys().next().value;
        if (oldest === undefined) break;
        windows.delete(oldest);
      }
      if (window.count >= limit) return false;
      window.count += 1;
      return true;
    },
    size: () => windows.size,
  };
}

/** Inbound frames per second on one socket. */
export function createFrameRateGate({ perSecond, now = Date.now }: { perSecond: number; now?: () => number }) {
  let start = now();
  let count = 0;
  return () => {
    const at = now();
    if (at - start >= 1_000) { start = at; count = 0; }
    count += 1;
    return count <= perSecond;
  };
}
