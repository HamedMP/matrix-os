/**
 * WS-11 Team tables (spec 2789 §7, layer A2): groups, group members, invites,
 * invite redemptions and organization settings. Expand-only DDL under the
 * `team-org` migration scope; bump TEAM_ORG_SCHEMA_REVISION whenever it changes.
 * Groups are platform data (Clerk has no groups). Invite codes are stored only
 * as their SHA-256.
 */
import { sql, type ColumnType, type Generated, type Kysely, type Transaction } from "kysely";
import { runPlatformMigration } from "../migration-runner.js";
import type { OrganizationPlatformDatabase } from "../organizations/database.js";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export type TeamInviteKind = "email" | "link" | "fde";
export type TeamInviteState = "pending" | "revoked" | "expired" | "exhausted";
export type TeamRedemptionState = "joined" | "awaiting_approval" | "awaiting_upstream" | "denied" | "failed";

export interface OrganizationGroupsTable {
  group_id: string;
  organization_id: string;
  name: string;
  revision: Generated<number>;
  created_by: string;
  created_at: Timestamp;
  deleted_at: NullableTimestamp;
}

export interface OrganizationGroupMembersTable {
  group_id: string;
  actor_id: string;
  membership_id: ColumnType<string | null, string | null | undefined, string | null>;
  added_by: string;
  added_at: Timestamp;
}

export interface OrganizationInvitesTable {
  invite_id: string;
  organization_id: string;
  kind: TeamInviteKind;
  email_lower: string | null;
  code_hash: Buffer;
  code_preview: string;
  role: "org:admin" | "org:member";
  group_ids: ColumnType<string[], string[] | undefined, string[]>;
  require_approval: Generated<boolean>;
  max_uses: number;
  use_count: Generated<number>;
  clerk_invitation_id: string | null;
  clerk_updated_at: NullableTimestamp;
  clerk_accepted_at: NullableTimestamp;
  accepted_actor_id: ColumnType<string | null, string | null | undefined, string | null>;
  state: TeamInviteState;
  created_by: string;
  created_at: Timestamp;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
  revision: Generated<number>;
}

export interface OrganizationInviteRedemptionsTable {
  invite_id: string;
  actor_id: string;
  state: TeamRedemptionState;
  attempts: Generated<number>;
  decided_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  /** Bumped on every state change; an admin decision applies only at the revision it read. */
  revision: Generated<number>;
  /** Clerk's id of the one membership this join stands on (set when it becomes `joined`). */
  membership_id: ColumnType<string | null, string | null | undefined, string | null>;
  teams_pending: Generated<boolean>;
  link_creation_confirmed: Generated<boolean>;
}

