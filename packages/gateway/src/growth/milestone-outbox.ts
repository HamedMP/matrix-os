import { sql, type Kysely } from 'kysely';
import {
  MilestoneEventSchema,
  type HarnessId,
  type MilestoneEvent,
  type MilestoneReport,
} from '@matrix-os/contracts/growth';
import { GrowthPlatformError, type GrowthPlatformClient } from './platform-client.js';

/**
 * Durable gateway outbox for milestone reports (spec 2793 §6, §10, §11), in the
 * owner database next to the Chat tables. At most 256 rows. Reports dedupe
 * by milestone and run, scoped to the report's UTC day for active_day.
 * Unconfirmed rows retry with exponential backoff
 * for up to 24 h (the platform may be unreachable); a confirmed report is
 * published to listeners (the celebration), so the celebration only ever
 * follows a platform `firstTime`. Survives a gateway restart.
 */
export const MILESTONE_OUTBOX_MAX_ROWS = 256;
export const MILESTONE_RETRY_WINDOW_MS = 24 * 3_600_000;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 3_600_000;
const BATCH = 10;
const ROW_LEASE_MS = 30_000;
const MAX_LISTENERS = 64;
export const MILESTONE_POLL_MS = 10_000;

type Db = Kysely<any>;

function lockOutbox(db: Db) {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix:growth:milestone-outbox:' || current_schema(), 0))`.execute(db);
}

