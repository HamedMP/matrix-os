import type { Kysely } from 'kysely';
import { errorNameOf, logEvent } from '../structured-log.js';
import { sweepPushDevices } from './repository.js';
import type { PushDevicesDatabase } from './schema.js';

export const PUSH_DEVICE_SWEEP_INTERVAL_MS = 60 * 60_000;

export interface PushDeviceSweep {
  /** Sets the stop flag and clears the timer; a running pass ends after its current batch. */
  stop(): void;
  /** Resolves once no pass is running. Await it before the database pool closes. */
  drain(): Promise<void>;
}

/** Hourly retention sweep for `push_devices` and `push_rate_windows`. The timer is unref'd. */
export function startPushDeviceSweep(options: {
  db: Kysely<PushDevicesDatabase>;
  intervalMs?: number;
  now?: () => Date;
}): PushDeviceSweep {
  const now = options.now ?? (() => new Date());
  let stopped = false;
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (stopped || running) return;
    running = sweepPushDevices(options.db, now(), () => stopped)
      .then(() => undefined, (error: unknown) => {
        logEvent('WARNING', 'push_devices.sweep_failed', { errorName: errorNameOf(error) });
      })
      .finally(() => { running = undefined; });
  }, options.intervalMs ?? PUSH_DEVICE_SWEEP_INTERVAL_MS);
  timer.unref();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    async drain() {
      await running;
    },
  };
}
