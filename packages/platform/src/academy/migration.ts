import { sql, type ColumnType } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/**
 * Spec 2796 (Studio v2 WS-18, ENG-756): published Matrix Academy certificates. Only what the owner chose to
 * publish lives here (name, track, date, lesson count); the private impact stays on their computer. Rows are
 * removed on unpublish and on account deletion (account-deletion/cleanup-data.ts).
 */
export async function migrateAcademy(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS academy_public_certificates (
      slug TEXT PRIMARY KEY CHECK (slug ~ '^[A-Za-z0-9_-]{22}$'),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      holder_name TEXT NOT NULL CHECK (length(holder_name) BETWEEN 1 AND 80),
      track_title TEXT NOT NULL CHECK (length(track_title) BETWEEN 1 AND 60),
      track_version INTEGER NOT NULL CHECK (track_version >= 1),
      lesson_count INTEGER NOT NULL CHECK (lesson_count BETWEEN 1 AND 50),
      issued_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS academy_public_certificates_owner ON academy_public_certificates (clerk_user_id)`.execute(db);

  // Academy for teams (spec 2796 §9): a track assigned to groups or people of an organization, and one row
  // per assigned person. Per-person progress exists only here, for assigned tracks (Q1).
  await sql`
    CREATE TABLE IF NOT EXISTS academy_org_assignments (
      id UUID PRIMARY KEY,
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      track_id TEXT NOT NULL CHECK (track_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
      target_label TEXT NOT NULL CHECK (char_length(target_label) <= 120),
      due_at TIMESTAMPTZ,
      note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS academy_org_assignments_org ON academy_org_assignments (organization_id, created_at DESC)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS academy_org_assignees (
      assignment_id UUID NOT NULL REFERENCES academy_org_assignments(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'finished')),
      lessons_done INTEGER NOT NULL DEFAULT 0 CHECK (lessons_done >= 0),
      finished_at TIMESTAMPTZ,
      certificate BOOLEAN NOT NULL DEFAULT false,
      PRIMARY KEY (assignment_id, actor_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS academy_org_assignees_actor ON academy_org_assignees (actor_id)`.execute(db);

  // ED-35: only an explicit operator approval entitles an organization.
  await sql`
    CREATE TABLE IF NOT EXISTS academy_org_settings (
      org_id TEXT PRIMARY KEY CHECK (char_length(org_id) BETWEEN 1 AND 128),
      entitlement TEXT NOT NULL CHECK (entitlement = 'academy_teams'),
      enabled BOOLEAN NOT NULL DEFAULT false,
      expires_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ
    )
  `.execute(db);
}

export interface AcademyOrgSettingsTable {
  org_id: string;
  entitlement: 'academy_teams';
  enabled: ColumnType<boolean, boolean | undefined, boolean>;
  expires_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  revoked_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export interface AcademyOrgAssignmentsTable {
  id: string;
  organization_id: string;
  track_id: string;
  target_label: string;
  due_at: string | null;
  note: string;
  created_by: string;
  created_at: ColumnType<string, string | undefined, never>;
}

export interface AcademyOrgAssigneesTable {
  assignment_id: string;
  actor_id: string;
  status: ColumnType<string, string | undefined, string>;
  lessons_done: ColumnType<number, number | undefined, number>;
  finished_at: string | null;
  certificate: ColumnType<boolean, boolean | undefined, boolean>;
}

export interface AcademyPublicCertificatesTable {
  slug: string;
  clerk_user_id: string;
  holder_name: string;
  track_title: string;
  track_version: number;
  lesson_count: number;
  issued_at: string;
  created_at: ColumnType<string, string | undefined, never>;
}
