import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { startGrowthWorkers } from '../../../packages/platform/src/growth/workers.js';

describe('growth worker lifetime', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('skips overlapping ticks and waits for the running pass when stopped', async () => {
    vi.useFakeTimers();
    const pass = Promise.withResolvers<void>();
    const run = vi.fn(() => pass.promise);
    const drained = vi.fn();
    const running = startGrowthWorkers({
      // The email worker does not use a pass-wide database transaction.
      db: {} as PlatformDB,
      workers: [{ name: 'email', intervalMs: 100, singleFlight: false, run }],
    });
    await vi.advanceTimersByTimeAsync(500);
    const stopped = running.stop().then(drained);
    try {
      await vi.advanceTimersByTimeAsync(500);
      expect(run).toHaveBeenCalledTimes(1);
      expect(drained).not.toHaveBeenCalled();
    } finally {
      pass.resolve();
      await stopped;
    }
    expect(drained).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
