import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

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
