import { sql } from "kysely";
import type { PlatformMigrationExecutor } from "../database/migration-types.js";

export async function migrateComputeEnrollment(db: PlatformMigrationExecutor) {
  await sql`CREATE TABLE IF NOT EXISTS compute_node_enrollments (
    id uuid PRIMARY KEY, device_code_hash text NOT NULL UNIQUE, user_code text NOT NULL UNIQUE,
    public_key text NOT NULL, host_meta jsonb NOT NULL, requester_prefix text,
    transport text NOT NULL CHECK (transport IN ('ssh','tailscale')), managed_network boolean NOT NULL,
    requested_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
    status text NOT NULL CHECK (status IN ('pending','approved','delivered','denied')),
    approved_by text, approved_at timestamptz, delivered_at timestamptz
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS compute_node_enrollment_expiry ON compute_node_enrollments (expires_at)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS compute_nodes (
    id uuid PRIMARY KEY, enrollment_id uuid UNIQUE NOT NULL REFERENCES compute_node_enrollments,
    owner_id text NOT NULL, display_name text NOT NULL, ed25519_pubkey text NOT NULL, revision integer NOT NULL,
    paired_at timestamptz NOT NULL, revoked_at timestamptz
  )`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS compute_nodes_live_key ON compute_nodes (ed25519_pubkey) WHERE revoked_at IS NULL`.execute(db);
  await sql`ALTER TABLE compute_nodes
    ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_heartbeat_ms bigint,
    ADD COLUMN IF NOT EXISTS agent_version text,
    ADD COLUMN IF NOT EXISTS engine_version text,
    ADD COLUMN IF NOT EXISTS os_label text,
    ADD COLUMN IF NOT EXISTS machine_type text,
    ADD COLUMN IF NOT EXISTS capacity jsonb,
    ADD COLUMN IF NOT EXISTS reach jsonb`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS compute_node_nonces (
    node_id uuid NOT NULL REFERENCES compute_nodes, nonce text NOT NULL, valid_until timestamptz NOT NULL,
    PRIMARY KEY (node_id, nonce)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS compute_node_nonce_expiry ON compute_node_nonces (valid_until)`.execute(db);
}
