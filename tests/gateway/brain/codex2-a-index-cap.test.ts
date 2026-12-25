import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainDatabase } from "../../../packages/gateway/src/brain/database.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

describe("Codex r2 P1-6: concurrent new notes never pass the index cap", () => {
  let store: Awaited<ReturnType<typeof createBrainDb>>;
  beforeEach(async () => {
    store = await createBrainDb();
    await bootstrapBrainDatabase(store.db);
  });
  afterEach(async () => { await store.destroy(); });

  const now = new Date();

  it("admits one of two new notes that race for the last slot", async () => {
    const index = new VaultIndex(store.db, OWNER, null, 1);
    const results = await Promise.all([
      index.indexNote("Inbox/A.md", "a", "hash-a", now),
      index.indexNote("Inbox/B.md", "b", "hash-b", now),
    ]);
    expect([...results].sort()).toEqual(["indexed", "over_limit"]);
    expect(await index.liveCount()).toBe(1);
    expect(index.limitReached).toBe(true);
  });

  it("holds the cap across a burst of new notes and still updates a note already indexed", async () => {
    const index = new VaultIndex(store.db, OWNER, null, 3);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => index.indexNote(`Inbox/n${i}.md`, `note ${i}`, `hash-${i}`, now)));
    expect(results.filter((result) => result === "indexed")).toHaveLength(3);
    expect(results.filter((result) => result === "over_limit")).toHaveLength(5);
    expect(await index.liveCount()).toBe(3);
    const [kept] = [...(await index.indexedHashes()).keys()];
    expect(await index.indexNote(kept!, "changed", "hash-changed", now)).toBe("indexed");
    expect(await index.liveCount()).toBe(3);
  });

  it("decides admission inside the insert transaction, under a lock on the vault source", async () => {
    // One connection (PGlite) cannot show two sessions waiting on each other, so this pins the
    // statement order that makes real Postgres serialize them: lock, count, insert, commit.
    const statements: string[] = [];
    const logged = new Kysely<BrainDatabase>({
      dialect: (await createTestPGlite()).dialect,
      log: (event) => { statements.push(event.query.sql.toLowerCase()); },
    });
    try {
      await bootstrapBrainDatabase(logged);
      const index = new VaultIndex(logged, OWNER, null, 1);
      await index.sourceId();
      statements.length = 0;
      expect(await index.indexNote("Inbox/A.md", "a", "hash-a", now)).toBe("indexed");
      const at = (needle: string) => statements.findIndex((statement) => statement.includes(needle));
      const lock = at("pg_advisory_xact_lock");
      const count = statements.findIndex((statement, i) => i > lock && statement.includes("count(*)"));
      const insert = at("insert into \"brain_items\"");
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(count).toBeGreaterThan(lock);
      expect(insert).toBeGreaterThan(count);
    } finally {
      await logged.destroy();
    }
  });

  it("counts what another writer on the same vault added before admitting the last slot", async () => {
    const first = new VaultIndex(store.db, OWNER, null, 2);
    const second = new VaultIndex(store.db, OWNER, null, 2);
    expect(await first.indexNote("Inbox/A.md", "a", "hash-a", now)).toBe("indexed");
    expect(await second.indexNote("Inbox/B.md", "b", "hash-b", now)).toBe("indexed");
    // `first` last saw one note; the slot it remembers is gone.
    expect(await first.indexNote("Inbox/C.md", "c", "hash-c", now)).toBe("over_limit");
    expect(await first.liveCount()).toBe(2);
  });
});
