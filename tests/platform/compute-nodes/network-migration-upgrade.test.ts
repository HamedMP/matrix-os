// Upgrade path for the compute-node schema (WS-15 review of 6014e66bf6): a database a gen-3 deploy left behind has
// its revision marker at generation 3, so a startup that still asks for gen 3 skips migrateComputeEnrollment and
// the heartbeat / Studio list then reference os_label and machine_type columns that don't exist. Fault caught: a
// schema change without a generation bump.
import { sql } from "kysely";
import { afterEach, expect, it } from "vitest";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { runPlatformMigration } from "../../../packages/platform/src/migration-runner.js";
import { COMPUTE_NODE_NETWORK_MIGRATION, migrateComputeNodeNetworkSchema } from "../../../packages/platform/src/compute-nodes/network-migration.js";

let db: PlatformDB | undefined;
afterEach(async () => { await destroyTestPlatformDb(db); });

async function columns(): Promise<string[]> {
  const rows = await sql<{ column_name: string }>`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'compute_nodes' AND column_name IN ('os_label', 'machine_type') ORDER BY column_name`.execute(db!.executor);
  return rows.rows.map(row => row.column_name);
}

it("adds the node description columns to a database a gen-3 deploy migrated", async () => {
  ({ db } = await createTestPlatformDb());
  // Seed what gen 3 shipped: the schema without the description columns, and its revision marker.
  await runPlatformMigration(db.executor, migrateComputeNodeNetworkSchema, {
    scope: "compute-node-network", revision: { generation: 3, fingerprint: "compute-node-network-engine-v3" },
  });
  await sql`ALTER TABLE compute_nodes DROP COLUMN os_label, DROP COLUMN machine_type`.execute(db.executor);
  expect(await columns()).toEqual([]);

  // What platform startup runs (network-runtime.ts).
  await runPlatformMigration(db.executor, migrateComputeNodeNetworkSchema, COMPUTE_NODE_NETWORK_MIGRATION);

  expect(await columns()).toEqual(["machine_type", "os_label"]);
  const marker = await sql<{ generation: number }>`SELECT generation FROM platform_schema_revisions WHERE scope = 'compute-node-network'`.execute(db.executor);
  expect(marker.rows[0]?.generation).toBe(COMPUTE_NODE_NETWORK_MIGRATION.revision.generation);
  // A restart at the new generation is a no-op, not a fingerprint conflict.
  await runPlatformMigration(db.executor, migrateComputeNodeNetworkSchema, COMPUTE_NODE_NETWORK_MIGRATION);
});
