import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { bootstrapFdeFleetDatabase, FDE_FLEET_SCHEMA_REVISION, type FdeFleetDatabase } from "../../../packages/platform/src/fde-fleet/database.js";
import { bootstrapTeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/** Integrator bug bugs/ws11-fde-fleet-schema-generation-reused.md: a DDL change must take a new generation. */
describe("fde-fleet schema upgrade", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<FdeFleetDatabase>;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<FdeFleetDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
  });
  afterEach(async () => { await destroyTestPlatformDb(fixture.db); });

  it("starts on a database that applied generation 2, and leaves machine_id as TEXT", async () => {
    await bootstrapFdeFleetDatabase(db);
    // Recreate what generation 2 left behind: a UUID column and its recorded revision.
    await sql`DROP TABLE fleet_batch_items`.execute(db);
    await sql`CREATE TABLE fleet_batch_items (
      batch_id UUID NOT NULL REFERENCES fleet_batches(batch_id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
      assigned_actor_id TEXT, assigned_email TEXT, machine_id UUID, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (batch_id, ordinal))`.execute(db);
    await sql`UPDATE platform_schema_revisions SET generation = 2, fingerprint = 'ws11-fde-fleet-d3-templates-quotes-batches-v2' WHERE scope = 'fde-fleet'`.execute(db);
    await expect(bootstrapFdeFleetDatabase(db)).resolves.toBeUndefined();
    const column = await sql<{ data_type: string }>`SELECT data_type FROM information_schema.columns WHERE table_name = 'fleet_batch_items' AND column_name = 'machine_id'`.execute(db);
    expect(column.rows[0]?.data_type).toBe("text");
    expect(FDE_FLEET_SCHEMA_REVISION.generation).toBeGreaterThan(2);
  });
});
