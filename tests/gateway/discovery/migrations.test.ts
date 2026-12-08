import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DISCOVERY_MIGRATIONS, runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { createTestDb } from "./helpers.js";

describe("discovery migrations (owner Postgres)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  beforeEach(async () => { handle = await createTestDb(); });
  afterEach(async () => handle.destroy());

  it("applies every version once and records it", async () => {
    expect(await runDiscoveryMigrations(handle.db)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version));
    expect(await runDiscoveryMigrations(handle.db)).toEqual([]);
    const rows = await handle.db.selectFrom("discovery_schema_migrations").select("version").execute();
    expect(rows.map((row) => row.version)).toEqual(DISCOVERY_MIGRATIONS.map((m) => m.version));
  });

  it("adds release fields to a database which already recorded the session migration", async () => {
    await runDiscoveryMigrations(handle.db, DISCOVERY_MIGRATIONS.filter(({ version }) => version <= 3));
    await expect(sql`SELECT released_at FROM discovery_interview_sessions`.execute(handle.db)).rejects.toThrow();
    expect(await runDiscoveryMigrations(handle.db)).toContain(5);
    await expect(sql`SELECT released_at, released_attribution FROM discovery_interview_sessions`.execute(handle.db)).resolves.toMatchObject({ rows: [] });
    await expect(sql`SELECT show_name, keep_audio FROM discovery_consents`.execute(handle.db)).resolves.toMatchObject({ rows: [] });
  });

  it("rolls a failing version back without recording it", async () => {
    const failing = [{ version: 1, up: async (trx: any) => { await sql`CREATE TABLE discovery_half (id int)`.execute(trx); throw new Error("boom"); } }];
    await expect(runDiscoveryMigrations(handle.db, failing)).rejects.toThrow("boom");
    const tables = await sql<{ n: string }>`SELECT count(*)::text AS n FROM information_schema.tables WHERE table_name = 'discovery_half'`.execute(handle.db);
    expect(tables.rows[0]!.n).toBe("0");
    expect(await handle.db.selectFrom("discovery_schema_migrations").selectAll().execute()).toEqual([]);
  });

  it("enforces the Zod bounds in CHECK constraints", async () => {
    await runDiscoveryMigrations(handle.db);
    const now = new Date();
    const row = { id: "dpg_abcdefghijklmnopqrstuvwxyz", owner_id: "o", title: "t", purpose: "", teams: JSON.stringify(["A"]), weeks: 27, status: "active", host_kind: "creator_computer", host_label: "this computer", created_by: "o", started_at: now, created_at: now, updated_at: now };
    await expect(handle.db.insertInto("discovery_programmes").values(row).execute()).rejects.toThrow();
    await expect(handle.db.insertInto("discovery_programmes").values({ ...row, weeks: 6, id: "dpg_bad" }).execute()).rejects.toThrow();
    await handle.db.insertInto("discovery_programmes").values({ ...row, weeks: 6 }).execute();
  });
});
