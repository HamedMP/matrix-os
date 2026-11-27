import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { sql, type Kysely } from "kysely";
import { createAppDb, type AppDb } from "../../packages/gateway/src/app-db.js";
import { AppCatalogStateRepository } from "../../packages/gateway/src/app-manager/catalog-state-repository.js";

describe("app catalog state repository", () => {
  let db: AppDb;
  let kysely: Kysely<any>;
  let now: Date;
  let repository: AppCatalogStateRepository;

  beforeEach(async () => {
    const instance = await KyselyPGlite.create();
    const created = createAppDb({ dialect: instance.dialect });
    db = created.db;
    kysely = created.kysely;
    await db.bootstrap();
    now = new Date("2026-11-27T12:00:00.000Z");
    repository = new AppCatalogStateRepository(kysely, () => now);
    await repository.bootstrap();
  });

  afterEach(async () => { await db.destroy(); });

  it("creates both owner tables idempotently and rejects unknown activity sources", async () => {
    await repository.bootstrap();
    await expect(sql`INSERT INTO public.app_activity_daily (app_slug, day, source, opens)
      VALUES ('notes', '2026-11-27', 'org', 1)`.execute(kysely)).rejects.toThrow();
    await expect(sql`INSERT INTO public.app_catalog_state (app_slug, first_seen_at)
      VALUES ('Bad Slug', now())`.execute(kysely)).rejects.toThrow();
  });

  it("prunes activity older than the 400 day retention window at bootstrap", async () => {
    await sql`INSERT INTO public.app_activity_daily (app_slug, day, source, opens) VALUES
      ('notes', '2025-10-22', 'owner', 4), ('notes', '2025-10-23', 'owner', 2)`.execute(kysely);
    await repository.bootstrap();
    const rows = await sql<{ day: string }>`SELECT day::text AS day FROM public.app_activity_daily`.execute(kysely);
    expect(rows.rows.map((row) => row.day)).toEqual(["2025-10-23"]);
  });

  it("records first-seen once and backfills from the earliest of manifest birthtime and _apps.created_at", async () => {
    await sql`INSERT INTO public._apps (slug, name, created_at) VALUES ('notes', 'Notes', '2026-03-01T00:00:00Z')`.execute(kysely);
    await repository.recordFirstSeen([
      { slug: "notes", storageSlug: "notes", manifestBirthtime: new Date("2026-05-01T00:00:00Z") },
      { slug: "snake", storageSlug: "gamessnake", manifestBirthtime: new Date("2026-04-01T00:00:00Z") },
      { slug: "fresh", storageSlug: "fresh", manifestBirthtime: null },
    ]);
    now = new Date("2026-12-31T00:00:00.000Z");
    await repository.recordFirstSeen([
      { slug: "notes", storageSlug: "notes", manifestBirthtime: new Date("2020-01-01T00:00:00Z") },
    ]);
    const states = await repository.listStates();
    expect(states.get("notes")?.firstSeenAt).toBe("2026-03-01T00:00:00.000Z");
    expect(states.get("snake")?.firstSeenAt).toBe("2026-04-01T00:00:00.000Z");
    expect(states.get("fresh")?.firstSeenAt).toBe("2026-11-27T12:00:00.000Z");
    expect(states.get("notes")).toMatchObject({ hidden: false, archivedAt: null });
  });

  it("does not let a future manifest birthtime move first-seen past the time it was seen", async () => {
    await repository.recordFirstSeen([
      { slug: "notes", storageSlug: "notes", manifestBirthtime: new Date("2027-01-01T00:00:00Z") },
    ]);
    expect((await repository.listStates()).get("notes")?.firstSeenAt).toBe("2026-11-27T12:00:00.000Z");
  });

  it("hides, shows, archives once, and restores an app", async () => {
    await repository.recordFirstSeen([{ slug: "notes", storageSlug: "notes", manifestBirthtime: null }]);
    expect(await repository.setHidden("notes", true)).toMatchObject({ hidden: true });
    expect(await repository.markArchived("notes")).toMatchObject({ archivedAt: "2026-11-27T12:00:00.000Z" });
    now = new Date("2026-11-28T00:00:00.000Z");
    expect(await repository.markArchived("notes")).toMatchObject({ archivedAt: "2026-11-27T12:00:00.000Z" });
    expect(await repository.restore("notes")).toMatchObject({ archivedAt: null, hidden: true });
    expect(await repository.setHidden("notes", false)).toMatchObject({ hidden: false });
    expect(await repository.setHidden("missing", true)).toBeNull();
  });

  it("counts owner opens per UTC day and reports range totals with a sparse daily series", async () => {
    await repository.recordOpen("notes", new Date("2026-11-20T23:59:00Z"));
    await repository.recordOpen("notes", new Date("2026-11-27T00:01:00Z"));
    await repository.recordOpen("notes", new Date("2026-11-27T10:00:00Z"));
    await repository.recordOpen("notes", new Date("2026-08-01T10:00:00Z"));
    await repository.recordOpen("todo", new Date("2026-11-26T10:00:00Z"));
    const week = await repository.ownerActivity(7);
    expect(week.range).toEqual({ days: 7, from: "2026-11-21", to: "2026-11-27" });
    expect(week.byApp.get("notes")).toEqual({
      opens: 2, lastOpenedDay: "2026-11-27", series: [{ day: "2026-11-27", opens: 2 }],
    });
    expect(week.byApp.get("todo")).toEqual({
      opens: 1, lastOpenedDay: "2026-11-26", series: [{ day: "2026-11-26", opens: 1 }],
    });
    const quarter = await repository.ownerActivity(90);
    expect(quarter.byApp.get("notes")?.opens).toBe(3);
    expect(quarter.byApp.get("notes")?.series.map((point) => point.day)).toEqual(["2026-11-20", "2026-11-27"]);
  });

  describe("deleting an archived app", () => {
    async function seedStoredApp(slug: string, storageSlug = slug) {
      await db.createAppSchema(storageSlug);
      await db.createTable(storageSlug, "notes", { title: "text" });
      await sql`INSERT INTO public._apps (slug, name) VALUES (${storageSlug}, ${slug})`.execute(kysely);
      await sql`INSERT INTO public._kv (app, key, value) VALUES (${slug}, 'draft', 'x')`.execute(kysely);
      await repository.recordFirstSeen([{ slug, storageSlug, manifestBirthtime: null }]);
      await repository.recordOpen(slug, now);
    }
    async function schemaExists(name: string) {
      const result = await sql`SELECT 1 FROM information_schema.schemata WHERE schema_name = ${name}`.execute(kysely);
      return result.rows.length > 0;
    }

    it("refuses an app that is not archived and keeps everything", async () => {
      await seedStoredApp("notes");
      let removed = false;
      await expect(repository.deleteArchivedApp("notes", "notes", async () => { removed = true; }))
        .rejects.toMatchObject({ code: "not_archived" });
      expect(removed).toBe(false);
      expect(await schemaExists("notes")).toBe(true);
      expect((await repository.listStates()).has("notes")).toBe(true);
    });

    it("drops the schema, _apps row, KV rows, stats and state, then removes files", async () => {
      await seedStoredApp("snake", "gamessnake");
      await repository.markArchived("snake");
      let removed = false;
      await repository.deleteArchivedApp("snake", "gamessnake", async () => { removed = true; });
      expect(removed).toBe(true);
      expect(await schemaExists("gamessnake")).toBe(false);
      const leftovers = await sql<{ count: number }>`SELECT
        (SELECT count(*) FROM public._apps WHERE slug = 'gamessnake')
        + (SELECT count(*) FROM public._kv WHERE app = 'snake')
        + (SELECT count(*) FROM public.app_activity_daily WHERE app_slug = 'snake')
        + (SELECT count(*) FROM public.app_catalog_state WHERE app_slug = 'snake') AS count`.execute(kysely);
      expect(Number(leftovers.rows[0]?.count)).toBe(0);
    });

    it("rolls every row back when removing the files fails", async () => {
      await seedStoredApp("notes");
      await repository.markArchived("notes");
      await expect(repository.deleteArchivedApp("notes", "notes", async () => { throw new Error("EBUSY"); }))
        .rejects.toThrow("EBUSY");
      expect(await schemaExists("notes")).toBe(true);
      expect((await repository.listStates()).get("notes")?.archivedAt).not.toBeNull();
      expect((await repository.ownerActivity(7)).byApp.get("notes")?.opens).toBe(1);
    });

    it("never drops a reserved schema even when an app registered storage under it", async () => {
      await sql`INSERT INTO public._apps (slug, name) VALUES ('public', 'Public')`.execute(kysely);
      await repository.recordFirstSeen([{ slug: "public", storageSlug: "public", manifestBirthtime: null }]);
      await repository.markArchived("public");
      await repository.deleteArchivedApp("public", "public", async () => {});
      expect(await schemaExists("public")).toBe(true);
      const apps = await sql`SELECT slug FROM public._apps WHERE slug = 'public'`.execute(kysely);
      expect(apps.rows).toHaveLength(1);
    });

    it("reports an unknown app as not found", async () => {
      await expect(repository.deleteArchivedApp("ghost", "ghost", async () => {}))
        .rejects.toMatchObject({ code: "not_found" });
    });
  });

  it("rejects an unsafe slug before writing an open", async () => {
    await expect(repository.recordOpen("../notes", now)).rejects.toThrow();
  });
});