export async function bootstrapGrowthMilestones(db: Db): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockOutbox(trx);
    await sql`CREATE TABLE IF NOT EXISTS growth_milestone_outbox (
    milestone TEXT NOT NULL,
    run_ref TEXT NOT NULL CHECK (run_ref ~ '^[A-Za-z0-9_-]{1,64}$'),
    harness TEXT,
    occurred_at TIMESTAMPTZ NOT NULL,
    duration_seconds INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_at TIMESTAMPTZ,
    failed_at TIMESTAMPTZ,
    first_time BOOLEAN,
    activated BOOLEAN,
    celebrated_at TIMESTAMPTZ,
    PRIMARY KEY (milestone, run_ref)
    )`.execute(trx);
    // Expand existing outboxes for celebrations, run shares and delivery leases.
    await sql`ALTER TABLE growth_milestone_outbox
      ADD COLUMN IF NOT EXISTS celebrated_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS workspace_id TEXT,
      ADD COLUMN IF NOT EXISTS tab_id TEXT,
      ADD COLUMN IF NOT EXISTS lease_token UUID,
      ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ`.execute(trx);
    // The generated day backfills both pending and confirmed rows from older gateways.
    await sql`DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = 'growth_milestone_outbox'::regclass
          AND attname = 'dedupe_day' AND NOT attisdropped
      ) THEN
        ALTER TABLE growth_milestone_outbox
          ADD COLUMN dedupe_day DATE GENERATED ALWAYS AS (
            CASE WHEN milestone = 'active_day' THEN (occurred_at AT TIME ZONE 'UTC')::date ELSE DATE '1970-01-01' END
          ) STORED,
          DROP CONSTRAINT growth_milestone_outbox_pkey,
          ADD PRIMARY KEY (milestone, run_ref, dedupe_day);
      END IF;
    END $$`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS growth_milestone_outbox_due ON growth_milestone_outbox (next_at)
      WHERE confirmed_at IS NULL AND failed_at IS NULL`.execute(trx);
  });
}

type Row = {
  milestone: string; run_ref: string; harness: string | null; occurred_at: string | Date; duration_seconds: number | null;
  attempts: number; created_at: string | Date; confirmed_at: string | Date | null; first_time: boolean | null; activated: boolean | null;
};
type LeasedRow = Row & { lease_token: string };

const iso = (value: string | Date) => new Date(value).toISOString();

function toEvent(row: Row): MilestoneEvent | null {
  const parsed = MilestoneEventSchema.safeParse({
    milestone: row.milestone, runRef: row.run_ref, ...(row.harness ? { harness: row.harness } : {}),
    firstTime: Boolean(row.first_time), activated: Boolean(row.activated), occurredAt: iso(row.occurred_at),
    confirmedAt: iso(row.confirmed_at!), ...(row.duration_seconds === null ? {} : { durationSeconds: row.duration_seconds }),
  });
  return parsed.success ? parsed.data : null;
}

export interface RunLocation {
  workspaceId: string;
  tabId: string;
  harness: HarnessId | null;
  durationSeconds: number | null;
}

export interface MilestoneOutbox {
  enqueue(report: MilestoneReport, tab?: { workspaceId: string; tabId: string }): Promise<void>;
  /** Where a completed run happened, for "Share what it did" (C1). */
  findRun(runRef: string): Promise<RunLocation | null>;
  /** One delivery pass; returns how many were confirmed. */
  flush(): Promise<number>;
  list(): Promise<{ milestones: MilestoneEvent[]; pending: number }>;
  /** The confirmed activation not yet celebrated on any surface (81.5 shows once per owner). */
  pendingCelebration(): Promise<MilestoneEvent | null>;
  /** Marks the activation celebrated; later reads return null. */
  acknowledgeCelebration(): Promise<void>;
  /** Confirmed milestones, as they are confirmed. */
  onConfirmed(listener: (event: MilestoneEvent) => void): () => void;
  start(): void;
  close(): Promise<void>;
}

export function createMilestoneOutbox(input: {
  db: Db;
  platform: Pick<GrowthPlatformClient, 'reportMilestone'> | undefined;
  now?: () => Date;
  log?: (message: string) => void;
  pollMs?: number;
}): MilestoneOutbox {
  const now = input.now ?? (() => new Date());
  const log = input.log ?? ((message: string) => console.warn(message));
  const listeners = new Set<(event: MilestoneEvent) => void>();
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<number> | undefined;
  let closed = false;

  async function trim(db: Db): Promise<void> {
    // Drop failed reports first, then ordinary confirmed rows. Keep pending
    // completions ahead of other pending reports and confirmed activations last.
    await sql`WITH evict AS MATERIALIZED (
      SELECT milestone, run_ref, dedupe_day FROM growth_milestone_outbox
      WHERE lease_token IS NULL
      ORDER BY (confirmed_at IS NOT NULL AND activated IS TRUE),
        (failed_at IS NULL),
        (confirmed_at IS NULL AND milestone = 'agent_task_completed'), (confirmed_at IS NULL), created_at, milestone, run_ref, dedupe_day
      LIMIT GREATEST(0, (SELECT count(*) FROM growth_milestone_outbox) - ${MILESTONE_OUTBOX_MAX_ROWS})
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM growth_milestone_outbox AS outbox USING evict
    WHERE (outbox.milestone, outbox.run_ref, outbox.dedupe_day) = (evict.milestone, evict.run_ref, evict.dedupe_day)
    `.execute(db);
  }

  function publish(event: MilestoneEvent): void {
    for (const listener of listeners) {
      try { listener(event); } catch (error: unknown) {
        log(`[growth] milestone listener failed: ${error instanceof Error ? error.name : 'unknown'}`);
      }
    }
  }

  /** Pending reports past the 24 h window are abandoned before any delivery, client or not. */
  async function expireStale(at: Date): Promise<void> {
    const cutoff = new Date(at.getTime() - MILESTONE_RETRY_WINDOW_MS).toISOString();
    const expired = await sql<{ run_ref: string }>`UPDATE growth_milestone_outbox
      SET failed_at = ${at.toISOString()}::timestamptz, lease_token = NULL, lease_until = NULL
      WHERE confirmed_at IS NULL AND failed_at IS NULL AND created_at < ${cutoff}::timestamptz
        AND (lease_until IS NULL OR lease_until <= ${at.toISOString()}::timestamptz) RETURNING run_ref`.execute(input.db);
    if (expired.rows.length > 0) log(`[growth] ${expired.rows.length} milestone report(s) abandoned after 24 h`);
  }

  async function deliver(): Promise<number> {
    const at = now();
    await expireStale(at);
    if (!input.platform) return 0;
    let confirmed = 0;
    for (let index = 0; index < BATCH && !closed; index += 1) {
      const leaseAt = now();
      const row = (await sql<LeasedRow>`
        WITH candidate AS MATERIALIZED (
          SELECT milestone, run_ref, dedupe_day FROM growth_milestone_outbox
          WHERE confirmed_at IS NULL AND failed_at IS NULL AND next_at <= ${leaseAt.toISOString()}::timestamptz
            AND (lease_until IS NULL OR lease_until <= ${leaseAt.toISOString()}::timestamptz)
          ORDER BY next_at, milestone, run_ref, dedupe_day LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE growth_milestone_outbox AS outbox SET lease_token = gen_random_uuid(),
          lease_until = ${new Date(leaseAt.getTime() + ROW_LEASE_MS).toISOString()}::timestamptz,
          attempts = outbox.attempts + 1
        FROM candidate
        WHERE (outbox.milestone, outbox.run_ref, outbox.dedupe_day) = (candidate.milestone, candidate.run_ref, candidate.dedupe_day)
        RETURNING outbox.*
      `.execute(input.db)).rows[0];
      if (!row) break;
      const report: MilestoneReport = {
        milestone: row.milestone as MilestoneReport['milestone'], runRef: row.run_ref,
        ...(row.harness ? { harness: row.harness as HarnessId } : {}), occurredAt: iso(row.occurred_at),
        ...(row.duration_seconds === null ? {} : { durationSeconds: row.duration_seconds }),
      };
      try {
        const result = await input.platform.reportMilestone(report);
        const done = (await sql<Row>`
          UPDATE growth_milestone_outbox SET confirmed_at = ${now().toISOString()}::timestamptz,
            first_time = ${result.firstTime}, activated = ${result.activated}, lease_token = NULL, lease_until = NULL
          WHERE milestone = ${row.milestone} AND run_ref = ${row.run_ref} AND lease_token = ${row.lease_token}
          RETURNING milestone, run_ref, harness, occurred_at, duration_seconds, attempts, created_at, confirmed_at, first_time, activated
        `.execute(input.db)).rows[0];
        if (done) {
          confirmed += 1;
          const event = toEvent(done);
          if (event) publish(event);
        }
      } catch (error: unknown) {
        const kind = error instanceof GrowthPlatformError ? error.kind : 'unavailable';
        const done = now();
        const expired = done.getTime() - new Date(row.created_at).getTime() > MILESTONE_RETRY_WINDOW_MS;
        // A refused report (gate off, bad request) is not retried forever either.
        const giveUp = expired || kind === 'invalid_response' || (kind === 'refused' && row.attempts >= 5);
        const backoff = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(row.attempts, 20));
        await sql`UPDATE growth_milestone_outbox SET lease_token = NULL, lease_until = NULL,
            next_at = ${new Date(done.getTime() + backoff).toISOString()}::timestamptz,
            failed_at = ${giveUp ? done.toISOString() : null}::timestamptz
          WHERE milestone = ${row.milestone} AND run_ref = ${row.run_ref} AND lease_token = ${row.lease_token}`.execute(input.db);
        if (giveUp) log(`[growth] milestone report abandoned (${kind})`);
      }
    }
    return confirmed;
  }

  function flush(): Promise<number> {
    // Single-flight within the gateway; the primary key dedupes across restarts.
    inFlight ??= deliver().finally(() => { inFlight = undefined; });
    return inFlight;
  }

  return {
    async enqueue(report, tab) {
      if (closed) return;
      // Insert and trim commit together, so the 256-row bound always holds.
      await input.db.transaction().execute(async (trx) => {
        await lockOutbox(trx);
        const queuedAt = now().toISOString();
        await sql`INSERT INTO growth_milestone_outbox (milestone, run_ref, harness, occurred_at, duration_seconds, created_at, next_at, workspace_id, tab_id)
          VALUES (${report.milestone}, ${report.runRef}, ${report.harness ?? null}, ${report.occurredAt}::timestamptz,
            ${report.durationSeconds ?? null}, ${queuedAt}::timestamptz, ${queuedAt}::timestamptz,
            ${tab?.workspaceId.slice(0, 128) ?? null}, ${tab?.tabId.slice(0, 128) ?? null})
          ON CONFLICT (milestone, run_ref, dedupe_day) DO NOTHING`.execute(trx);
        await trim(trx);
      });
      void flush().catch((error: unknown) => {
        log(`[growth] milestone flush failed: ${error instanceof Error ? error.name : 'unknown'}`);
      });
    },
    flush,
    async list() {
      const rows = (await sql<Row>`
        SELECT milestone, run_ref, harness, occurred_at, duration_seconds, attempts, created_at, confirmed_at, first_time, activated
        FROM growth_milestone_outbox WHERE confirmed_at IS NOT NULL ORDER BY confirmed_at DESC LIMIT 64
      `.execute(input.db)).rows;
      const pending = (await sql<{ count: string }>`
        SELECT count(*) AS count FROM growth_milestone_outbox WHERE confirmed_at IS NULL AND failed_at IS NULL
      `.execute(input.db)).rows[0];
      return {
        milestones: rows.map(toEvent).filter((event): event is MilestoneEvent => event !== null),
        pending: Math.min(MILESTONE_OUTBOX_MAX_ROWS, Number(pending?.count ?? 0)),
      };
    },
    async findRun(runRef) {
      const row = (await sql<{ workspace_id: string | null; tab_id: string | null; harness: string | null; duration_seconds: number | null }>`
        SELECT workspace_id, tab_id, harness, duration_seconds FROM growth_milestone_outbox
        WHERE milestone = 'agent_task_completed' AND run_ref = ${runRef}
      `.execute(input.db)).rows[0];
      if (!row?.workspace_id || !row.tab_id) return null;
      return { workspaceId: row.workspace_id, tabId: row.tab_id, harness: row.harness as HarnessId | null, durationSeconds: row.duration_seconds };
    },
    async pendingCelebration() {
      const row = (await sql<Row>`
        SELECT milestone, run_ref, harness, occurred_at, duration_seconds, attempts, created_at, confirmed_at, first_time, activated
        FROM growth_milestone_outbox
        WHERE activated = true AND confirmed_at IS NOT NULL AND celebrated_at IS NULL
        ORDER BY confirmed_at LIMIT 1
      `.execute(input.db)).rows[0];
      return row ? toEvent(row) : null;
    },
    async acknowledgeCelebration() {
      await sql`UPDATE growth_milestone_outbox SET celebrated_at = ${now().toISOString()}::timestamptz
        WHERE activated = true AND celebrated_at IS NULL`.execute(input.db);
    },
    onConfirmed(listener) {
      if (listeners.size >= MAX_LISTENERS) {
        log('[growth] milestone listener refused: too many listeners');
        return () => {};
      }
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (timer || closed) return;
      timer = setInterval(() => {
        void flush().catch((error: unknown) => {
          log(`[growth] milestone flush failed: ${error instanceof Error ? error.name : 'unknown'}`);
        });
      }, input.pollMs ?? MILESTONE_POLL_MS);
      timer.unref?.();
    },
    async close() {
      closed = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      listeners.clear();
      await inFlight?.catch((error: unknown) => {
        log(`[growth] milestone flush failed during shutdown: ${error instanceof Error ? error.name : 'unknown'}`);
      });
    },
  };
}
