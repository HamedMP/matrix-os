import { sql, type Kysely } from 'kysely';
import type { ApiAccessClaims, ExternalAction, PublicApiOperationName } from '@matrix-os/contracts/public-api';
import type { PlatformDB, PlatformDatabase } from '../db.js';

export async function migratePlatformExternalActions(db: Kysely<PlatformDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS external_action_log (
      id BIGSERIAL PRIMARY KEY,
      owner_clerk_id TEXT NOT NULL,
      token_id TEXT NOT NULL,
      token_name TEXT NOT NULL,
      view_id TEXT,
      operation TEXT NOT NULL,
      target_summary TEXT NOT NULL CHECK (char_length(target_summary) <= 200),
      computer TEXT NOT NULL,
      result TEXT NOT NULL CHECK (result IN ('ok', 'denied', 'error', 'pending', 'unknown')),
      error_code TEXT,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS external_action_log_owner_token_at
    ON external_action_log (owner_clerk_id, token_id, at DESC)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS external_action_log_owner_at
    ON external_action_log (owner_clerk_id, at DESC)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS external_action_log_at ON external_action_log (at DESC)`.execute(db);
}

type Outcome = Extract<ExternalAction['result'], 'ok' | 'denied' | 'error'>;

export function platformExternalAction(db: PlatformDB, claims: ApiAccessClaims, name: PublicApiOperationName) {
  let pendingId: string | undefined;

  async function record(result: Outcome | 'pending', targetSummary: string, errorCode: string | null): Promise<string> {
    await db.ready;
    const { rows } = await sql<{ id: string }>`
      INSERT INTO external_action_log (owner_clerk_id, token_id, token_name, operation, target_summary, computer, result, error_code)
      VALUES (${claims.sub}, ${claims.tid}, ${claims.tname}, ${name}, ${targetSummary}, 'platform', ${result}, ${errorCode})
      RETURNING id
    `.execute(db.executor);
    return rows[0]!.id;
  }

  return {
    async start(targetSummary: string): Promise<void> {
      pendingId = await record('pending', targetSummary, null);
    },
    async finish(result: Outcome, errorCode: string | null): Promise<void> {
      if (pendingId === undefined) {
        await record(result, '', errorCode);
        return;
      }
      await sql`UPDATE external_action_log SET result = ${result}, error_code = ${errorCode}
        WHERE id = ${pendingId} AND result = 'pending'`.execute(db.executor);
    },
  };
}

/** Match the gateway's retention and crash recovery policy. */
export function startPlatformExternalActionSweep(db: PlatformDB): () => Promise<void> {
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    pending ??= db.transaction(async (trx) => {
      await sql`UPDATE external_action_log SET result = 'unknown'
        WHERE result = 'pending' AND at < now() - interval '2 minutes'`.execute(trx.executor);
      await sql`DELETE FROM external_action_log WHERE at < now() - interval '90 days'
        OR id <= (SELECT id FROM external_action_log ORDER BY id DESC OFFSET 100000 LIMIT 1)`.execute(trx.executor);
    }).catch((error: unknown) => {
      console.warn('[platform] external action sweep failed', error instanceof Error ? error.name : 'UnknownError');
    }).finally(() => { pending = undefined; });
  }, 5 * 60_000);
  timer.unref();
  return async () => { clearInterval(timer); await pending; };
}
