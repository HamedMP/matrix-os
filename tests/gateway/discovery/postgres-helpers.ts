import { randomBytes } from "node:crypto";
import { Kysely, PostgresDialect, sql, type PostgresDialectConfig } from "kysely";
import pg from "pg";

export const POSTGRES_URL = process.env.MATRIX_TEST_POSTGRES_URL;

/** A throwaway schema on the disposable test database; every connection uses it. */
export async function createPostgresSchema() {
  const schema = `ws12_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Pool({ connectionString: POSTGRES_URL, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pools: pg.Pool[] = [];
  const connect = (max = 4, onCreateConnection?: PostgresDialectConfig["onCreateConnection"]) => {
    const pool = new pg.Pool({ connectionString: POSTGRES_URL, max, options: `-c search_path=${schema}` });
    pools.push(pool);
    return new Kysely<any>({ dialect: new PostgresDialect({ pool, onCreateConnection }) });
  };
  return {
    schema,
    connect,
    async destroy(...dbs: Kysely<any>[]) {
      for (const db of dbs) await db.destroy();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}

export { sql };
