import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Review fix for #4169: events record their writing transaction so readers never pass an
 * event that commits later. v1 now creates the column; databases that ran the earlier v1
 * (dev builds) get it here. Idempotent.
 */
export async function migrateDiscoveryEventsTxV12(trx: DiscoveryTrx): Promise<void> {
  await sql`ALTER TABLE discovery_events ADD COLUMN IF NOT EXISTS tx XID8 NOT NULL DEFAULT pg_current_xact_id()`.execute(trx);
}
