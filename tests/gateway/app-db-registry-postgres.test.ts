import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db.js";
import { createAppRegistry, hasAppCommit, type AppRegistry } from "../../packages/gateway/src/app-db-registry.js";

const url = process.env.MATRIX_TEST_POSTGRES_URL;

/**
 * Outcome: an app update that cannot finish leaves the installed version's database rules as they
 * were. Fault: the migration ran on other pooled connections than the registry transaction, so an
 * index created before a later failure stayed (ENG-764 P1-3). Only a real pool shows it: PGlite has
 * one connection, which put the statements inside the open transaction by accident.
 */
describe.skipIf(!url)("app registration is one transaction on the real PostgreSQL driver (ENG-764 P1-3)", () => {
  let slug: string;
  let db: AppDb;
  let reader: AppDb;
  let registry: AppRegistry;
  /** Asked on another connection, as a gateway does after a restart. */
  let committedFor: (token: string) => Promise<boolean>;
  const V1 = { tasks: { columns: { title: "text" } }, tags: { columns: { label: "text" } } };
  const V2 = {
    tasks: { columns: { title: "text", due: "date" }, uniqueIndexes: ["title"] },
    lists: { columns: { name: "text" } },
    tags: { columns: { label: "text" }, uniqueIndexes: ["label"] },
  };

  beforeEach(async () => {
    if (!new URL(url!).pathname.includes("test")) throw Error("Dedicated test database required");
    slug = `reg_${randomUUID().replaceAll("-", "")}`;
    const created = createAppDb(url!);
    db = created.db;
    const second = createAppDb(url!);
    reader = second.db;
    committedFor = token => hasAppCommit(second.kysely, slug, token);
    await db.bootstrap();
    registry = createAppRegistry(db, created.kysely);
    await registry.register({ slug, name: "Todo", version: "1.0.0", tables: V1 });
  });

  afterEach(async () => {
    try { if (registry && slug) await registry.unregister(slug); }
    finally { await Promise.all([db?.destroy(), reader?.destroy()]); }
  });

  /** Read on another connection: what every other client of the owner database sees. */
  const state = async () => ({
    version: (await reader.raw("SELECT version FROM public._apps WHERE slug = $1", [slug])).rows[0]?.version,
    relations: (await reader.raw("SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename", [slug])).rows.map(row => row.tablename),
    indexes: (await reader.raw("SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname NOT LIKE '%_pkey' ORDER BY indexname", [slug])).rows.map(row => row.indexname),
    taskColumns: (await reader.raw("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'tasks' ORDER BY column_name", [slug])).rows.map(row => row.column_name),
  });

  it("a migration that fails part way leaves the installed version's schema and registry row untouched", async () => {
    await db.raw(`INSERT INTO "${slug}"."tags" (label) VALUES ('a'), ('a')`);
    const before = await state();
    expect(before).toMatchObject({ version: "1.0.0", relations: ["tags", "tasks"], indexes: [] });
    await expect(registry.register({ slug, name: "Todo", version: "2.0.0", tables: V2 })).rejects.toThrow();
    expect(await state()).toEqual(before);
    // The installed version still works as before: two tasks may share a title.
    await db.raw(`INSERT INTO "${slug}"."tasks" (title) VALUES ('same'), ('same')`);
  });

  it("a registration's commit marker exists for other connections exactly when it committed (Codex r4 P1-3)", async () => {
    const rolledBack = randomUUID();
    const kept = randomUUID();
    try {
      let during: boolean | undefined;
      await expect(registry.register({ slug, name: "Todo", version: "2.0.0", tables: V2, commitToken: rolledBack }, async () => {
        during = await committedFor(rolledBack);
        throw new Error("gateway stopped");
      })).rejects.toThrow("gateway stopped");
      expect(during).toBe(false);
      expect(await committedFor(rolledBack)).toBe(false);
      // The registry answers the same question for the running gateway (a rejected COMMIT, Codex r6).
      expect(await registry.hasCommit(slug, rolledBack)).toBe(false);

      await registry.register({ slug, name: "Todo", version: "2.0.0", tables: V2, commitToken: kept }, async () => { during = await committedFor(kept); });
      expect(during).toBe(false);
      expect(await committedFor(kept)).toBe(true);
      expect(await registry.hasCommit(slug, kept)).toBe(true);
      expect(await committedFor(rolledBack)).toBe(false);
      // The marker is the last registration's: an older token is no longer "committed and current".
      const later = randomUUID();
      await registry.register({ slug, name: "Todo", version: "2.0.1", tables: V2, commitToken: later });
      expect(await committedFor(later)).toBe(true);
    } finally {
      await db.raw("DELETE FROM public._app_commits WHERE slug = $1", [slug]); // bootstrap created the table
    }
  });

  it("nothing is visible to other connections until beforeCommit succeeded, and nothing is kept when it fails", async () => {
    const before = await state();
    let duringPublication: Awaited<ReturnType<typeof state>> | undefined;
    await expect(registry.register({ slug, name: "Todo", version: "2.0.0", tables: V2 }, async () => {
      duringPublication = await state();
      throw new Error("publication failed");
    })).rejects.toThrow("publication failed");
    expect(duringPublication).toEqual(before);
    expect(await state()).toEqual(before);

    await registry.register({ slug, name: "Todo", version: "2.0.0", tables: V2 }, async () => { duringPublication = await state(); });
    expect(duringPublication).toEqual(before);
    expect(await state()).toMatchObject({ version: "2.0.0", relations: ["lists", "tags", "tasks"], taskColumns: expect.arrayContaining(["due"]) });
    expect((await state()).indexes).toHaveLength(2);
  });
});
