import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 D4: immutable, versioned report snapshots (R32). Rows are never updated. */
export async function migrateDiscoveryReportsV10(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_reports (
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 10000),
      snapshot JSONB NOT NULL CHECK (jsonb_typeof(snapshot) = 'object' AND octet_length(snapshot::text) <= 262144),
      participants INTEGER NOT NULL CHECK (participants >= 0),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 200),
      created_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (programme_id, version)
    )
  `).execute(trx);
  await sql.raw(`
    CREATE FUNCTION discovery_reports_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'discovery_reports snapshots are immutable' USING ERRCODE = 'restrict_violation';
    END;
    $$
  `).execute(trx);
  await sql`CREATE TRIGGER discovery_reports_no_update BEFORE UPDATE ON discovery_reports FOR EACH ROW EXECUTE FUNCTION discovery_reports_immutable()`.execute(trx);
}
