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
import { OFFICE_HOME_MAX_PINNED } from "../../../../packages/contracts/src/office-home";

const url = process.env.MATRIX_TEST_POSTGRES_URL;
const OWNER = "race_owner";

/** Each Postgres suite works in its own schema, so suites sharing the database never drop each other's tables. */
const SCHEMA = "ws10_office_home_race";

function connect(): Kysely<OfficeHomeDatabase> {
  return new Kysely<OfficeHomeDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 4, options: `-c search_path=${SCHEMA}` }) }) });
}

describe.runIf(Boolean(url))("office home on real Postgres", () => {
  let a: Kysely<OfficeHomeDatabase>;
  let b: Kysely<OfficeHomeDatabase>;

  beforeAll(async () => {
    const setup = new pg.Client({ connectionString: url });
    await setup.connect();
    await setup.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
    await setup.end();
    a = connect(); b = connect();
  });
  afterAll(async () => { await a.destroy(); await b.destroy(); });
  beforeEach(async () => {
    await sql`DROP TABLE IF EXISTS office_home_items`.execute(a);
    await sql`DROP TABLE IF EXISTS office_home_schema_migrations`.execute(a);
  });

  // Fault: two first boots race on CREATE TABLE or record a version twice.
  it("applies each migration once under concurrent boots", async () => {
    const results = await Promise.all([bootstrapOfficeHomeDatabase(a), bootstrapOfficeHomeDatabase(b), bootstrapOfficeHomeDatabase(a)]);
    expect(results.flatMap((result) => result.applied)).toEqual([1, 2]);
    expect(await a.selectFrom("office_home_schema_migrations").select("version").orderBy("version").execute()).toEqual([{ version: 1 }, { version: 2 }]);
  });

  // Fault (Codex r10 P1 1): a removal whose COMMIT lands after its caller gave up could not be reconciled:
  // asking again answered `not_found`, whether or not the row was removed.
  it("reconciles a removal that commits after its caller gave up, by its operation id", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const row = await new OfficeHomeRepository(a).touch({ ownerId: OWNER, app: "docs", path: "docs/late-commit.docx", source: "matrix_home", edited: false });
    const opId = "7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c11";
    const commit = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const pool = new pg.Pool({ connectionString: url, max: 1, options: `-c search_path=${SCHEMA}` });
    pool.on("connect", (client) => {
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        if (typeof args[0] !== "string" || !/^commit$/i.test(args[0])) return query(...args);
        reached.resolve();
        return commit.promise.then(() => query(...args));
      };
    });
    const slow = new Kysely<OfficeHomeDatabase>({ dialect: new PostgresDialect({ pool }) });
    try {
      const first = new OfficeHomeRepository(slow).remove(OWNER, "docs", row.id, row.revision, undefined, opId);
      await reached.promise;
      // The first attempt still holds the owner/app lock: the repeat cannot tell yet, and says so.
      await expect(new OfficeHomeRepository(b).remove(OWNER, "docs", row.id, row.revision, undefined, opId)).rejects.toMatchObject({ code: "unavailable" });
      commit.resolve();
      const revision = await first;
      expect(await new OfficeHomeRepository(b).remove(OWNER, "docs", row.id, row.revision, undefined, opId)).toBe(revision);
      expect((await new OfficeHomeRepository(b).restore(OWNER, "docs", row.id, revision)).id).toBe(row.id);
    } finally {
      commit.resolve();
      await slow.destroy();
    }
  }, 15_000);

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

  // Fault: two inserts near the cap both see room and leave the list over 500 live rows.
  it("never exceeds 500 live rows under concurrent touches at the cap", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const entries = Array.from({ length: 499 }, (_, i) => ({ path: `docs/cap-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
    for (let i = 0; i < entries.length; i += 100) await new OfficeHomeRepository(a).import(OWNER, "docs", entries.slice(i, i + 100));
    await Promise.all(Array.from({ length: 6 }, (_, i) => new OfficeHomeRepository(i % 2 ? a : b)
      .touch({ ownerId: OWNER, app: "docs", path: `docs/race-${i}.docx`, source: "matrix_home", edited: false })));
    const live = await a.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n")).where("removed_at", "is", null).executeTakeFirstOrThrow();
    expect(Number(live.n)).toBe(500);
  });

  // Fault: two pins near the pin cap both see room, so the pinned rows end over the cap.
  it("never exceeds the pin cap under concurrent pins", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const entries = Array.from({ length: OFFICE_HOME_MAX_PINNED + 20 }, (_, i) => ({ path: `docs/pin-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
    for (let i = 0; i < entries.length; i += 100) await new OfficeHomeRepository(a).import(OWNER, "docs", entries.slice(i, i + 100));
    await sql`
      UPDATE office_home_items SET pinned_at = last_opened_at
      WHERE id IN (SELECT id FROM office_home_items ORDER BY last_opened_at DESC, id DESC LIMIT ${OFFICE_HOME_MAX_PINNED - 2})`.execute(a);
    const unpinned = await a.selectFrom("office_home_items").select(["id", "revision"]).where("pinned_at", "is", null).limit(8).execute();
    const results = await Promise.allSettled(unpinned.map((row, i) => new OfficeHomeRepository(i % 2 ? a : b).pin(OWNER, "docs", row.id, true, Number(row.revision))));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((result) => result.status === "rejected").map((result) => (result as PromiseRejectedResult).reason.code)).toEqual(Array.from({ length: 6 }, () => "limit"));
    expect(await new OfficeHomeRepository(a).countPinned(OWNER, "docs")).toBe(OFFICE_HOME_MAX_PINNED);
  });

  // Fault: an Undo at the cap is not serialized with the opens, so the restores and touches together leave more than 500 live rows.
  it("never exceeds 500 live rows when restores and touches race at the cap", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const entries = Array.from({ length: 500 }, (_, i) => ({ path: `docs/undo-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
    for (let i = 0; i < entries.length; i += 100) await new OfficeHomeRepository(a).import(OWNER, "docs", entries.slice(i, i + 100));
    const newest = (await new OfficeHomeRepository(a).page(OWNER, "docs", "recent", { limit: 4 })).records;
    const removed = await Promise.all(newest.map(async (row) => ({ id: row.id, revision: await new OfficeHomeRepository(a).remove(OWNER, "docs", row.id, row.revision) })));
    const results = await Promise.allSettled([
      ...removed.map((row, i) => new OfficeHomeRepository(i % 2 ? a : b).restore(OWNER, "docs", row.id, row.revision)),
      ...Array.from({ length: 6 }, (_, i) => new OfficeHomeRepository(i % 2 ? b : a)
        .touch({ ownerId: OWNER, app: "docs", path: `docs/undo-race-${i}.docx`, source: "matrix_home", edited: false })),
    ]);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(0);
    const rows = await a.selectFrom("office_home_items").select(["id", "path", "removed_at"]).execute();
    const live = rows.filter((row) => row.removed_at === null);
    expect(live).toHaveLength(500);
    // Every restored row and every opened file is on the home; the room came from the oldest rows.
    for (const row of removed) expect(live.map((entry) => entry.id)).toContain(row.id);
    for (let i = 0; i < 6; i++) expect(live.map((entry) => entry.path)).toContain(`docs/undo-race-${i}.docx`);
  });

  // Fault (Codex r8 P1 #5): a save committed at t1, reported after a removal at t2, clears the tombstone and its revision, so Undo conflicts.
  it("keeps a removal and its Undo against a late report of an earlier save; a later save brings the row back", async () => {
    await bootstrapOfficeHomeDatabase(a);
    let tick = 0;
    const clock = () => new Date(Date.UTC(2026, 11, 8, 0, 0, tick++));
    const window = new OfficeHomeRepository(a, clock);
    const reporter = new OfficeHomeRepository(b, clock);
    const save = (editedAt: Date) => reporter.touch({ ownerId: OWNER, app: "docs", path: "docs/late.docx", source: "matrix_home", intent: "save", editedAt });
    const row = await window.touch({ ownerId: OWNER, app: "docs", path: "docs/late.docx", source: "matrix_home", edited: false });
    const pinned = await window.pin(OWNER, "docs", row.id, true, row.revision);
    const t1 = clock();
    const revision = await window.remove(OWNER, "docs", row.id, pinned.revision);
    await expect(save(t1)).rejects.toMatchObject({ code: "not_found" });
    const tombstone = await a.selectFrom("office_home_items").select(["removed_at", "revision"]).where("id", "=", row.id).executeTakeFirstOrThrow();
    expect(tombstone.removed_at).not.toBeNull();
    expect(Number(tombstone.revision)).toBe(revision);
    const restored = await window.restore(OWNER, "docs", row.id, revision);
    expect(restored.pinnedAt).toBe(pinned.pinnedAt);
    await window.remove(OWNER, "docs", row.id, restored.revision);
    const back = await save(clock());
    expect(back.id).toBe(row.id);
    expect((await window.page(OWNER, "docs", "recent", { limit: 5 })).records.map((record) => record.id)).toEqual([row.id]);
  });

  // Fault (Codex r8 P1 #2): a write waits on storage with no database timeout, so its request never ends.
  it("gives up a write that cannot get the owner/app lock, as unavailable", async () => {
    await bootstrapOfficeHomeDatabase(a);
    const row = await new OfficeHomeRepository(a).touch({ ownerId: OWNER, app: "docs", path: "docs/held.docx", source: "matrix_home", edited: false });
    await b.transaction().execute(async (holder) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-office-home:${OWNER}:docs`}, 0))`.execute(holder);
      await expect(new OfficeHomeRepository(a).pin(OWNER, "docs", row.id, true, row.revision)).rejects.toMatchObject({ code: "unavailable" });
    });
    expect((await new OfficeHomeRepository(a).pin(OWNER, "docs", row.id, true, row.revision)).pinnedAt).not.toBeNull();
  }, 15_000);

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