/** Clerk invitation revokes requested by Matrix and awaiting delivery. */
export interface OrganizationClerkCleanupsTable {
  cleanup_id: Generated<string>;
  organization_id: string;
  kind: Generated<"revoke_invitation">;
  target_id: string;
  /** `failed`: Clerk never confirmed it (gave up, or refused for good). The row stays as that record. */
  state: Generated<"pending" | "failed">;
  attempts: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface OrganizationSettingsTable {
  organization_id: string;
  release_approval: Generated<boolean>;
  members_update_skills: Generated<boolean>;
  revision: Generated<number>;
}

export interface OrganizationAuditTable {
  entry_id: Generated<string>;
  organization_id: string;
  actor_kind: "person" | "app" | "agent" | "system";
  actor_id: string;
  action: string;
  subject_ref: string;
  detail: ColumnType<unknown, string, string>;
  created_at: Generated<Date>;
}

export type AccessRequestKind = "app_access" | "new_invite";
/** `approving` (app access only): the owner approved; `approved` follows once the org audience is on. */
export type AccessRequestState = "pending" | "approving" | "approved" | "denied" | "expired";

export interface OrganizationAccessRequestsTable {
  request_id: string;
  organization_id: string;
  kind: AccessRequestKind;
  subject_ref: string;
  requester_actor_id: string | null;
  requester_email: string | null;
  requested_level: string | null;
  message: string | null;
  state: AccessRequestState;
  expires_at: Timestamp;
  decided_by: string | null;
  created_at: Timestamp;
  revision: Generated<number>;
  /** Times the platform asked the owner's computer to turn the org audience on for this approval. */
  activation_attempts: Generated<number>;
}

export interface TeamOrgDatabase extends OrganizationPlatformDatabase {
  organization_access_requests: OrganizationAccessRequestsTable;
  organization_audit: OrganizationAuditTable;
  organization_clerk_cleanups: OrganizationClerkCleanupsTable;
  organization_groups: OrganizationGroupsTable;
  organization_group_members: OrganizationGroupMembersTable;
  organization_invites: OrganizationInvitesTable;
  organization_invite_redemptions: OrganizationInviteRedemptionsTable;
  organization_settings: OrganizationSettingsTable;
}

export const TEAM_ORG_SCHEMA_REVISION = {
  generation: 16,
  fingerprint: "ws11-team-org-c0-link-provenance-v16",
} as const;

export async function bootstrapTeamOrgDatabase(db: Kysely<TeamOrgDatabase>): Promise<void> {
  await runPlatformMigration(db, (transaction) => createTeamOrgTables(transaction), {
    scope: "team-org",
    revision: TEAM_ORG_SCHEMA_REVISION,
  });
}

async function createTeamOrgTables(db: Transaction<TeamOrgDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS organization_groups (
      group_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      deleted_at TIMESTAMPTZ
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_groups_live_name
      ON organization_groups(organization_id, lower(name)) WHERE deleted_at IS NULL
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_group_members (
      group_id UUID NOT NULL REFERENCES organization_groups(group_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128),
      added_by TEXT NOT NULL CHECK (char_length(added_by) BETWEEN 1 AND 128),
      added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (group_id, actor_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_organization_group_members_actor ON organization_group_members(actor_id)`.execute(db);
  await sql`ALTER TABLE organization_group_members ADD COLUMN IF NOT EXISTS membership_id TEXT`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_invites (
      invite_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      kind TEXT NOT NULL CHECK (kind IN ('email', 'link', 'fde')),
      email_lower TEXT CHECK (email_lower IS NULL OR char_length(email_lower) BETWEEN 3 AND 320),
      code_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
      code_preview TEXT NOT NULL CHECK (char_length(code_preview) = 4),
      role TEXT NOT NULL CHECK (role IN ('org:admin', 'org:member')),
      group_ids UUID[] NOT NULL DEFAULT '{}' CHECK (cardinality(group_ids) <= 5),
      require_approval BOOLEAN NOT NULL DEFAULT false,
      max_uses INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 500),
      use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0 AND use_count <= max_uses),
      clerk_invitation_id TEXT CHECK (clerk_invitation_id IS NULL OR char_length(clerk_invitation_id) BETWEEN 1 AND 128),
      state TEXT NOT NULL CHECK (state IN ('pending', 'revoked', 'expired', 'exhausted')),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      CHECK ((kind = 'link') = (email_lower IS NULL))
    )
  `.execute(db);
  await sql`DROP INDEX IF EXISTS uq_organization_invites_pending_email`.execute(db);
  await sql`ALTER TABLE organization_invites ADD COLUMN IF NOT EXISTS clerk_updated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS clerk_accepted_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS accepted_actor_id TEXT`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_invites_clerk_id
    ON organization_invites(clerk_invitation_id)`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_invites_org_created
      ON organization_invites(organization_id, created_at DESC)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_invites_pending_expiry
      ON organization_invites(expires_at) WHERE state = 'pending'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_invite_redemptions (
      invite_id UUID NOT NULL REFERENCES organization_invites(invite_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128),
      state TEXT NOT NULL CHECK (state IN ('joined', 'awaiting_approval', 'awaiting_upstream', 'denied', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      decided_by TEXT CHECK (decided_by IS NULL OR char_length(decided_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (invite_id, actor_id)
    )
  `.execute(db);
  await sql`ALTER TABLE organization_invite_redemptions ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1
    CHECK (revision > 0)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_clerk_cleanups (
      cleanup_id BIGSERIAL PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      kind TEXT NOT NULL CHECK (kind IN ('revoke_invitation', 'remove_membership')),
      target_id TEXT NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 128),
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`ALTER TABLE organization_invite_redemptions ADD COLUMN IF NOT EXISTS membership_id TEXT,
    ADD COLUMN IF NOT EXISTS teams_pending BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS link_creation_confirmed BOOLEAN NOT NULL DEFAULT false,
    DROP COLUMN IF EXISTS first_claimed_at, DROP COLUMN IF EXISTS member_at_first_claim`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_organization_redemptions_pending_teams
    ON organization_invite_redemptions (membership_id) WHERE teams_pending`.execute(db);
  // Older email attempts must never run the link create-membership worker.
  await sql`UPDATE organization_invite_redemptions r SET state = 'failed', revision = r.revision + 1
    FROM organization_invites i WHERE i.invite_id = r.invite_id AND i.kind <> 'link'
      AND r.state IN ('awaiting_upstream', 'awaiting_approval')`.execute(db);
  await sql`DELETE FROM organization_clerk_cleanups WHERE kind <> 'revoke_invitation'`.execute(db);
  await sql`ALTER TABLE organization_clerk_cleanups DROP CONSTRAINT IF EXISTS organization_clerk_cleanups_kind_check,
    DROP COLUMN IF EXISTS membership_id, DROP COLUMN IF EXISTS created_since, DROP COLUMN IF EXISTS invite_id,
    DROP COLUMN IF EXISTS observed_membership_id, DROP COLUMN IF EXISTS review_revision, DROP COLUMN IF EXISTS review_resolution,
    ALTER COLUMN kind SET DEFAULT 'revoke_invitation'`.execute(db);
  await sql`ALTER TABLE organization_clerk_cleanups ADD CONSTRAINT organization_clerk_cleanups_kind_check
    CHECK (kind = 'revoke_invitation')`.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_clerk_cleanups_pending
      ON organization_clerk_cleanups(organization_id, kind, target_id) WHERE state = 'pending'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_clerk_cleanups_due
      ON organization_clerk_cleanups(updated_at) WHERE state = 'pending'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_audit (
      entry_id BIGSERIAL PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('person', 'app', 'agent', 'system')),
      actor_id TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128),
      action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 64),
      subject_ref TEXT NOT NULL CHECK (char_length(subject_ref) BETWEEN 1 AND 256),
      detail JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(detail::text) <= 4096),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_organization_audit_org_created ON organization_audit(organization_id, created_at DESC)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_access_requests (
      request_id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      kind TEXT NOT NULL CHECK (kind IN ('app_access', 'new_invite')),
      subject_ref TEXT NOT NULL CHECK (char_length(subject_ref) BETWEEN 1 AND 256),
      requester_actor_id TEXT CHECK (requester_actor_id IS NULL OR char_length(requester_actor_id) BETWEEN 1 AND 128),
      requester_email TEXT CHECK (requester_email IS NULL OR char_length(requester_email) BETWEEN 3 AND 320),
      requested_level TEXT CHECK (requested_level IS NULL OR requested_level IN ('view', 'use', 'edit', 'own')),
      message TEXT CHECK (message IS NULL OR char_length(message) <= 280),
      state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'denied', 'expired')),
      expires_at TIMESTAMPTZ NOT NULL,
      decided_by TEXT CHECK (decided_by IS NULL OR char_length(decided_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      CHECK (requester_actor_id IS NOT NULL OR requester_email IS NOT NULL)
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_access_requests_pending
      ON organization_access_requests(kind, subject_ref, coalesce(requester_actor_id, requester_email)) WHERE state = 'pending'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_access_requests_email_created
      ON organization_access_requests(requester_email, created_at)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_access_requests_subject_created
      ON organization_access_requests(subject_ref, created_at)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS organization_settings (
      organization_id TEXT PRIMARY KEY CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      release_approval BOOLEAN NOT NULL DEFAULT false,
      members_update_skills BOOLEAN NOT NULL DEFAULT false,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
    )
  `.execute(db);
  await addAccessApprovalActivation(db);
  await addMembershipHardening(db);
}

async function addMembershipHardening(db: Transaction<TeamOrgDatabase>): Promise<void> {
  // A pre-C0 team place may belong to a prior membership. Bind only where a
  // redemption recorded that exact membership and still matches the active projection.
  await sql`
    UPDATE organization_group_members gm SET membership_id = m.membership_id
    FROM organization_groups g, organization_memberships m
    WHERE gm.membership_id IS NULL AND g.group_id = gm.group_id AND m.organization_id = g.organization_id
      AND m.actor_id = gm.actor_id AND m.state = 'active' AND EXISTS (
        SELECT 1 FROM organization_invite_redemptions r JOIN organization_invites i ON i.invite_id = r.invite_id
        WHERE i.organization_id = g.organization_id AND gm.group_id = ANY(i.group_ids)
          AND r.actor_id = gm.actor_id AND r.state = 'joined' AND r.membership_id = m.membership_id
          AND (i.kind <> 'link' OR r.link_creation_confirmed)
          AND r.updated_at = gm.added_at)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_groups_deleted
      ON organization_groups(deleted_at) WHERE deleted_at IS NOT NULL
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_organization_audit_created ON organization_audit(created_at)`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_organization_invite_redemptions_awaiting_approval
      ON organization_invite_redemptions(updated_at) WHERE state = 'awaiting_approval'
  `.execute(db);
  await canonicalizeAccessRequestScopes(db);
}

/**
 * App-access requests used to be stored under the scope id as the client sent it, so one app could
 * hold requests under several spellings of the same UUID. This moves them all to the lower-case id
 * the collaboration directory uses. A person with pending requests under more than one spelling
 * keeps the oldest; the later ones are expired first, so the one-pending-request index still holds.
 * Safe to repeat: a second run finds nothing to change.
 */
async function canonicalizeAccessRequestScopes(db: Transaction<TeamOrgDatabase>): Promise<void> {
  await sql`
    UPDATE organization_access_requests r SET state = 'expired', revision = r.revision + 1
    WHERE r.kind = 'app_access' AND r.state = 'pending' AND EXISTS (
      SELECT 1 FROM organization_access_requests o
      WHERE o.kind = 'app_access' AND o.state = 'pending' AND o.request_id <> r.request_id
        AND lower(o.subject_ref) = lower(r.subject_ref)
        AND coalesce(o.requester_actor_id, o.requester_email) = coalesce(r.requester_actor_id, r.requester_email)
        AND (o.created_at, o.request_id) < (r.created_at, r.request_id))
  `.execute(db);
  await sql`
    UPDATE organization_access_requests SET subject_ref = lower(subject_ref)
    WHERE kind = 'app_access' AND subject_ref <> lower(subject_ref)
  `.execute(db);
}

/**
 * Layer B2 (generation 8): an approved app-access request is `approving` until the owner's computer
 * has turned the org audience on. Expand-only: one more allowed state and a retry counter.
 */
async function addAccessApprovalActivation(db: Transaction<TeamOrgDatabase>): Promise<void> {
  await sql`ALTER TABLE organization_access_requests DROP CONSTRAINT IF EXISTS organization_access_requests_state_check`.execute(db);
  await sql`
    ALTER TABLE organization_access_requests ADD CONSTRAINT organization_access_requests_state_check
      CHECK (state IN ('pending', 'approving', 'approved', 'denied', 'expired'))
  `.execute(db);
  await sql`
    ALTER TABLE organization_access_requests ADD COLUMN IF NOT EXISTS activation_attempts INTEGER NOT NULL DEFAULT 0
      CHECK (activation_attempts >= 0)
  `.execute(db);
}
