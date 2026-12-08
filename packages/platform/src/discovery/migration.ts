import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

export const DISCOVERY_PUBLIC_SCHEMA_REVISION = { generation: 1, fingerprint: 'discovery-public-links-v1' } as const;

/**
 * Spec 2790 A3: the platform keeps only a routing index for public interview
 * links, email-code attempts, respondent sessions and rate buckets. No content:
 * transcripts and identities stay on the host computer.
 */
export async function migrateDiscoveryPublic(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS discovery_public_links (
      slug TEXT PRIMARY KEY CHECK (slug ~ '^[a-z2-7]{26}$'),
      kind TEXT NOT NULL CHECK (kind IN ('interview')),
      machine_id TEXT NOT NULL CHECK (char_length(machine_id) BETWEEN 1 AND 128),
      handle TEXT NOT NULL CHECK (char_length(handle) BETWEEN 1 AND 64),
      programme_id TEXT NOT NULL CHECK (programme_id ~ '^dpg_[a-z2-7]{26}$'),
      interview_id TEXT NOT NULL CHECK (interview_id ~ '^div_[a-z2-7]{26}$'),
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'revoked')),
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_discovery_public_links_interview ON discovery_public_links(machine_id, interview_id)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS discovery_email_codes (
      slug TEXT NOT NULL REFERENCES discovery_public_links(slug) ON DELETE CASCADE,
      email_hmac TEXT NOT NULL CHECK (email_hmac ~ '^[a-f0-9]{64}$'),
      code_hash TEXT NOT NULL CHECK (code_hash ~ '^[a-f0-9]{64}$'),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
      expires_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (slug, email_hmac)
    )`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS discovery_respondent_sessions (
      id TEXT PRIMARY KEY CHECK (id ~ '^[a-f0-9]{32}$'),
      slug TEXT NOT NULL REFERENCES discovery_public_links(slug) ON DELETE CASCADE,
      secret_hash TEXT NOT NULL CHECK (secret_hash ~ '^[a-f0-9]{64}$'),
      participant_id TEXT NOT NULL CHECK (participant_id ~ '^dpt_[a-z2-7]{26}$'),
      expires_at TIMESTAMPTZ NOT NULL
    )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_discovery_respondent_sessions_expiry ON discovery_respondent_sessions(expires_at)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS discovery_rate_buckets (
      key_hash TEXT NOT NULL CHECK (key_hash ~ '^[a-f0-9]{64}$'),
      window_start TIMESTAMPTZ NOT NULL,
      count INTEGER NOT NULL CHECK (count >= 0),
      PRIMARY KEY (key_hash, window_start)
    )`.execute(db);
}
