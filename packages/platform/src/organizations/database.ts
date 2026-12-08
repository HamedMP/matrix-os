/**
 * Platform organization projection tables (S03 / T016, T017).
 *
 * Clerk stays the membership source of truth; these tables are a projection
 * with fixed-deadline upstream evidence. They bootstrap alongside the
 * collaboration platform tables (`collaboration/database.ts`) at composition
 * time instead of joining `PLATFORM_MIGRATION_STEPS`, whose exact table set
 * the S01 characterization fixture pins.
 */
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";
import { runPlatformMigration } from "../migration-runner.js";

type Timestamp = ColumnType<Date | string, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
type Generated<T> = ColumnType<T, T | undefined, T>;

export type OrganizationAiSubmission = "members" | "owner_only";
export type OrganizationLifecycle = "active" | "deleted";
export type OrganizationMembershipState = "active" | "removed";
export const ACTIVE_MEMBERSHIP_STATE = "active";
export const ACTIVE_ORGANIZATION_LIFECYCLE = "active";

export type OrganizationInboxOutcome = "applied" | "duplicate" | "stale" | "ignored" | "unchanged" | "failed";
export type CollaborationDenialState = "pending" | "completed";

export interface OrganizationsTable {
  organization_id: string;
  name: string;
  slug: string;
  ai_submission: OrganizationAiSubmission;
  lifecycle: OrganizationLifecycle;
  membership_epoch: Generated<number | string>;
  source_updated_at: Timestamp;
  verified_at: NullableTimestamp;
  updated_at: Timestamp;
}

export interface OrganizationMembershipsTable {
  organization_id: string;
  actor_id: string;
  membership_id: string;
  role: string;
  state: OrganizationMembershipState;
  clerk_created_at: NullableTimestamp;
  membership_epoch: number | string;
  source_updated_at: Timestamp;
  updated_at: Timestamp;
  /** Display-only Clerk profile; null until a webhook or reconcile reports one. */
  display_name: ColumnType<string | null, string | null | undefined, string | null>;
  email: ColumnType<string | null, string | null | undefined, string | null>;
  image_url: ColumnType<string | null, string | null | undefined, string | null>;
  /** When the source observed each stored profile field; an older report never replaces it. */
  display_name_observed_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
  email_observed_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
  image_url_observed_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
}

export interface OrganizationWebhookInboxTable {
  event_id: string;
  event_type: string;
  payload_hash: string;
  received_at: Timestamp;
  processed_at: NullableTimestamp;
  outcome: OrganizationInboxOutcome | null;
}

