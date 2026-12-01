import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/**
 * Spec 2731 (ENG-623): fleet admin schema, an independent migration scope so
 * core schema generations on other branches never collide with it. Bump the
 * generation with every change: the runner skips a recorded generation.
 */
export const FLEET_ADMIN_SCHEMA_REVISION = { generation: 2, fingerprint: 'fleet-admin-metrics-v2' } as const;
export const FLEET_ADMIN_SCHEMA_SCOPE = 'fleet-admin';

export async function migrateFleetAdmin(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_admin_grants (
      clerk_user_id TEXT PRIMARY KEY CHECK (clerk_user_id ~ '^user_[A-Za-z0-9]{1,128}$'),
      role TEXT NOT NULL CHECK (role IN ('viewer', 'operator', 'billing', 'owner')),
      granted_by TEXT NOT NULL CHECK (char_length(granted_by) BETWEEN 1 AND 160),
      granted_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      revoked_by TEXT CHECK (revoked_by IS NULL OR char_length(revoked_by) BETWEEN 1 AND 160)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_fleet_admin_grants_active_role
    ON fleet_admin_grants (role) WHERE revoked_at IS NULL
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS fleet_admin_app_builds (
      owner_clerk_user_id TEXT NOT NULL CHECK (owner_clerk_user_id ~ '^user_[A-Za-z0-9]{1,128}$'),
      app_id TEXT NOT NULL CHECK (app_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
      build_id TEXT NOT NULL CHECK (build_id ~ '^[a-f0-9]{64}$'),
      approved_by TEXT NOT NULL CHECK (char_length(approved_by) BETWEEN 1 AND 160),
      approved_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      revoked_by TEXT CHECK (revoked_by IS NULL OR char_length(revoked_by) BETWEEN 1 AND 160),
      PRIMARY KEY (owner_clerk_user_id, app_id, build_id)
    )
  `.execute(db);
  // One live build per app: approving a new build revokes the previous one.
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_fleet_admin_app_builds_live
    ON fleet_admin_app_builds (owner_clerk_user_id, app_id) WHERE revoked_at IS NULL
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS fleet_admin_actions (
      action_id TEXT PRIMARY KEY CHECK (action_id ~ '^fa_[A-Za-z0-9_-]{8,64}$'),
      actor_clerk_user_id TEXT NOT NULL,
      actor_role TEXT NOT NULL CHECK (actor_role IN ('viewer', 'operator', 'billing', 'owner', 'operator_bootstrap')),
      idempotency_key UUID,
      type TEXT NOT NULL CHECK (char_length(type) BETWEEN 1 AND 64),
      target_kind TEXT NOT NULL CHECK (target_kind IN ('machine', 'user', 'grant', 'app_build')),
      target_id TEXT NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 256),
      target_owner_clerk_user_id TEXT,
      app_context JSONB NOT NULL CHECK (octet_length(app_context::text) <= 512),
      reason_code TEXT NOT NULL CHECK (char_length(reason_code) BETWEEN 1 AND 32),
      reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
      params JSONB NOT NULL CHECK (octet_length(params::text) <= 4096),
      params_hash TEXT NOT NULL CHECK (params_hash ~ '^[a-f0-9]{64}$'),
      summary JSONB NOT NULL CHECK (octet_length(summary::text) <= 4096),
      amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor >= 0),
      currency TEXT CHECK (currency IS NULL OR currency ~ '^[a-z]{3}$'),
      status TEXT NOT NULL CHECK (status IN ('prepared', 'executing', 'succeeded', 'failed', 'refused', 'expired')),
      result_code TEXT CHECK (result_code IS NULL OR char_length(result_code) BETWEEN 1 AND 64),
      external_ref TEXT CHECK (external_ref IS NULL OR char_length(external_ref) BETWEEN 1 AND 255),
      expires_at TIMESTAMPTZ NOT NULL,
      lease_until TIMESTAMPTZ,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      completed_at TIMESTAMPTZ,
      redacted_at TIMESTAMPTZ
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_fleet_admin_actions_idempotency
    ON fleet_admin_actions (actor_clerk_user_id, idempotency_key) WHERE idempotency_key IS NOT NULL
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_actions_target ON fleet_admin_actions (target_id, created_at DESC)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_actions_actor ON fleet_admin_actions (actor_clerk_user_id, created_at DESC)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_actions_owner ON fleet_admin_actions (target_owner_clerk_user_id) WHERE target_owner_clerk_user_id IS NOT NULL`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_fleet_admin_actions_executing
    ON fleet_admin_actions (lease_until) WHERE status = 'executing'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_fleet_admin_actions_money
    ON fleet_admin_actions (actor_clerk_user_id, created_at) WHERE type IN ('billing.refund', 'billing.add_month')
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS fleet_admin_action_events (
      event_id BIGSERIAL PRIMARY KEY,
      action_id TEXT NOT NULL REFERENCES fleet_admin_actions(action_id),
      actor_clerk_user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_owner_clerk_user_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'executing', 'succeeded', 'failed', 'refused', 'expired')),
      result_code TEXT,
      external_ref TEXT,
      at TIMESTAMPTZ NOT NULL,
      redacted_at TIMESTAMPTZ
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_action_events_action ON fleet_admin_action_events (action_id, event_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_action_events_owner ON fleet_admin_action_events (target_owner_clerk_user_id) WHERE target_owner_clerk_user_id IS NOT NULL`.execute(db);

  // The audit log is append-only. The only permitted change is the
  // account-deletion redaction: a not-yet-redacted row gains redacted_at, its
  // owner id becomes NULL and its target id becomes a redacted marker; every
  // other column is unchanged.
  await sql`
    CREATE OR REPLACE FUNCTION fleet_admin_action_events_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'UPDATE'
        AND OLD.redacted_at IS NULL
        AND NEW.redacted_at IS NOT NULL
        AND NEW.target_owner_clerk_user_id IS NULL
        AND NEW.target_id LIKE 'redacted:%'
        AND NEW.event_id = OLD.event_id
        AND NEW.action_id = OLD.action_id
        AND NEW.actor_clerk_user_id = OLD.actor_clerk_user_id
        AND NEW.type = OLD.type
        AND NEW.status = OLD.status
        AND NEW.result_code IS NOT DISTINCT FROM OLD.result_code
        AND NEW.external_ref IS NOT DISTINCT FROM OLD.external_ref
        AND NEW.at = OLD.at
      THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'fleet_admin_action_events is append-only';
    END;
    $$ LANGUAGE plpgsql
  `.execute(db);
  await sql`DROP TRIGGER IF EXISTS fleet_admin_action_events_append_only ON fleet_admin_action_events`.execute(db);
  await sql`
    CREATE TRIGGER fleet_admin_action_events_append_only
    BEFORE UPDATE OR DELETE ON fleet_admin_action_events
    FOR EACH ROW EXECUTE FUNCTION fleet_admin_action_events_guard()
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS fleet_admin_detail_views (
      id BIGSERIAL PRIMARY KEY,
      actor_clerk_user_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      target_owner_clerk_user_id TEXT,
      panel TEXT NOT NULL CHECK (panel IN ('clerk', 'stripe', 'posthog')),
      at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_detail_views_at ON fleet_admin_detail_views (at)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_admin_detail_views_owner ON fleet_admin_detail_views (target_owner_clerk_user_id) WHERE target_owner_clerk_user_id IS NOT NULL`.execute(db);

  // Generation 2: sampled metal host and VM performance, bounded by retention.
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_host_samples (
      metal_host_id TEXT NOT NULL REFERENCES metal_hosts(id),
      sampled_at TIMESTAMPTZ NOT NULL,
      cpu_percent REAL CHECK (cpu_percent IS NULL OR cpu_percent BETWEEN 0 AND 100),
      load1 REAL CHECK (load1 IS NULL OR load1 >= 0),
      mem_total_mib INTEGER CHECK (mem_total_mib IS NULL OR mem_total_mib >= 0),
      mem_available_mib INTEGER CHECK (mem_available_mib IS NULL OR mem_available_mib >= 0),
      pool_free_bytes BIGINT CHECK (pool_free_bytes IS NULL OR pool_free_bytes >= 0),
      thin_data_percent REAL CHECK (thin_data_percent IS NULL OR thin_data_percent BETWEEN 0 AND 100),
      thin_meta_percent REAL CHECK (thin_meta_percent IS NULL OR thin_meta_percent BETWEEN 0 AND 100),
      running_vms INTEGER NOT NULL CHECK (running_vms >= 0),
      suspended_vms INTEGER NOT NULL CHECK (suspended_vms >= 0),
      PRIMARY KEY (metal_host_id, sampled_at)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_host_samples_sampled ON fleet_host_samples (sampled_at)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_vm_samples (
      machine_id TEXT NOT NULL CHECK (char_length(machine_id) BETWEEN 1 AND 128),
      metal_host_id TEXT NOT NULL,
      sampled_at TIMESTAMPTZ NOT NULL,
      state TEXT NOT NULL CHECK (char_length(state) BETWEEN 1 AND 32),
      actual_mib INTEGER CHECK (actual_mib IS NULL OR actual_mib >= 0),
      available_mib INTEGER CHECK (available_mib IS NULL OR available_mib >= 0),
      psi_some10 REAL CHECK (psi_some10 IS NULL OR psi_some10 BETWEEN 0 AND 100),
      PRIMARY KEY (machine_id, sampled_at)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_vm_samples_sampled ON fleet_vm_samples (sampled_at)`.execute(db);
}
