import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { bootstrapBrainDatabase, BRAIN_MIGRATIONS } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb } from "./brain-test-support.js";

describe("Brain schema bootstrap", () => {
  let store: Awaited<ReturnType<typeof createBrainDb>>;
  beforeEach(async () => { store = await createBrainDb(); });
  afterEach(async () => { await store.destroy(); });

  it("is idempotent under concurrent boots and records each step once", async () => {
    const results = await Promise.all([bootstrapBrainDatabase(store.db), bootstrapBrainDatabase(store.db), bootstrapBrainDatabase(store.db)]);
    // PGlite runs every transaction on one connection; real Postgres serializes them on the advisory lock.
    expect(new Set(results.flatMap((result) => result.applied))).toEqual(new Set(BRAIN_MIGRATIONS.map((migration) => migration.id)));
    const rows = await store.db.selectFrom("brain_schema_migrations").select("id").execute();
    expect(rows.map((row) => row.id).sort()).toEqual(BRAIN_MIGRATIONS.map((migration) => migration.id));
    expect((await bootstrapBrainDatabase(store.db)).applied).toEqual([]);
  });

  it("creates only the tables the shipped layers use", async () => {
    await bootstrapBrainDatabase(store.db);
    const tables = await sql<{ table_name: string }>`SELECT table_name FROM information_schema.tables
      WHERE table_name LIKE 'brain_%' ORDER BY table_name`.execute(store.db);
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "brain_app_links", "brain_captures", "brain_entities", "brain_events", "brain_file_move_intents", "brain_item_passages", "brain_items", "brain_links", "brain_onboarding_sessions", "brain_schema_migrations", "brain_settings", "brain_source_artifacts", "brain_source_jobs", "brain_sources", "brain_suggestions",
    ]);
  });
});
