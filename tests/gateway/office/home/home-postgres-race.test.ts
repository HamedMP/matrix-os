/**
 * The office home races on a real Postgres with independent connections
 * (spec 2788 §4 Linearizability). PGlite has one session, so these run only
 * when MATRIX_TEST_POSTGRES_URL names a throwaway database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";

const url = process.env.MATRIX_TEST_POSTGRES_URL;
const OWNER = "race_owner";

function connect(): Kysely<OfficeHomeDatabase> {
  return new Kysely<OfficeHomeDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 4 }) }) });
}

describe.runIf(Boolean(url))("office home on real Postgres", () => {
  let a: Kysely<OfficeHomeDatabase>;
  let b: Kysely<OfficeHomeDatabase>;

  beforeAll(() => { a = connect(); b = connect(); });
  afterAll(async () => { await a.destroy(); await b.destroy(); });
  beforeEach(async () => {
    await sql`DROP TABLE IF EXISTS office_home_items`.execute(a);
    await sql`DROP TABLE IF EXISTS office_home_schema_migrations`.execute(a);
  });

  // Fault: two first boots race on CREATE TABLE or record a version twice.
  it("applies each migration once under concurrent boots", async () => {
    const results = await Promise.all([bootstrapOfficeHomeDatabase(a), bootstrapOfficeHomeDatabase(b), bootstrapOfficeHomeDatabase(a)]);
    expect(results.flatMap((result) => result.applied)).toEqual([1]);
    expect(await a.selectFrom("office_home_schema_migrations").select("version").execute()).toEqual([{ version: 1 }]);
  });

  // Fault: two writers at the same base revision both win (lost update).
  it("of two pins on two connections at the same baseRevision exactly one wins", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const row = await new OfficeHomeRepository(a).touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", edited: false });
    for (let round = 0; round < 5; round++) {
      const current = (await new OfficeHomeRepository(a).page(OWNER, "docs", "recent", { limit: 1 })).records[0]!;
      const results = await Promise.allSettled([
        new OfficeHomeRepository(a).pin(OWNER, "docs", row.id, round % 2 === 0, current.revision),
        new OfficeHomeRepository(b).pin(OWNER, "docs", row.id, round % 2 === 0, current.revision),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason.code).toBe("conflict");
    }
  });

  // Fault: concurrent imports (two windows) insert a row twice or overwrite a live row.
  it("concurrent imports insert each row once", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const entries = Array.from({ length: 40 }, (_, i) => ({ path: `docs/f-${i}.docx`, openedAt: "2026-12-01T00:00:00.000Z" }));
    const [one, two] = await Promise.all([new OfficeHomeRepository(a).import(OWNER, "docs", entries), new OfficeHomeRepository(b).import(OWNER, "docs", entries)]);
    expect(one + two).toBe(40);
    const count = await a.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n")).executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(40);
  });

  // Fault: concurrent touches of a new path create two rows or lose a revision bump.
  it("concurrent touches of one path keep one row and count every touch", async () => {
    await bootstrapOfficeHomeDatabase(a);
    await Promise.all(Array.from({ length: 6 }, (_, i) => new OfficeHomeRepository(i % 2 ? a : b)
      .touch({ ownerId: OWNER, app: "docs", path: "docs/same.docx", source: "matrix_home", edited: false })));
    const rows = await a.selectFrom("office_home_items").select(["revision"]).execute();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.revision)).toBe(6);
  });
});
