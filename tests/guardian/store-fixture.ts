import { Kysely, PostgresDialect, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import pg from "pg";
import type { GuardianDatabase } from "../../packages/guardian/src/db.js";
import { runGuardianMigrations } from "../../packages/guardian/src/migrations.js";

export interface GuardianTestDb {
  db: Kysely<GuardianDatabase>;
  destroy(): Promise<void>;
}

/** A migrated PGlite database: one SQL session, so it cannot model concurrency. */
export async function createPgliteGuardianDb(): Promise<GuardianTestDb> {
  const instance = await KyselyPGlite.create();
  const db = new Kysely<GuardianDatabase>({ dialect: instance.dialect });
  await runGuardianMigrations(db);
  return { db, destroy: () => db.destroy() };
}

/** Empties every Guardian table, so one migrated database can serve a whole test file. */
export async function resetGuardianDb(db: Kysely<GuardianDatabase>): Promise<void> {
  await sql`TRUNCATE guardian_cases, guardian_memory, guardian_fleet_alerts, guardian_fleet_users, guardian_spend`.execute(db);
}

/** A migrated schema on real Postgres (MATRIX_TEST_POSTGRES_URL), dropped on destroy. */
export async function createPostgresGuardianDb(connectionString: string): Promise<GuardianTestDb> {
  const schema = `guardian_test_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
  const admin = new pg.Client({ connectionString });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString, max: 10, options: `-c search_path=${schema}` });
  const db = new Kysely<GuardianDatabase>({ dialect: new PostgresDialect({ pool }) });
  await runGuardianMigrations(db);
  return {
    db,
    destroy: async () => {
      await db.destroy();
      const cleanup = new pg.Client({ connectionString });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
