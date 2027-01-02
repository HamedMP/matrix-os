import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { PlatformDB } from './db.js';
import type { PlatformMigrationExecutor } from './database/migration-types.js';

export interface ClientSession {
  id: string;
  clerk_user_id: string;
  kind: 'cli';
  label: string;
  public_key: string;
  created_at: number;
  last_renewed_at: number;
  idle_expires_at: number;
  max_expires_at: number;
  revoked_at: number | null;
  revoked_reason: string | null;
}

export interface SessionTables {
  client_sessions: ClientSession;
  client_session_challenges: { nonce_hash: string; session_id: string; expires_at: number };
}

// The additive device schema follows core's device_codes table but owns its revision.
export const CLIENT_SESSIONS_REVISION = { generation: 1, fingerprint: 'cli-device-sessions-v1' } as const;

export async function migrateClientSessions(db: PlatformMigrationExecutor): Promise<void> {
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS client_public_key TEXT,
    ADD COLUMN IF NOT EXISTS client_label TEXT`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS client_sessions (
    id UUID PRIMARY KEY, clerk_user_id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL,
    public_key TEXT NOT NULL, created_at BIGINT NOT NULL, last_renewed_at BIGINT NOT NULL,
    idle_expires_at BIGINT NOT NULL, max_expires_at BIGINT NOT NULL,
    revoked_at BIGINT, revoked_reason TEXT
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS client_sessions_owner ON client_sessions(clerk_user_id, last_renewed_at)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS client_session_challenges (
    nonce_hash TEXT PRIMARY KEY, session_id UUID NOT NULL REFERENCES client_sessions(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS client_challenges_session ON client_session_challenges(session_id, expires_at)`.execute(db);
}

const DAY = 86_400_000;
export const IDLE_LIMIT = 7 * DAY;

export function liveSessions(db: PlatformDB, now: number) {
  return db.executor.selectFrom('client_sessions').where('revoked_at', 'is', null)
    .where('idle_expires_at', '>', now).where('max_expires_at', '>', now);
}

export function sessionGrant(row: ClientSession, ms: number) {
  const now = Math.floor(ms / 1000);
  // pg returns BIGINT columns as decimal strings. The CLI checks the same
  // numeric timestamp contract on initial enrollment and every renewal.
  const idleExpiresAt = Number(row.idle_expires_at);
  const maxExpiresAt = Number(row.max_expires_at);
  if (!Number.isSafeInteger(idleExpiresAt) || !Number.isSafeInteger(maxExpiresAt)) {
    throw new Error('Invalid device session deadline');
  }
  const exp = Math.min(now + 3600, Math.floor(Math.min(idleExpiresAt, maxExpiresAt) / 1000));
  if (exp <= now) throw new Error('Session ended');
  return {
    claims: { sessionId: row.id, now, expiresInSec: exp - now, sessionTokenExp: exp },
    metadata: { sessionId: row.id, idleExpiresAt, maxExpiresAt },
  };
}

// Caller owns the transaction consuming the approved device code.
export async function startSession(db: PlatformDB, owner: string, publicKey: string, label: string, now: number) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${'cli:' + owner}, 0))`.execute(db.executor);
  const overflow = await liveSessions(db, now).where('clerk_user_id', '=', owner)
    .select('id').orderBy('last_renewed_at', 'desc').orderBy('id').offset(19).forUpdate().execute();
  if (overflow.length) {
    await db.executor.updateTable('client_sessions').set({ revoked_at: now, revoked_reason: 'limit' })
      .where('id', 'in', overflow.map(r => r.id)).execute();
  }
  const row: ClientSession = {
    id: randomUUID(), clerk_user_id: owner, kind: 'cli', label, public_key: publicKey,
    created_at: now, last_renewed_at: now, idle_expires_at: now + IDLE_LIMIT,
    max_expires_at: now + 30 * DAY, revoked_at: null, revoked_reason: null,
  };
  await db.executor.insertInto('client_sessions').values(row).execute();
  return sessionGrant(row, now);
}

export function digest(nonce: string) {
  return createHash('sha256').update(nonce).digest('hex');
}

export async function challenge(db: PlatformDB, id: string) {
  const nonce = randomBytes(32).toString('base64url');
  await db.transaction(async trx => {
    const row = await liveSessions(trx, Date.now()).where('id', '=', id).select('id').forUpdate().executeTakeFirst();
    if (!row) return;
    const old = await trx.executor.selectFrom('client_session_challenges').select('nonce_hash')
      .where('session_id', '=', id).orderBy('expires_at', 'desc').offset(4).execute();
    if (old.length) {
      await trx.executor.deleteFrom('client_session_challenges')
        .where('nonce_hash', 'in', old.map(r => r.nonce_hash)).execute();
    }
    await trx.executor.insertInto('client_session_challenges').values({
      session_id: id, nonce_hash: digest(nonce), expires_at: Date.now() + 60_000,
    }).execute();
  });
  return nonce;
}

export async function cleanupSessions(db: PlatformDB) {
  const now = Date.now();
  await db.transaction(async trx => {
    await trx.executor.deleteFrom('client_session_challenges').where('expires_at', '<=', now).execute();
    await trx.executor.deleteFrom('client_sessions').where(eb => eb.or([
      eb('revoked_at', '<=', now - 30 * DAY), eb('idle_expires_at', '<=', now - 30 * DAY),
      eb('max_expires_at', '<=', now - 30 * DAY),
    ])).execute();
  });
}
