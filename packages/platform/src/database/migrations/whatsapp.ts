import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

export async function migrateWhatsApp(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS whatsapp_connections (
    id TEXT NOT NULL UNIQUE,
    owner TEXT PRIMARY KEY,
    sender TEXT NOT NULL UNIQUE,
    chat_id TEXT,
    machine_id TEXT,
    consent_version TEXT NOT NULL,
    created_at DOUBLE PRECISION NOT NULL,
    CHECK ((chat_id IS NULL) = (machine_id IS NULL))
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS whatsapp_link_challenges (
    token_hash TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    token_cipher TEXT NOT NULL,
    owner TEXT,
    code_hash TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL CHECK (state IN ('open', 'claimed', 'consumed', 'blocked')),
    expires_at DOUBLE PRECISION NOT NULL,
    created_at DOUBLE PRECISION NOT NULL
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_links_sender ON whatsapp_link_challenges(sender)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_links_expiry ON whatsapp_link_challenges(expires_at)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS whatsapp_jobs (
    id TEXT PRIMARY KEY,
    sequence BIGSERIAL NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    payload TEXT,
    state TEXT NOT NULL CHECK (state IN ('ready','leased','sending','complete','failed','unknown','expired','revoked')),
    attempts INTEGER NOT NULL DEFAULT 0,
    fence TEXT,
    lease_expires_at DOUBLE PRECISION,
    available_at DOUBLE PRECISION NOT NULL,
    expires_at DOUBLE PRECISION NOT NULL,
    created_at DOUBLE PRECISION NOT NULL,
    finished_at DOUBLE PRECISION
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_jobs_claim ON whatsapp_jobs(state,available_at,sequence)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_jobs_sender ON whatsapp_jobs(sender,sequence)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_whatsapp_jobs_expiry ON whatsapp_jobs(expires_at)`.execute(db);
  // Keep resumable approval work outside the ordinary states that older workers claim or clear.
  await sql`ALTER TABLE whatsapp_jobs DROP CONSTRAINT IF EXISTS whatsapp_jobs_state_check`.execute(db);
  await sql`ALTER TABLE whatsapp_jobs ADD CONSTRAINT whatsapp_jobs_state_check
    CHECK (state IN ('ready','leased','sending','complete','failed','unknown','expired','revoked',
      'approval_ready','approval_leased','approval_sending'))`.execute(db);
  // Older processes must count, exclude, expire and revoke this same row. Keep its ordinary
  // lease until the job expires, while compatible workers use the shorter approval lease.
  await sql`ALTER TABLE whatsapp_jobs
    ADD COLUMN IF NOT EXISTS approval_phase TEXT,
    ADD COLUMN IF NOT EXISTS approval_lease_until DOUBLE PRECISION`.execute(db);
  await sql`ALTER TABLE whatsapp_jobs
    ADD COLUMN IF NOT EXISTS worker_state TEXT GENERATED ALWAYS AS (COALESCE(approval_phase, state)) STORED,
    ADD COLUMN IF NOT EXISTS worker_lease_until DOUBLE PRECISION GENERATED ALWAYS AS
      (CASE WHEN approval_phase IS NULL THEN lease_expires_at ELSE approval_lease_until END) STORED`.execute(db);
  await sql`CREATE OR REPLACE FUNCTION whatsapp_fence_approval_job() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.state IN ('approval_ready','approval_leased','approval_sending') THEN
        NEW.approval_phase := NEW.state;
        NEW.approval_lease_until := NEW.lease_expires_at;
        NEW.state := 'leased';
        NEW.lease_expires_at := NEW.expires_at;
      ELSIF TG_OP = 'UPDATE' AND NEW.state = 'leased' AND OLD.approval_phase IS NOT NULL
          AND NEW.fence IS NOT DISTINCT FROM OLD.fence THEN
        IF NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at THEN
          NEW.approval_lease_until := NEW.lease_expires_at;
        END IF;
        NEW.lease_expires_at := NEW.expires_at;
      ELSE
        NEW.approval_phase := NULL;
        NEW.approval_lease_until := NULL;
      END IF;
      RETURN NEW;
    END $$`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER whatsapp_fence_approval_job BEFORE INSERT OR UPDATE OF state, lease_expires_at
    ON whatsapp_jobs FOR EACH ROW EXECUTE FUNCTION whatsapp_fence_approval_job()`.execute(db);
  await sql`UPDATE whatsapp_jobs SET state = state WHERE state IN ('approval_ready','approval_leased','approval_sending')`.execute(db);
}
