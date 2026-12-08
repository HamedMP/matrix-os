import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db.js";
import { createAppRegistry } from "../../packages/gateway/src/app-db-registry.js";

/**
 * Outcome: every unique rule an app declares is enforced after an install or update.
 * Fault (ENG-764 Codex r5 P1-4): index names were schema + table + column joined, PostgreSQL cut
 * them to 63 bytes, two declared columns got the same name, and `IF NOT EXISTS` skipped the second
 * index without an error: duplicates were accepted in a column declared unique.
 */
describe("declared indexes are created whatever their generated names would be", () => {
  const schema = "long_app";
  let db: AppDb;
  let registry: ReturnType<typeof createAppRegistry>;

  beforeEach(async () => {
    const instance = await KyselyPGlite.create();
    const created = createAppDb({ dialect: instance.dialect });
    db = created.db;
    registry = createAppRegistry(db, created.kysely);
    await db.bootstrap();
    await db.createAppSchema(schema);
  });
  afterEach(async () => { await db.destroy(); });

  const indexes = async (table: string) => (await db.raw(
    "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname NOT LIKE '%_pkey' ORDER BY indexname", [schema, table],
  )).rows as { indexname: string; indexdef: string }[];
  const insertTwice = (table: string, column: string) => db.raw(`INSERT INTO "${schema}"."${table}" ("${column}") VALUES ('same'), ('same')`);

  const table = `t${"a".repeat(40)}`;
  const one = `${"c".repeat(30)}_one`;
  const two = `${"c".repeat(30)}_two`;

  it("two unique columns whose old names were the same after 63 bytes are both unique", async () => {
    await db.createTable(schema, table, { [one]: "text", [two]: "text" }, undefined, [one, two]);
    await expect(insertTwice(table, one)).rejects.toThrow(/unique/i);
    await expect(insertTwice(table, two)).rejects.toThrow(/unique/i);
    const created = await indexes(table);
    expect(created).toHaveLength(2);
    for (const index of created) expect(Buffer.byteLength(index.indexname)).toBeLessThanOrEqual(63);
  });

  it("the same holds in the registry's transaction (a Store install or update)", async () => {
    await registry.register({ slug: schema, name: "Long", version: "1.0.0", tables: { [table]: { columns: { [one]: "text", [two]: "text" }, indexes: [one, two], uniqueIndexes: [one, two] } } });
    await expect(insertTwice(table, two)).rejects.toThrow(/unique/i);
    expect(await indexes(table)).toHaveLength(4);
  });

  it("an install from before keeps the index it has: nothing is renamed, dropped or created twice", async () => {
    await db.createTable(schema, "tasks", { title: "text" }, ["title"], ["title"]);
    const before = await indexes("tasks");
    expect(before.map(index => index.indexname)).toEqual(["idx_long_app_tasks_title", "uidx_long_app_tasks_title"]);
    // The index an earlier version created under the long name, as PostgreSQL stored it (cut to 63 bytes).
    await db.createTable(schema, table, { [one]: "text" });
    await db.raw(`CREATE UNIQUE INDEX "uidx_${schema}_${table}_${one}" ON "${schema}"."${table}" ("${one}")`);
    const legacy = await indexes(table);
    expect(legacy).toHaveLength(1);

    await db.createTable(schema, "tasks", { title: "text" }, ["title"], ["title"]);
    await db.createTable(schema, table, { [one]: "text", [two]: "text" }, undefined, [one, two]);
    expect(await indexes("tasks")).toEqual(before);
    const after = await indexes(table);
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(legacy[0]);
    await expect(insertTwice(table, two)).rejects.toThrow(/unique/i);
  });

  it("an index that has the name but not the declared definition does not stand in for it", async () => {
    // Another table's column: the joined names are the same ("b_c" + "d" and "b" + "c_d").
    await db.createTable(schema, "b_c", { d: "text" }, undefined, ["d"]);
    await db.createTable(schema, "b", { c_d: "text" }, undefined, ["c_d"]);
    await expect(insertTwice("b", "c_d")).rejects.toThrow(/unique/i);
    await expect(insertTwice("b_c", "d")).rejects.toThrow(/unique/i);
    // A plain index under the name the unique one would take: the column is still made unique.
    await db.createTable(schema, "notes", { title: "text" });
    await db.raw(`CREATE INDEX "uidx_long_app_notes_title" ON "${schema}"."notes" ("title")`);
    await db.createTable(schema, "notes", { title: "text" }, undefined, ["title"]);
    await expect(insertTwice("notes", "title")).rejects.toThrow(/unique/i);
  });
});
