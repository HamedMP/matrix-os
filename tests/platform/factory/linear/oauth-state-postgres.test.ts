import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrapFactoryLinearDatabase, type FactoryLinearDatabase } from "../../../../packages/platform/src/factory/linear/database.js";
import { FactoryLinearRepository, LINEAR_OAUTH_STATES_PER_OWNER } from "../../../../packages/platform/src/factory/linear/repository.js";

// Explicitly opt in with a disposable test database; PGlite runs one session, so it cannot race two installs.
const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const postgres = postgresUrl ? describe : describe.skip;

postgres("Linear install attempts on PostgreSQL with independent pools", () => {
  const schema = `factory_linear_oauth_${randomUUID().replaceAll("-", "")}`;
  let admin: pg.Pool;
  let a: Kysely<FactoryLinearDatabase>;
  let b: Kysely<FactoryLinearDatabase>;

  function connect(application: string): Kysely<FactoryLinearDatabase> {
    const url = new URL(postgresUrl!);
    if (!url.pathname.toLowerCase().includes("test")) throw new Error("A test database is required");
    url.searchParams.set("options", `-c search_path=${schema} -c statement_timeout=5000 -c lock_timeout=4000`);
    url.searchParams.set("application_name", application);
    return new Kysely({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url.toString(), max: 8 }) }) });
  }

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: postgresUrl, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    a = connect(`${schema}_a`);
    b = connect(`${schema}_b`);
    await bootstrapFactoryLinearDatabase(a);
  });
  afterAll(async () => {
    await Promise.all([a?.destroy(), b?.destroy()]);
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  });

  it("keeps the per-owner cap when install requests arrive together", async () => {
    const repositories = [new FactoryLinearRepository(a), new FactoryLinearRepository(b)];
    const attempts = LINEAR_OAUTH_STATES_PER_OWNER + 10;
    const results = await Promise.allSettled(Array.from({ length: attempts }, (_, index) =>
      repositories[index % 2]!.createOAuthState(`race-${index}`.padEnd(64, "0"), "user_racer")));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(LINEAR_OAUTH_STATES_PER_OWNER);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "capacity" });
    }
    const open = await a.selectFrom("factory_linear_oauth_states").select("hash").where("owner_id", "=", "user_racer").execute();
    expect(open).toHaveLength(LINEAR_OAUTH_STATES_PER_OWNER);
  });
});
