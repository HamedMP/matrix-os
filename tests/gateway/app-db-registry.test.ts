import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db.js";
import { createAppRegistry, type AppRegistry } from "../../packages/gateway/src/app-db-registry.js";
import { appRegistryIncarnation } from "../../packages/gateway/src/collaboration/app-incarnation.js";
import { KyselyPGlite } from "kysely-pglite";

describe("AppRegistry", () => {
  let db: AppDb;
  let registry: AppRegistry;
  let instance: InstanceType<typeof KyselyPGlite>;

  beforeEach(async () => {
    instance = await KyselyPGlite.create();
    const created = createAppDb({ dialect: instance.dialect });
    db = created.db;
    await db.bootstrap();
    registry = createAppRegistry(db, created.kysely);
  });

  afterEach(async () => {
    await db.raw("DROP SCHEMA IF EXISTS todo CASCADE");
    await db.raw("DROP SCHEMA IF EXISTS notes CASCADE");
    await db.raw("DELETE FROM public._apps");
    await db.destroy();
  });

  it("registers an app with schema and tables", async () => {
    await registry.register({
      slug: "todo",
      name: "Todo",
      tables: {
        tasks: {
          columns: { title: "text", done: "boolean", due: "timestamptz" },
          indexes: ["due"],
          uniqueIndexes: ["title"],
        },
      },
    });

    const app = await registry.get("todo");
    expect(app).toBeDefined();
    expect(app!.name).toBe("Todo");
    expect(typeof app!.created_at).toBe("string");
    expect(app!.tables).toHaveProperty("tasks");
    expect(app!.tables.tasks.uniqueIndexes).toEqual(["title"]);
  });

  it("gives a new registration identity after unregister and same-slug reinstall", async () => {
    await registry.register({ slug: "todo", name: "Todo", tables: {} });
    const original = await registry.get("todo");
    expect(original).not.toBeNull();
    const first = appRegistryIncarnation(original!);
    await registry.register({ slug: "todo", name: "Todo v2", tables: {} });
    expect(appRegistryIncarnation((await registry.get("todo"))!)).toBe(first);
    await registry.unregister("todo");
    await registry.register({ slug: "todo", name: "Reinstalled", tables: {} });
    expect(appRegistryIncarnation((await registry.get("todo"))!)).not.toBe(first);
  });

  it("provisions unique indexes declared in app schemas", async () => {
    await registry.register({
      slug: "todo",
      name: "Todo",
      tables: {
        tasks: {
          columns: { title: "text" },
          uniqueIndexes: ["title"],
        },
      },
    });

    await db.raw('INSERT INTO "todo"."tasks" (title) VALUES ($1)', ["Inbox"]);
    await expect(db.raw('INSERT INTO "todo"."tasks" (title) VALUES ($1)', ["Inbox"])).rejects.toThrow();
  });

  describe("a registration is one transaction (ENG-764 P1-3)", () => {
    const V1 = { tasks: { columns: { title: "text" } }, tags: { columns: { label: "text" } } };
    // tasks and lists migrate; tags cannot (two rows already share a label).
    const V2 = {
      tasks: { columns: { title: "text", due: "date" }, uniqueIndexes: ["title"] },
      lists: { columns: { name: "text" } },
      tags: { columns: { label: "text" }, uniqueIndexes: ["label"] },
    };
    const state = async () => ({
      version: (await registry.get("todo"))?.version,
      tables: (await registry.get("todo"))?.tables,
      relations: (await db.raw("SELECT tablename FROM pg_tables WHERE schemaname = 'todo' ORDER BY tablename")).rows.map(row => row.tablename),
      indexes: (await db.raw("SELECT indexname FROM pg_indexes WHERE schemaname = 'todo' AND indexname NOT LIKE '%_pkey' ORDER BY indexname")).rows.map(row => row.indexname),
      taskColumns: (await db.raw("SELECT column_name FROM information_schema.columns WHERE table_schema = 'todo' AND table_name = 'tasks' ORDER BY column_name")).rows.map(row => row.column_name),
    });
    beforeEach(async () => {
      await registry.register({ slug: "todo", name: "Todo", version: "1.0.0", tables: V1 });
    });

    it("a migration that fails part way leaves the previous version's schema and registry row untouched", async () => {
      await db.raw(`INSERT INTO "todo"."tags" (label) VALUES ('a'), ('a')`);
      const before = await state();
      await expect(registry.register({ slug: "todo", name: "Todo", version: "2.0.0", tables: V2 })).rejects.toThrow();
      expect(await state()).toEqual(before);
      expect(before).toMatchObject({ version: "1.0.0", relations: ["tags", "tasks"], indexes: [] });
      // The installed version still works as before: two tasks may share a title.
      await db.raw(`INSERT INTO "todo"."tasks" (title) VALUES ('same'), ('same')`);
    });

    it("runs beforeCommit once the tables exist, and commits nothing when it fails", async () => {
      const before = await state();
      const beforeCommit = vi.fn(async () => { throw new Error("publication failed"); });
      await expect(registry.register({ slug: "todo", name: "Todo", version: "2.0.0", tables: V2 }, beforeCommit)).rejects.toThrow("publication failed");
      expect(beforeCommit).toHaveBeenCalledOnce();
      expect(await state()).toEqual(before);
    });

    it("commits the migration and the registry row together after beforeCommit succeeds", async () => {
      const beforeCommit = vi.fn(async () => undefined);
      await registry.register({ slug: "todo", name: "Todo", version: "2.0.0", tables: V2 }, beforeCommit);
      expect(beforeCommit).toHaveBeenCalledOnce();
      expect(await state()).toMatchObject({
        version: "2.0.0", relations: ["lists", "tags", "tasks"],
        indexes: ["uidx_todo_tags_label", "uidx_todo_tasks_title"], taskColumns: expect.arrayContaining(["due", "title"]),
      });
    });
  });

  it("creates Postgres schema and tables on register", async () => {
    await registry.register({
      slug: "todo",
      name: "Todo",
      tables: {
        tasks: {
          columns: { title: "text", done: "boolean" },
        },
      },
    });

    const schemas = await db.raw(
      "SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'todo'",
    );
    expect(schemas.rows).toHaveLength(1);

    const cols = await db.raw(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'todo' AND table_name = 'tasks'",
    );
    const colNames = cols.rows.map((r) => r.column_name);
    expect(colNames).toContain("id");
    expect(colNames).toContain("title");
    expect(colNames).toContain("done");
  });

  it("lists all registered apps", async () => {
    await registry.register({ slug: "todo", name: "Todo", tables: {} });
    await registry.register({ slug: "notes", name: "Notes", tables: {} });

    const apps = await registry.listApps();
    expect(apps).toHaveLength(2);
    expect(apps.map((a) => a.slug).sort()).toEqual(["notes", "todo"]);
  });

  it("returns schema info for agent introspection", async () => {
    await registry.register({
      slug: "todo",
      name: "Todo",
      tables: {
        tasks: {
          columns: { title: "text", done: "boolean", due: "timestamptz" },
          indexes: ["due"],
        },
      },
    });

    const schema = await registry.getSchema("todo");
    expect(schema).toHaveProperty("tasks");
    expect(schema.tasks.columns).toHaveProperty("title");
  });

  it("unregisters an app and drops schema", async () => {
    await registry.register({ slug: "todo", name: "Todo", tables: {} });
    await registry.unregister("todo");

    const app = await registry.get("todo");
    expect(app).toBeNull();

    const schemas = await db.raw(
      "SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'todo'",
    );
    expect(schemas.rows).toHaveLength(0);
  });

  it("upserts on re-register", async () => {
    await registry.register({ slug: "todo", name: "Todo v1", version: "1.0.0", tables: {} });
    await registry.register({ slug: "todo", name: "Todo v2", version: "2.0.0", tables: {} });

    const apps = await registry.listApps();
    expect(apps).toHaveLength(1);
    expect(apps[0].name).toBe("Todo v2");
    expect(apps[0].version).toBe("2.0.0");
    expect(apps[0].installed_version).toBe("1.0.0");
  });

  it("returns null for non-existent app", async () => {
    const app = await registry.get("nonexistent");
    expect(app).toBeNull();
  });

  it("getSchema throws for non-existent app", async () => {
    await expect(registry.getSchema("nonexistent")).rejects.toThrow(/not found/i);
  });
});
