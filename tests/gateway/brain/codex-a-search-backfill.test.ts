import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { BRAIN_MIGRATIONS, bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { BRAIN_INDEX_BODY_MAX_BYTES } from "../../../packages/gateway/src/brain/indexer/markdown.js";
import { createBrainDb } from "./brain-test-support.js";

describe("0008 full-text search backfill (Codex P1-11 follow-up)", () => {
  it("marks notes indexed at the old 64 KiB cut for re-reading, and leaves short notes alone", async () => {
    const store = await createBrainDb();
    try {
      // A database as it was before 0008: migrations 0001-0007 only.
      await store.db.transaction().execute(async (trx) => {
        await sql`CREATE TABLE IF NOT EXISTS brain_schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`.execute(trx);
        for (const migration of BRAIN_MIGRATIONS.filter((step) => step.id < "0008")) {
          await migration.up(trx);
          await trx.insertInto("brain_schema_migrations").values({ id: migration.id }).execute();
        }
      });
      const source = await store.db.insertInto("brain_sources").values({ scope_kind: "personal", scope_id: "owner", kind: "vault" } as never).returning("id").executeTakeFirstOrThrow();
      const long = "a".repeat(BRAIN_INDEX_BODY_MAX_BYTES);
      for (const [path, body] of [["Inbox/Long.md", long], ["Inbox/Short.md", "short"]] as const) {
        await store.db.insertInto("brain_items").values({
          source_id: source.id, scope_id: "owner", external_id: path, kind: "note", path, title: path, body,
          occurred_at: new Date(), content_hash: "old-hash",
        } as never).execute();
      }
      await bootstrapBrainDatabase(store.db);
      const rows = await store.db.selectFrom("brain_items").select(["path", "content_hash"]).orderBy("path").execute();
      expect(rows).toEqual([{ path: "Inbox/Long.md", content_hash: "" }, { path: "Inbox/Short.md", content_hash: "old-hash" }]);
    } finally {
      await store.destroy();
    }
  });
});
