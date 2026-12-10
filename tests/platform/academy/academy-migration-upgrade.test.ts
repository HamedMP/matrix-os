import { randomBytes, randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { KyselyPGlite } from 'kysely-pglite';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import type { PlatformDatabase } from '../../../packages/platform/src/db.js';
import { PLATFORM_MIGRATION_STEPS } from '../../../packages/platform/src/database/migrate.js';
import { PLATFORM_SCHEMA_REVISION } from '../../../packages/platform/src/database/migration-revision.js';
import { runPlatformStartupMigrations } from '../../../packages/platform/src/database/run-migrations.js';
import { runPlatformMigration } from '../../../packages/platform/src/migration-runner.js';
import { createAcademyTeamsEntitlementReader } from '../../../packages/platform/src/academy/team-entitlement.js';

/**
 * Spec 2796 (WS-18 Academy, ENG-756): rollout safety for Academy's platform schema.
 *
 * Fault detected: when Academy DDL was appended to core migrate.ts without bumping core gen-82,
 * startup against any existing database with recorded core gen-82 skipped the core step and left
 * academy_public_certificates, academy_org_assignments, and academy_org_assignees absent.
 * Moving Academy to its own independent migration scope installs all three tables on pre-Academy
 * core-82 (and newer preview core) databases while leaving the core marker byte-identical.
 */
const ACADEMY_TABLES = [
  'academy_org_assignees',
  'academy_org_assignments',
  'academy_org_settings',
  'academy_public_certificates',
] as const;

const ACADEMY_INDEXES = [
  'academy_org_assignees_actor',
  'academy_org_assignments_org',
  'academy_public_certificates_owner',
] as const;

const PRE_ACADEMY_CORE_82 = {
  generation: 82,
  fingerprint: '5897d35bd5eb62e26a3fa0c53bded5894038f55c75106c19a6087e58992d1b03',
} as const;
const ACADEMY_GENERATION_1 = {
  generation: 1,
  fingerprint: 'cb3f5b344be9037acc1f57fd6253e345ba0befbfc73987d99d8f5ff49574d6eb',
} as const;

interface UpgradeDbHandle {
  db: Kysely<PlatformDatabase>;
  destroy(): Promise<void>;
}

async function openUpgradeDb(usePostgres: boolean): Promise<UpgradeDbHandle> {
  if (!usePostgres) {
    const instance = await KyselyPGlite.create();
    const db = new Kysely<PlatformDatabase>({ dialect: instance.dialect });
    return { db, destroy: () => db.destroy() };
  }
  const url = process.env.MATRIX_TEST_POSTGRES_URL;
  if (!url) throw new Error('MATRIX_TEST_POSTGRES_URL is required for PostgreSQL upgrade test');
  const parsed = new URL(url);
  if (!parsed.pathname.toLowerCase().includes('test')) {
    throw new Error('MATRIX_TEST_POSTGRES_URL must name a dedicated test database');
  }
  const schema = `academy_upgrade_${randomBytes(6).toString('hex')}`;
  const adminPool = new pg.Pool({ connectionString: url, max: 1 });
  const adminDb = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({ pool: adminPool }) });
  let appDb: Kysely<PlatformDatabase> | undefined;
  let schemaCreated = false;
  try {
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(adminDb);
    schemaCreated = true;
    // Set search_path in the connection URL itself so any incoming options param cannot override it.
    const scoped = new URL(url);
    scoped.searchParams.set('options', `-c search_path=${schema} -c statement_timeout=10000 -c lock_timeout=2000`);
    const appPool = new pg.Pool({ connectionString: scoped.href, max: 2 });
    appDb = new Kysely<PlatformDatabase>({ dialect: new PostgresDialect({ pool: appPool }) });
    const current = (await sql<{ schema: string }>`SELECT current_schema() AS schema`.execute(appDb)).rows[0]?.schema;
    if (current !== schema) {
      throw new Error(`Expected isolated schema ${schema}, got ${current ?? 'null'}`);
    }
  } catch (error) {
    if (appDb) await appDb.destroy();
    if (schemaCreated) await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(adminDb);
    await adminDb.destroy();
    throw error;
  }
  return {
    db: appDb,
    destroy: async () => {
      try {
        await appDb.destroy();
      } finally {
        try {
          await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(adminDb);
        } finally {
          await adminDb.destroy();
        }
      }
    },
  };
}

