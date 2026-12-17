import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { BRAIN_MIGRATIONS, bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

describe("0010 passage backfill (Codex r2 P1-4)", () => {
  it("marks long notes indexed before passages for re-reading, and the re-read fills them", async () => {
    const store = await createBrainDb();
    try {
      // A database as it was before 0010: migrations 0001-0009 only.
      await store.db.transaction().execute(async (trx) => {
        await sql`CREATE TABLE IF NOT EXISTS brain_schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`.execute(trx);
        for (const migration of BRAIN_MIGRATIONS.filter((step) => step.id < "0010")) {
          await migration.up(trx);
          await trx.insertInto("brain_schema_migrations").values({ id: migration.id }).execute();
        }
      });
      const long = `${"Plain filler sentence about nothing in particular.\n".repeat(3_000)}signal flare\n`;
      const source = await store.db.insertInto("brain_sources").values({ scope_kind: "personal", scope_id: OWNER, kind: "vault", status: "active" }).returning("id").executeTakeFirstOrThrow();
      for (const [path, body, searchText] of [["Inbox/Long.md", long.slice(0, 60_000), long], ["Inbox/Short.md", "short", null]] as const) {
        await store.db.insertInto("brain_items").values({
          source_id: source.id, scope_id: OWNER, external_id: path, kind: "note", path, title: path, body, search_text: searchText,
          occurred_at: new Date(), content_hash: "old-hash",
        }).execute();
      }
      // Connected records are never re-read from the vault. Their hashes identify Google copies.
      const calendar = await store.db.insertInto("brain_sources")
        .values({ scope_kind: "personal", scope_id: OWNER, kind: "calendar", status: "complete" })
        .returning("id").executeTakeFirstOrThrow();
      const imported = await store.db.insertInto("brain_items").values({
        source_id: calendar.id, scope_id: OWNER, external_id: "event", kind: "calendar",
        title: "Imported event", body: "Event description. ".repeat(40),
        occurred_at: new Date(), content_hash: "google-copy-hash", google_origin: true,
      }).returning("id").executeTakeFirstOrThrow();

      const { applied } = await bootstrapBrainDatabase(store.db);
      expect(applied[0]).toBe("0010_item_passages");
      expect(applied).toContain("0012_positional_passages");
      const importedHash = await store.db.selectFrom("brain_items").select("content_hash").where("id", "=", imported.id).executeTakeFirstOrThrow();
      expect(importedHash.content_hash).toBe("google-copy-hash");
      const rows = await store.db.selectFrom("brain_items").select(["path", "content_hash"]).where("source_id", "=", source.id).orderBy("path").execute();
      expect(rows).toEqual([{ path: "Inbox/Long.md", content_hash: "" }, { path: "Inbox/Short.md", content_hash: "old-hash" }]);

      // The next reconcile sees a changed hash and indexes the note again, now with passages.
      const index = new VaultIndex(store.db, OWNER);
      expect(await index.indexNote("Inbox/Long.md", long, "old-hash", new Date())).toBe("indexed");
      const passages = await store.db.selectFrom("brain_item_passages").select(sql<string>`count(*)`.as("n")).executeTakeFirstOrThrow();
      expect(Number(passages.n)).toBeGreaterThan(10);
    } finally {
      await store.destroy();
    }
  });
});
