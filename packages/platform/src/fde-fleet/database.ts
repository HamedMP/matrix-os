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

export interface FleetTemplatesTable {
  template_id: string;
  owner_organization_id: string;
  name: string;
  body: ColumnType<unknown, string, string>;
  revision: Generated<number>;
  created_by: string;
  deleted_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  /** Set on a copy made by a handover (D6): the FDE-org template it came from. */
  source_template_id: string | null;
}

export interface FleetQuotesTable {
  quote_id: string;
  organization_id: string;
  digest: string;
  body: ColumnType<unknown, string, string>;
  created_by: string;
  expires_at: ColumnType<Date, Date | string, Date | string>;
}

export interface FleetBatchesTable {
  batch_id: string;
  organization_id: string;
  template_id: string;
  template_revision: number;
  quote_digest: string;
  state: "queued" | "running" | "completed" | "partial" | "failed";
  total: number;
  created_count: Generated<number>;
  failed_count: Generated<number>;
  idempotency_key: string;
  created_by: string;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface FleetBatchItemsTable {
  batch_id: string;
  ordinal: number;
  assigned_actor_id: string | null;
  assigned_email: string | null;
  machine_id: string | null;
  state: "queued" | "creating" | "created" | "failed";
  attempts: Generated<number>;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface OrganizationPayersTable {
  organization_id: string;
  payer_kind: "customer" | "fde_org";
  payer_organization_id: string | null;
  pending_kind: "customer" | "fde_org" | null;
  pending_payer_organization_id: string | null;
  pending_requested_by: string | null;
  pending_expires_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  pending_state: "waiting" | "applying" | null;
  applying_since: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  revision: Generated<number>;
}

export interface OrganizationHandoversTable {
  handover_id: string;
  organization_id: string;
  from_actor_id: string;
  to_actor_id: string;
  state: "prepared" | "executing" | "completed" | "failed";
  steps: ColumnType<Record<string, { state: "done" | "failed"; count?: number; notTracked?: true }>, string, string>;
  keep_readonly: boolean;
  idempotency_key: string;
  attempts: Generated<number>;
  lease_until: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  readonly_until: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface FdeFleetDatabase extends TeamOrgDatabase {
  organization_handovers: OrganizationHandoversTable;
  organization_payers: OrganizationPayersTable;
  organization_fde_engagements: OrganizationFdeEngagementsTable;
  fleet_templates: FleetTemplatesTable;
  fleet_quotes: FleetQuotesTable;
  fleet_batches: FleetBatchesTable;
  fleet_batch_items: FleetBatchItemsTable;
}

/** Bump the generation on every DDL change: a reused generation makes a started platform refuse the new DDL. */
export const FDE_FLEET_SCHEMA_REVISION = { generation: 5, fingerprint: "ws11-fde-fleet-d6-handovers-v5" } as const;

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
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_templates (
      template_id UUID PRIMARY KEY,
      owner_organization_id TEXT NOT NULL CHECK (char_length(owner_organization_id) BETWEEN 1 AND 128),
      name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
      body JSONB NOT NULL CHECK (octet_length(body::text) <= 65536),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      deleted_at TIMESTAMPTZ
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_templates_owner ON fleet_templates(owner_organization_id) WHERE deleted_at IS NULL`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_quotes (
      quote_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      digest TEXT NOT NULL CHECK (char_length(digest) = 64),
      body JSONB NOT NULL,
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      expires_at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_quotes_expiry ON fleet_quotes(expires_at)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_batches (
      batch_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      template_id UUID NOT NULL,
      template_revision INTEGER NOT NULL,
      quote_digest TEXT NOT NULL CHECK (char_length(quote_digest) = 64),
      state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'partial', 'failed')),
      total INTEGER NOT NULL CHECK (total BETWEEN 1 AND 100),
      created_count INTEGER NOT NULL DEFAULT 0 CHECK (created_count >= 0),
      failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
      idempotency_key UUID NOT NULL,
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (organization_id, idempotency_key)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_batch_items (
      batch_id UUID NOT NULL REFERENCES fleet_batches(batch_id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL CHECK (ordinal >= 0 AND ordinal < 100),
      assigned_actor_id TEXT,
      assigned_email TEXT,
      machine_id TEXT CHECK (machine_id IS NULL OR char_length(machine_id) BETWEEN 1 AND 128),
      state TEXT NOT NULL CHECK (state IN ('queued', 'creating', 'created', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (batch_id, ordinal)
    )
  `.execute(db);
  // Generation 2 created machine_id as UUID; user_machines.machine_id is TEXT (idempotent upgrade).
  await sql`ALTER TABLE fleet_batch_items ALTER COLUMN machine_id TYPE TEXT USING machine_id::text`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_payers (
      organization_id TEXT PRIMARY KEY CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      payer_kind TEXT NOT NULL DEFAULT 'customer' CHECK (payer_kind IN ('customer', 'fde_org')),
      payer_organization_id TEXT CHECK (payer_organization_id IS NULL OR char_length(payer_organization_id) BETWEEN 1 AND 128),
      pending_kind TEXT CHECK (pending_kind IS NULL OR pending_kind IN ('customer', 'fde_org')),
      pending_payer_organization_id TEXT CHECK (pending_payer_organization_id IS NULL OR char_length(pending_payer_organization_id) BETWEEN 1 AND 128),
      pending_requested_by TEXT CHECK (pending_requested_by IS NULL OR char_length(pending_requested_by) BETWEEN 1 AND 128),
      pending_expires_at TIMESTAMPTZ,
      pending_state TEXT CHECK (pending_state IS NULL OR pending_state IN ('waiting', 'applying')),
      applying_since TIMESTAMPTZ,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      CHECK ((payer_kind = 'fde_org') = (payer_organization_id IS NOT NULL)),
      CHECK ((pending_kind IS NULL) = (pending_state IS NULL))
    )
  `.execute(db);
  await sql`ALTER TABLE fleet_templates ADD COLUMN IF NOT EXISTS source_template_id UUID`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_fleet_templates_source ON fleet_templates(owner_organization_id, source_template_id) WHERE source_template_id IS NOT NULL`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_handovers (
      handover_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      from_actor_id TEXT NOT NULL CHECK (char_length(from_actor_id) BETWEEN 1 AND 128),
      to_actor_id TEXT NOT NULL CHECK (char_length(to_actor_id) BETWEEN 1 AND 128),
      state TEXT NOT NULL CHECK (state IN ('prepared', 'executing', 'completed', 'failed')),
      steps JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(steps::text) <= 2048),
      keep_readonly BOOLEAN NOT NULL,
      idempotency_key UUID NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      lease_until TIMESTAMPTZ,
      readonly_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (organization_id, idempotency_key)
    )
  `.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_handovers_live ON organization_handovers(organization_id) WHERE state IN ('prepared', 'executing')`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_organization_handovers_stalled ON organization_handovers(lease_until) WHERE state IN ('prepared', 'executing')`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_fde_engagements_readonly ON organization_fde_engagements(readonly_until) WHERE state = 'readonly'`.execute(db);
}
