import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { expect, it } from "vitest";
import { PLATFORM_MIGRATION_STEPS } from "../../../packages/platform/src/database/migrate.js";
import { PLATFORM_SCHEMA_REVISION } from "../../../packages/platform/src/database/migration-revision.js";
import { runPlatformStartupMigrations } from "../../../packages/platform/src/database/run-migrations.js";
import type { PlatformDatabase } from "../../../packages/platform/src/db.js";
import { runPlatformMigration } from "../../../packages/platform/src/migration-runner.js";
import { createRealPlatformCollaborationTestDatabase } from "../collaboration-test-support.js";

const databaseModes = process.env.MATRIX_TEST_POSTGRES_URL ? ["PostgreSQL", "PGlite"] : ["PGlite"];

const scenarios = ["fresh", "fidelity", "newer-preview"] as const;

it.each(databaseModes.flatMap(mode => scenarios.map(priorCore => ({ mode, priorCore }))))(
  "migrates the Store independently on $mode ($priorCore)",
  async ({ mode, priorCore }) => {
    const real = mode === "PostgreSQL" ? await createRealPlatformCollaborationTestDatabase() : undefined;
    const db = real
      ? real.collaborationDb as unknown as Kysely<PlatformDatabase>
      : new Kysely<PlatformDatabase>({ dialect: (await KyselyPGlite.create()).dialect });
    const revision = priorCore === "newer-preview"
      ? { generation: PLATFORM_SCHEMA_REVISION.generation + 1, fingerprint: "preview-without-store" }
      : PLATFORM_SCHEMA_REVISION;
    try {
      if (priorCore !== "fresh") {
        await runPlatformMigration(db, async tx => {
          for (const step of PLATFORM_MIGRATION_STEPS) {
            if (priorCore === "newer-preview" && step.name === "matrix-store") continue;
            await step.run(tx);
          }
          if (priorCore === "fidelity") {
            await sql`INSERT INTO store_publishers (id, display_name, kind, created_at)
              VALUES ('retained-store-publisher', 'Retained publisher', 'person', '2026-12-10')`.execute(tx);
          }
        }, { revision });
        const { rows } = await sql`SELECT column_name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'org_store_requests' AND column_name = 'version_id'`.execute(db);
        expect(rows).toEqual([]);
      }

      await runPlatformStartupMigrations(db);
      expect((await sql`SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'core'`.execute(db)).rows)
        .toEqual([revision]);
      expect((await sql`SELECT generation FROM platform_schema_revisions WHERE scope = 'matrix-store'`.execute(db)).rows)
        .toEqual([{ generation: expect.any(Number) }]);
      expect((await sql`SELECT to_regclass('idx_store_versions_artifact')::text AS name`.execute(db)).rows)
        .toEqual([{ name: "idx_store_versions_artifact" }]);
      await expect(sql`SELECT version_id, scopes, reviewed_version_id FROM org_store_listing_approvals`.execute(db))
        .resolves.toMatchObject({ rows: [] });
      await expect(sql`SELECT version_id FROM org_store_requests`.execute(db)).resolves.toMatchObject({ rows: [] });
      if (priorCore === "fidelity") {
        expect((await sql`SELECT display_name FROM store_publishers WHERE id = 'retained-store-publisher'`.execute(db)).rows)
          .toEqual([{ display_name: "Retained publisher" }]);
      }
    } finally {
      if (real) await real.destroy();
      else await db.destroy();
    }
  },
  60_000,
);
