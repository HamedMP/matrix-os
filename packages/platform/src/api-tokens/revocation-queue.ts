import { sql, type Kysely } from 'kysely';
import type { PlatformDB, PlatformDatabase } from '../db.js';
import type { createRevocationPush } from './revocation-push.js';

const RETRY_SECONDS = [1, 2, 4] as const;
const MAX_ATTEMPTS = RETRY_SECONDS.length + 1;
const LEASE_SECONDS = 30;
const BATCH_SIZE = 2;
const POLL_INTERVAL_MS = 1_000;

export async function migrateApiTokenRevocations(db: Kysely<PlatformDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS api_token_revocation_jobs (
      token_id TEXT PRIMARY KEY,
      owner_clerk_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered', 'missed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      missed_count INTEGER,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS api_token_revocation_due
    ON api_token_revocation_jobs (next_attempt_at, token_id) WHERE state = 'pending'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS api_token_revocation_terminal
    ON api_token_revocation_jobs (updated_at) WHERE state <> 'pending'`.execute(db);
}

interface WorkerOptions {
  db: PlatformDB;
  push: ReturnType<typeof createRevocationPush>;
  log: (event: string, details: unknown) => void;
}

/** Lease due work without holding a database connection during HTTP delivery. */
export async function runApiTokenRevocationPass({ db, push, log }: WorkerOptions): Promise<void> {
  await db.ready;
  const { rows } = await sql<{
    token_id: string; owner_clerk_id: string; attempts: number; state: 'pending' | 'missed';
  }>`
    WITH due AS (
      SELECT token_id, (
        attempts >= ${MAX_ATTEMPTS} OR created_at < now() - interval '7 minutes'
      ) AS expired
      FROM api_token_revocation_jobs WHERE state = 'pending' AND next_attempt_at <= now()
      ORDER BY next_attempt_at, token_id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
    )
    UPDATE api_token_revocation_jobs AS job
    SET state = CASE WHEN due.expired THEN 'missed' ELSE 'pending' END,
      attempts = CASE WHEN due.expired THEN job.attempts ELSE job.attempts + 1 END,
      next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS}),
      updated_at = now()
    FROM due WHERE job.token_id = due.token_id
    RETURNING job.token_id, job.owner_clerk_id, job.attempts, job.state
  `.execute(db.executor);
  await Promise.all(rows.map(async ({ token_id, owner_clerk_id, attempts, state }) => {
    if (state === 'missed') {
      log('revocation delivery expired', { tokenId: token_id, attempts });
      return;
    }
    let missed: number | null = null;
    try { missed = (await push(owner_clerk_id, token_id)).missed; }
    catch (error: unknown) {
      log('revocation delivery pass failed', { tokenId: token_id, name: error instanceof Error ? error.name : 'UnknownError' });
    }
    const retrySeconds = RETRY_SECONDS[attempts - 1];
    const result = missed === 0 ? 'delivered' : retrySeconds === undefined ? 'missed' : 'pending';
    const settled = await sql`
      UPDATE api_token_revocation_jobs
      SET state = ${result}, missed_count = ${missed},
        next_attempt_at = now() + make_interval(secs => ${retrySeconds ?? 0}), updated_at = now()
      WHERE token_id = ${token_id} AND state = 'pending' AND attempts = ${attempts}
    `.execute(db.executor);
    if (result === 'missed' && settled.numAffectedRows === 1n) {
      log('revocation delivery exhausted', { tokenId: token_id, attempts, missed });
    }
  }));
}

/** Stops taking new leases and waits for the bounded in-flight delivery pass. */
export function startApiTokenRevocationWorker(options: WorkerOptions): () => Promise<void> {
  let inFlight: Promise<void> | undefined;
  let nextPruneAt = 0;
  function tick() {
    inFlight ??= (async () => {
      await runApiTokenRevocationPass(options);
      if (Date.now() < nextPruneAt) return;
      nextPruneAt = Date.now() + 60_000;
      await sql`DELETE FROM api_token_revocation_jobs WHERE token_id IN (
        SELECT token_id FROM api_token_revocation_jobs
        WHERE state <> 'pending' AND updated_at < now() - interval '7 days'
        ORDER BY updated_at LIMIT 1000
      )`.execute(options.db.executor);
    })().catch((error: unknown) => {
      options.log('revocation delivery worker failed', error);
    }).finally(() => { inFlight = undefined; });
  }
  const timer = setInterval(tick, POLL_INTERVAL_MS);
  timer.unref();
  tick();
  return async () => { clearInterval(timer); await inFlight; };
}
