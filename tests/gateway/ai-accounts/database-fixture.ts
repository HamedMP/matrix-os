import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import pg from "pg";

export async function createAccountTestDatabase() {
  const nativeUrl = process.env.MATRIX_TEST_POSTGRES_URL;
  if (!nativeUrl) {
    const pglite = await KyselyPGlite.create();
    const db = new Kysely<any>({ dialect: pglite.dialect });
    return { db, close: () => db.destroy() };
  }
  const address = new URL(nativeUrl);
  if (!["127.0.0.1", "localhost"].includes(address.hostname) || !address.pathname.includes("test")) {
    throw new Error("Disposable loopback PostgreSQL is required");
  }
  const schema = "account_test_" + randomUUID().replaceAll("-", "");
  address.searchParams.set("options", `-c search_path=${schema}`);
  const db = new Kysely<any>({ dialect: new PostgresDialect({
    pool: new pg.Pool({ connectionString: address.toString(),
      max: 3, connectionTimeoutMillis: 5_000, statement_timeout: 5_000 }),
  }) });
  try {
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(db);
    const result = await sql<{ schema: string }>`SELECT current_schema() AS schema`.execute(db);
    if (result.rows[0]?.schema !== schema) throw new Error("Account test database search path did not isolate the run");
  } catch (error) {
    await db.destroy();
    throw error;
  }
  return { db, async close() {
    try { await sql`DROP SCHEMA ${sql.id(schema)} CASCADE`.execute(db); }
    finally { await db.destroy(); }
  } };
}
