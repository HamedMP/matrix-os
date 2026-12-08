import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 A6: leased jobs, per-session analyses, and findings with evidence (recounted in one transaction). */
export async function migrateDiscoveryAnalysisV4(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_jobs (
      id TEXT PRIMARY KEY CHECK (id ~ '^djb_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('analyze_session')),
      target TEXT NOT NULL CHECK (target ~ '^[a-z]{2,5}_[a-z2-7]{26}$'),
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'needs_credit', 'done', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
      run_after TIMESTAMPTZ NOT NULL,
      lease_until TIMESTAMPTZ,
      error_code TEXT CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{1,40}$'),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (kind, target)
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_jobs_runnable ON discovery_jobs(status, run_after)`.execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_session_analyses (
      session_id TEXT PRIMARY KEY REFERENCES discovery_interview_sessions(id) ON DELETE CASCADE,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      interview_id TEXT NOT NULL REFERENCES discovery_interviews(id) ON DELETE CASCADE,
      analysis JSONB NOT NULL CHECK (jsonb_typeof(analysis) = 'object' AND octet_length(analysis::text) <= 131072),
      created_at TIMESTAMPTZ NOT NULL
    )
  `).execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_findings (
      id TEXT PRIMARY KEY CHECK (id ~ '^dfn_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      interview_id TEXT NOT NULL REFERENCES discovery_interviews(id) ON DELETE CASCADE,
      key TEXT NOT NULL CHECK (char_length(key) BETWEEN 1 AND 400),
      kind TEXT NOT NULL CHECK (kind IN ('step', 'exception', 'tool', 'wait', 'unwritten_rule', 'opinion')),
      statement TEXT NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 300),
      importance TEXT NOT NULL CHECK (importance IN ('key', 'supporting')),
      status TEXT NOT NULL CHECK (status IN ('supported', 'disputed', 'confirmed', 'dropped')),
      mention_count INTEGER NOT NULL CHECK (mention_count >= 0),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (interview_id, key)
    )
  `).execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_evidence (
      finding_id TEXT NOT NULL REFERENCES discovery_findings(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES discovery_interview_sessions(id) ON DELETE CASCADE,
      segment_seq INTEGER NOT NULL CHECK (segment_seq BETWEEN 1 AND 2000),
      quote TEXT NOT NULL CHECK (char_length(quote) <= 500),
      PRIMARY KEY (finding_id, session_id, segment_seq)
    )
  `).execute(trx);
}
