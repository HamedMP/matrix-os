import { sql } from 'kysely';
import type { AnyDb } from './schema.js';
import { activityDay } from './signals.js';

export const APP_ACTIVITY_RETENTION_DAYS = 400;
const DAY_MS = 86_400_000;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60_000;
const BATCH_ROWS = 5_000;
const MAX_BATCHES_PER_TABLE = 20;
const DAILY_TABLES = ['app_share_activity_daily', 'app_share_unique_daily', 'app_share_referrer_daily'] as const;

/**
 * Daily rows older than the retention window are deleted in bounded batches;
 * a later pass continues where a capped pass stopped. Salts are deleted as
 * soon as their UTC day has ended, which makes earlier hashes unlinkable.
 */
export async function sweepAppActivity(db: AnyDb, now: Date): Promise<{ rows: number; salts: number }> {
  const cutoff = activityDay(new Date(now.getTime() - APP_ACTIVITY_RETENTION_DAYS * DAY_MS));
  let rows = 0;
  for (const table of DAILY_TABLES) {
    for (let batch = 0; batch < MAX_BATCHES_PER_TABLE; batch++) {
      const deleted = await sql`DELETE FROM ${sql.table(table)} WHERE ctid IN (
        SELECT ctid FROM ${sql.table(table)} WHERE day < ${cutoff}::date LIMIT ${BATCH_ROWS})`.execute(db);
      const count = Number(deleted.numAffectedRows ?? 0);
      rows += count;
      if (count < BATCH_ROWS) break;
    }
  }
  const salts = await sql`DELETE FROM app_share_visitor_salts WHERE day < ${activityDay(now)}::date`.execute(db);
  return { rows, salts: Number(salts.numAffectedRows ?? 0) };
}

export interface AppActivityRetention {
  stop(): Promise<void>;
}

export function startAppActivityRetention(options: {
  db: AnyDb;
  now?: () => Date;
  intervalMs?: number;
}): AppActivityRetention {
  const now = options.now ?? (() => new Date());
  let running: Promise<void> | null = null;
  let stopped = false;
  const run = () => {
    if (running || stopped) return;
    running = sweepAppActivity(options.db, now()).then(() => undefined, (error: unknown) => {
      console.warn('[app-activity] retention sweep failed', error instanceof Error ? error.name : 'UnknownError');
    }).finally(() => { running = null; });
  };
  const timer = setInterval(run, options.intervalMs ?? DEFAULT_INTERVAL_MS);
  timer.unref();
  run();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
