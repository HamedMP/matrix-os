import { sql } from "kysely";
import type { PlatformMigrationExecutor } from "../database/migration-types.js";
import { migrateComputeEnrollment } from "./enrollment-migration.js";

/**
 * The compute-node enrollment + network schema, run once per generation. Bump the generation whenever either
 * migration gains a statement: a database already at this generation skips them entirely.
 */
export const COMPUTE_NODE_NETWORK_MIGRATION = { scope: "compute-node-network", revision: { generation: 4, fingerprint: "compute-node-network-node-description-v4" } } as const;

export async function migrateComputeNodeNetworkSchema(db: PlatformMigrationExecutor) {
  await migrateComputeEnrollment(db);
  await migrateComputeNetwork(db);
}

/** Separate additive scope. Persist provider IDs only. */
export async function migrateComputeNetwork(db: PlatformMigrationExecutor) {
  await sql`CREATE TABLE IF NOT EXISTS compute_network_owners (
    owner_id text PRIMARY KEY, namespace_name text NOT NULL UNIQUE,
    provider_user_id text UNIQUE
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS compute_network_approvals (
    enrollment_id uuid PRIMARY KEY, node_id uuid NOT NULL, owner_id text NOT NULL REFERENCES compute_network_owners,
    revision integer NOT NULL CHECK (revision > 0), retired boolean NOT NULL DEFAULT false,
    UNIQUE (node_id, revision)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS compute_network_grants (
    attempt_id uuid PRIMARY KEY, enrollment_id uuid NOT NULL REFERENCES compute_network_approvals,
    created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
    provider_user_id text, provider_key_id text UNIQUE,
    cleanup_after timestamptz, cleaned_at timestamptz, superseded_at timestamptz,
    CHECK ((provider_user_id IS NULL) = (provider_key_id IS NULL))
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS compute_network_grants_enrollment_time
    ON compute_network_grants (enrollment_id, created_at)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS compute_network_grants_cleanup
    ON compute_network_grants (cleanup_after) WHERE cleanup_after IS NOT NULL AND cleaned_at IS NULL`.execute(db);
}
