import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createAppDb, type AppDbWithKysely } from "../../packages/gateway/src/app-db.js";
import { AppCatalogStateRepository } from "../../packages/gateway/src/app-manager/catalog-state-repository.js";

const url = process.env.MATRIX_TEST_POSTGRES_URL;

describe.skipIf(!url)("app activity through independent real PostgreSQL connections", () => {
  let first: AppDbWithKysely;
  let second: AppDbWithKysely;
  let slug: string;

  beforeEach(async () => {
    if (!new URL(url!).pathname.includes("test")) throw Error("Dedicated test database required");
    first = createAppDb(url!);
    second = createAppDb(url!);
    await first.db.bootstrap();
    await new AppCatalogStateRepository(first.kysely).bootstrap();
    slug = `race-${randomUUID().slice(0, 8)}`;
  });

  afterEach(async () => {
    try {
      await sql`DELETE FROM public.app_activity_daily WHERE app_slug = ${slug}`.execute(first.kysely);
      await sql`DELETE FROM public.app_catalog_state WHERE app_slug = ${slug}`.execute(first.kysely);
    } finally {
      await Promise.all([first.db.destroy(), second.db.destroy()]);
    }
  });

  it("counts every concurrent open exactly once", async () => {
    const at = new Date("2026-11-27T12:00:00Z");
    const repositories = [new AppCatalogStateRepository(first.kysely), new AppCatalogStateRepository(second.kysely)];
    await Promise.all(Array.from({ length: 40 }, (_, index) => repositories[index % 2]!.recordOpen(slug, at)));
    const rows = await sql<{ opens: number }>`
      SELECT opens FROM public.app_activity_daily WHERE app_slug = ${slug}
    `.execute(first.kysely);
    expect(rows.rows.map((row) => Number(row.opens))).toEqual([40]);
  });

  it("keeps one first-seen row when two connections see a new app at once", async () => {
    const candidates = (birth: string) => [{ slug, storageSlug: slug, manifestBirthtime: new Date(birth) }];
    await Promise.all([
      new AppCatalogStateRepository(first.kysely).recordFirstSeen(candidates("2026-01-01T00:00:00Z")),
      new AppCatalogStateRepository(second.kysely).recordFirstSeen(candidates("2026-02-01T00:00:00Z")),
    ]);
    const rows = await sql`SELECT app_slug FROM public.app_catalog_state WHERE app_slug = ${slug}`.execute(first.kysely);
    expect(rows.rows).toHaveLength(1);
  });
});