async function listPresentAcademyTables(db: Kysely<PlatformDatabase>): Promise<string[]> {
  const result = await sql<{ table_name: string }>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = current_schema()
      AND table_name IN ('academy_org_assignees', 'academy_org_assignments', 'academy_org_settings', 'academy_public_certificates')
    ORDER BY table_name
  `.execute(db);
  return result.rows.map((row) => row.table_name);
}

describe.each([false, ...(process.env.MATRIX_TEST_POSTGRES_URL ? [true] : [])])(
  'academy independent migration upgrade (PostgreSQL=%s)',
  (usePostgres) => {
    it('upgrades Academy generation 1 and reads only explicit current entitlements for the exact organization', async () => {
      const handle = await openUpgradeDb(usePostgres);
      try {
        const { db } = handle;
        await runPlatformStartupMigrations(db);
        // Model the previous Academy schema while preserving every other startup marker.
        await sql`DROP TABLE academy_org_settings`.execute(db);
        await sql`UPDATE platform_schema_revisions SET generation = ${ACADEMY_GENERATION_1.generation},
          fingerprint = ${ACADEMY_GENERATION_1.fingerprint} WHERE scope = 'academy'`.execute(db);
        await runPlatformStartupMigrations(db);

        const now = new Date('2026-12-10T12:00:00.000Z');
        const read = createAcademyTeamsEntitlementReader(db, () => now);
        const org = 'org_academy_enabled';
        await expect(read(org)).resolves.toBe(false);
        await db.insertInto('academy_org_settings').values([
          { org_id: org, entitlement: 'academy_teams', enabled: true },
          { org_id: 'org_disabled', entitlement: 'academy_teams' },
          { org_id: 'org_expired', entitlement: 'academy_teams', enabled: true, expires_at: now },
          { org_id: 'org_revoked', entitlement: 'academy_teams', enabled: true, revoked_at: now },
        ]).execute();
        await expect(read(org)).resolves.toBe(true);
        await expect(db.transaction().execute((trx) => createAcademyTeamsEntitlementReader(trx, () => now)(org)))
          .resolves.toBe(true);
        for (const other of ['org_other', 'org_disabled', 'org_expired', 'org_revoked']) {
          await expect(read(other)).resolves.toBe(false);
        }
        await db.updateTable('academy_org_settings').set({ revoked_at: now }).where('org_id', '=', org).execute();
        await expect(read(org)).resolves.toBe(false);
        await runPlatformStartupMigrations(db);
        await expect(read(org)).resolves.toBe(false);
      } finally {
        await handle.destroy();
      }
    });

    it('installs Academy tables over a pre-Academy core-82 database while keeping core-82 byte-identical', async () => {
      const handle = await openUpgradeDb(usePostgres);
      try {
        const { db } = handle;
        const { ACADEMY_SCHEMA_REVISION } = await import('../../../packages/platform/src/academy/migration-revision.js');

        // 1. Seed a pre-Academy database at exact recorded core gen-82 (without Academy tables or marker).
        await runPlatformMigration(
          db,
          async (trx) => {
            for (const step of PLATFORM_MIGRATION_STEPS) {
              if (step.name !== 'academy') await step.run(trx);
            }
          },
          { revision: PRE_ACADEMY_CORE_82 },
        );

        expect(await listPresentAcademyTables(db)).toEqual([]);
        const coreBefore = (await sql<{ generation: number; fingerprint: string; applied_at: Date }>`
          SELECT generation, fingerprint, applied_at FROM platform_schema_revisions WHERE scope = 'core'
        `.execute(db)).rows;
        expect(coreBefore).toHaveLength(1);
        expect({ generation: coreBefore[0]!.generation, fingerprint: coreBefore[0]!.fingerprint }).toEqual(PRE_ACADEMY_CORE_82);
        expect(PLATFORM_SCHEMA_REVISION).toEqual(PRE_ACADEMY_CORE_82);

        // 2. Run production startup migrations over the pre-Academy core-82 database.
        await runPlatformStartupMigrations(db);

        // 3. Academy tables and their indexes must now exist.
        expect(await listPresentAcademyTables(db)).toEqual([...ACADEMY_TABLES]);
        const indexes = (await sql<{ indexname: string }>`
          SELECT indexname FROM pg_indexes
          WHERE schemaname = current_schema()
            AND tablename IN ('academy_org_assignees', 'academy_org_assignments', 'academy_public_certificates')
          ORDER BY indexname
        `.execute(db)).rows.map((row) => row.indexname);
        expect(indexes).toEqual(expect.arrayContaining([...ACADEMY_INDEXES]));

        // 4. Core marker stayed byte-identical (generation, fingerprint, applied_at), while academy marker recorded.
        const coreAfter = (await sql<{ generation: number; fingerprint: string; applied_at: Date }>`
          SELECT generation, fingerprint, applied_at FROM platform_schema_revisions WHERE scope = 'core'
        `.execute(db)).rows;
        expect(coreAfter).toEqual(coreBefore);

        const academyMarkerBefore = (await sql<{ generation: number; fingerprint: string; applied_at: Date }>`
          SELECT generation, fingerprint, applied_at FROM platform_schema_revisions WHERE scope = 'academy'
        `.execute(db)).rows;
        expect(academyMarkerBefore).toHaveLength(1);
        expect({
          generation: academyMarkerBefore[0]!.generation,
          fingerprint: academyMarkerBefore[0]!.fingerprint,
        }).toEqual(ACADEMY_SCHEMA_REVISION);

        // 5. Verify live Academy writes and ON DELETE CASCADE integrity on the upgraded tables.
        const assignmentId = randomUUID();
        await db.insertInto('academy_public_certificates').values({
          slug: 'AbCdEfGhIjKlMnOpQrStUv',
          clerk_user_id: 'user_upgrade_owner',
          holder_name: 'Sara Lindqvist',
          track_title: 'Agentic coding',
          track_version: 1,
          lesson_count: 6,
          issued_at: '2026-12-10T12:00:00.000Z',
        }).execute();
        await db.insertInto('academy_org_assignments').values({
          id: assignmentId,
          organization_id: 'org_upgrade_test',
          track_id: 'agentic-coding',
          target_label: 'Engineers',
          due_at: null,
          note: 'Before Q1',
          created_by: 'user_admin',
        }).execute();
        await db.insertInto('academy_org_assignees').values({
          assignment_id: assignmentId,
          actor_id: 'user_upgrade_owner',
        }).execute();

        // 6. Restart idempotency: second startup skips DDL, preserves data and markers.
        await runPlatformStartupMigrations(db);
        const academyMarkerAfter = (await sql<{ generation: number; fingerprint: string; applied_at: Date }>`
          SELECT generation, fingerprint, applied_at FROM platform_schema_revisions WHERE scope = 'academy'
        `.execute(db)).rows;
        expect(academyMarkerAfter).toEqual(academyMarkerBefore);

        await runPlatformMigration(
          db,
          async () => {
            throw new Error('completed academy migration must skip DDL');
          },
          { scope: 'academy', revision: ACADEMY_SCHEMA_REVISION },
        );

        await expect(
          runPlatformMigration(
            db,
            async () => undefined,
            {
              scope: 'academy',
              revision: { generation: ACADEMY_SCHEMA_REVISION.generation, fingerprint: 'conflicting-academy-branch' },
            },
          ),
        ).rejects.toThrow('Conflicting platform schema fingerprints');

        // Confirm ON DELETE CASCADE removes assignees when assignment is deleted, and cert survived restart.
        const cert = await db.selectFrom('academy_public_certificates')
          .select(['slug', 'holder_name'])
          .where('slug', '=', 'AbCdEfGhIjKlMnOpQrStUv')
          .executeTakeFirstOrThrow();
        expect(cert).toEqual({ slug: 'AbCdEfGhIjKlMnOpQrStUv', holder_name: 'Sara Lindqvist' });
        await db.deleteFrom('academy_org_assignments').where('id', '=', assignmentId).execute();
        const remainingAssignees = await db.selectFrom('academy_org_assignees')
          .selectAll()
          .where('assignment_id', '=', assignmentId)
          .execute();
        expect(remainingAssignees).toEqual([]);
      } finally {
        await handle.destroy();
      }
    });

    it('installs Academy tables alongside a newer preview core marker without modifying core', async () => {
      const handle = await openUpgradeDb(usePostgres);
      try {
        const { db } = handle;
        const newerCore = { generation: PLATFORM_SCHEMA_REVISION.generation + 1, fingerprint: 'preview-newer-core' };
        await runPlatformMigration(
          db,
          async (trx) => {
            for (const step of PLATFORM_MIGRATION_STEPS) {
              if (step.name !== 'academy') await step.run(trx);
            }
          },
          { revision: newerCore },
        );
        expect(await listPresentAcademyTables(db)).toEqual([]);

        await runPlatformStartupMigrations(db);

        expect(await listPresentAcademyTables(db)).toEqual([...ACADEMY_TABLES]);
        const coreMarker = (await sql<{ generation: number; fingerprint: string }>`
          SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'core'
        `.execute(db)).rows;
        expect(coreMarker).toEqual([newerCore]);
      } finally {
        await handle.destroy();
      }
    });

    it('rolls back a failed Academy migration without leaving tables or altering core', async () => {
      const handle = await openUpgradeDb(usePostgres);
      try {
        const { db } = handle;
        await runPlatformMigration(db, async () => undefined, { revision: PRE_ACADEMY_CORE_82 });
        await expect(
          runPlatformMigration(
            db,
            async (trx) => {
              await sql`CREATE TABLE academy_rollback_probe (id TEXT PRIMARY KEY)`.execute(trx);
              throw new Error('simulated academy ddl failure');
            },
            { scope: 'academy', revision: { generation: 1, fingerprint: 'rollback-test' } },
          ),
        ).rejects.toThrow('simulated academy ddl failure');

        const probe = (await sql<{ name: string | null }>`
          SELECT to_regclass('academy_rollback_probe')::text AS name
        `.execute(db)).rows[0]?.name;
        expect(probe).toBeNull();
        const markers = (await sql<{ scope: string; generation: number }>`
          SELECT scope, generation FROM platform_schema_revisions ORDER BY scope
        `.execute(db)).rows;
        expect(markers).toEqual([{ scope: 'core', generation: PRE_ACADEMY_CORE_82.generation }]);
      } finally {
        await handle.destroy();
      }
    });
  },
);
