/**
 * FDE fleet tables (spec 2789 §7, Stack D). D1: the engagement between a
 * forward-deployed engineer and a customer org. Expand-only; bump the revision
 * whenever the DDL changes.
 */
import { sql, type ColumnType, type Generated, type Kysely, type Transaction } from "kysely";
import { runPlatformMigration } from "../migration-runner.js";
import type { TeamOrgDatabase } from "../team/database.js";

export interface OrganizationFdeEngagementsTable {
  organization_id: string;
  fde_actor_id: string;
  home_organization_id: string | null;
  state: "invited" | "active" | "readonly" | "ended";
  readonly_until: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  revision: Generated<number>;
}

export interface FdeFleetDatabase extends TeamOrgDatabase {
  organization_fde_engagements: OrganizationFdeEngagementsTable;
}

export const FDE_FLEET_SCHEMA_REVISION = { generation: 1, fingerprint: "ws11-fde-fleet-d1-engagements-v1" } as const;

export async function bootstrapFdeFleetDatabase(db: Kysely<FdeFleetDatabase>): Promise<void> {
  await runPlatformMigration(db, (transaction) => createTables(transaction), { scope: "fde-fleet", revision: FDE_FLEET_SCHEMA_REVISION });
}

async function createTables(db: Transaction<FdeFleetDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS organization_fde_engagements (
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      fde_actor_id TEXT NOT NULL CHECK (char_length(fde_actor_id) BETWEEN 1 AND 128),
      home_organization_id TEXT CHECK (home_organization_id IS NULL OR char_length(home_organization_id) BETWEEN 1 AND 128),
      state TEXT NOT NULL CHECK (state IN ('invited', 'active', 'readonly', 'ended')),
      readonly_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      PRIMARY KEY (organization_id, fde_actor_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_organization_fde_engagements_actor ON organization_fde_engagements(fde_actor_id) WHERE state <> 'ended'`.execute(db);
}