export interface CollaborationDenialsTable {
  denial_id: string;
  organization_id: string | null;
  actor_id: string | null;
  scope_id: string | null;
  generation: number | string;
  fenced_at: Timestamp;
  ack_deadline: Timestamp;
  state: CollaborationDenialState;
  acknowledged_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface CollaborationDenialRuntimesTable {
  denial_id: string;
  runtime_id: string;
  acknowledged_at: NullableTimestamp;
  attempts: Generated<number>;
  next_attempt_at: Timestamp;
  dead_letter: Generated<boolean>;
}

export interface OrganizationRevocationOutboxTable {
  intent_id: string;
  organization_id: string;
  actor_id: string;
  membership_epoch: number | string;
  created_at: Timestamp;
  denial_id: string | null;
  attempts: Generated<number>;
  next_attempt_at: Timestamp;
  dead_letter: Generated<boolean>;
  claimed_by: string | null;
  claimed_until: NullableTimestamp;
}

export interface OrganizationPlatformDatabase {
  organizations: OrganizationsTable;
  organization_memberships: OrganizationMembershipsTable;
  organization_membership_clock: { membership_id: string; source_updated_at: Timestamp; state: OrganizationMembershipState };
  organization_webhook_inbox: OrganizationWebhookInboxTable;
  organization_revocation_outbox: OrganizationRevocationOutboxTable;
  collaboration_denials: CollaborationDenialsTable;
  collaboration_denial_runtimes: CollaborationDenialRuntimesTable;
}

/** Bump whenever organization DDL changes, so completed startups skip all table ALTERs. */
export const ORGANIZATION_SCHEMA_REVISION = {
  generation: 3,
  fingerprint: "organizations-clerk-membership-clock-v3",
} as const;

/**
 * Runs the DDL under the platform schema-migration advisory lock inside one
 * transaction with deadlock retry, so concurrent platform revisions cannot
 * race each other into 40P01 during readiness.
 */
export async function bootstrapPlatformOrganizationDatabase(
  db: Kysely<OrganizationPlatformDatabase>,
): Promise<void> {
  await runPlatformMigration(db, (transaction) => createOrganizationTables(transaction), {
    scope: "organizations",
    revision: ORGANIZATION_SCHEMA_REVISION,
  });
}

async function createOrganizationTables(db: Transaction<OrganizationPlatformDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS organizations (
      organization_id TEXT PRIMARY KEY CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
      slug TEXT NOT NULL CHECK (char_length(slug) BETWEEN 1 AND 200),
      ai_submission TEXT NOT NULL CHECK (ai_submission IN ('members', 'owner_only')),
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'deleted')),
      membership_epoch BIGINT NOT NULL DEFAULT 0 CHECK (membership_epoch >= 0),
      source_updated_at TIMESTAMPTZ NOT NULL,
      verified_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_memberships (
      organization_id TEXT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128),
      membership_id TEXT NOT NULL CHECK (char_length(membership_id) BETWEEN 1 AND 128),
      role TEXT NOT NULL CHECK (char_length(role) BETWEEN 1 AND 64),
      state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
      membership_epoch BIGINT NOT NULL CHECK (membership_epoch >= 0),
      source_updated_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (organization_id, actor_id)
    )
  `.execute(db);
  // Display-only member profile for Share; added in place on existing tables.
  await sql`ALTER TABLE organization_memberships DROP COLUMN IF EXISTS quarantined,
    ADD COLUMN IF NOT EXISTS clerk_created_at TIMESTAMPTZ`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS organization_membership_clock (
    membership_id TEXT PRIMARY KEY, source_updated_at TIMESTAMPTZ NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'removed'))
  )`.execute(db);
  await sql`INSERT INTO organization_membership_clock (membership_id, source_updated_at, state)
    SELECT DISTINCT ON (membership_id) membership_id, source_updated_at, state FROM organization_memberships
    WHERE membership_id NOT LIKE 'removed:%' ORDER BY membership_id, source_updated_at DESC
    ON CONFLICT (membership_id) DO NOTHING`.execute(db);
  await sql`ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS display_name TEXT
    CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 120)`.execute(db);
  await sql`ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS email TEXT
    CHECK (email IS NULL OR char_length(email) BETWEEN 3 AND 254)`.execute(db);
  await sql`ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS image_url TEXT
    CHECK (image_url IS NULL OR char_length(image_url) BETWEEN 1 AND 2048)`.execute(db);
  await sql`ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS display_name_observed_at TIMESTAMPTZ`.execute(db);
  await sql`ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS email_observed_at TIMESTAMPTZ`.execute(db);
  await sql`ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS image_url_observed_at TIMESTAMPTZ`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_memberships_actor_active
      ON organization_memberships(actor_id, organization_id) WHERE state = 'active'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_webhook_inbox (
      event_id TEXT PRIMARY KEY CHECK (char_length(event_id) BETWEEN 1 AND 128),
      event_type TEXT NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 80),
      payload_hash TEXT NOT NULL CHECK (char_length(payload_hash) = 64),
      received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      processed_at TIMESTAMPTZ,
      outcome TEXT CHECK (outcome IN ('applied', 'duplicate', 'stale', 'ignored', 'unchanged', 'failed'))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_webhook_inbox_received_at ON organization_webhook_inbox(received_at)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_revocation_outbox (
      intent_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      actor_id TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128),
      membership_epoch BIGINT NOT NULL CHECK (membership_epoch >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      denial_id UUID,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_attempt_at TIMESTAMPTZ NOT NULL,
      dead_letter BOOLEAN NOT NULL DEFAULT false,
      claimed_by TEXT CHECK (claimed_by IS NULL OR char_length(claimed_by) BETWEEN 1 AND 128),
      claimed_until TIMESTAMPTZ
    )
  `.execute(db);
  // Upgrade for outboxes created by the revision before claims existed (idempotent, same locked transaction).
  await sql`ALTER TABLE organization_revocation_outbox ADD COLUMN IF NOT EXISTS claimed_by TEXT`.execute(db);
  await sql`ALTER TABLE organization_revocation_outbox ADD COLUMN IF NOT EXISTS claimed_until TIMESTAMPTZ`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_revocation_outbox_due
      ON organization_revocation_outbox(next_attempt_at) WHERE denial_id IS NULL AND dead_letter = false
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS collaboration_denials (
      denial_id UUID PRIMARY KEY,
      organization_id TEXT CHECK (organization_id IS NULL OR char_length(organization_id) BETWEEN 1 AND 128),
      actor_id TEXT CHECK (actor_id IS NULL OR char_length(actor_id) BETWEEN 1 AND 128),
      scope_id UUID,
      generation BIGINT NOT NULL CHECK (generation > 0),
      fenced_at TIMESTAMPTZ NOT NULL,
      ack_deadline TIMESTAMPTZ NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'completed')),
      acknowledged_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (organization_id IS NOT NULL OR actor_id IS NOT NULL OR scope_id IS NOT NULL),
      CHECK ((state = 'completed') = (acknowledged_at IS NOT NULL))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_collaboration_denials_pending
      ON collaboration_denials(ack_deadline) WHERE state = 'pending'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS collaboration_denial_runtimes (
      denial_id UUID NOT NULL REFERENCES collaboration_denials(denial_id) ON DELETE CASCADE,
      runtime_id TEXT NOT NULL CHECK (char_length(runtime_id) BETWEEN 1 AND 128),
      acknowledged_at TIMESTAMPTZ,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_attempt_at TIMESTAMPTZ NOT NULL,
      dead_letter BOOLEAN NOT NULL DEFAULT false,
      PRIMARY KEY (denial_id, runtime_id)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_collaboration_denial_runtimes_due
      ON collaboration_denial_runtimes(next_attempt_at) WHERE acknowledged_at IS NULL AND dead_letter = false
  `.execute(db);
}
