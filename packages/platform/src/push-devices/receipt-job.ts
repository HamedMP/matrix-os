import type { Kysely } from 'kysely';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { ExpoPushClient } from './expo-client.js';
import { runPushReceiptPass } from './relay-repository.js';
import type { PushDevicesDatabase } from './schema.js';

export const PUSH_RECEIPT_INTERVAL_MS = 5 * 60_000;

export interface PushReceiptJob {
  /** Sets the stop flag and clears the timer; a running pass ends after its current batch. */
  stop(): void;
  /** Resolves once no pass is running. Await it before the database pool closes. */
  drain(): Promise<void>;
}

/**
 * Spec 652 C3: every 5 minutes, checks Expo receipts for relay sends at least
 * 15 minutes old, disables devices Expo no longer reaches, and prunes sends
 * older than 7 days. The timer is unref'd; one pass runs at a time.
 */
export function startPushReceiptJob(options: {
  db: Kysely<PushDevicesDatabase>;
  expo: Pick<ExpoPushClient, 'getReceipts'>;
  intervalMs?: number;
  now?: () => Date;
}): PushReceiptJob {
  const now = options.now ?? (() => new Date());
  let stopped = false;
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (stopped || running) return;
    running = runPushReceiptPass(options.db, options.expo, now(), () => stopped)
      .then(() => undefined, (error: unknown) => {
        logEvent('WARNING', 'push_relay.receipt_pass_failed', { errorName: errorNameOf(error) });
      })
      .finally(() => { running = undefined; });
  }, options.intervalMs ?? PUSH_RECEIPT_INTERVAL_MS);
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
