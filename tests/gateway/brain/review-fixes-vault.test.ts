import { lstat, mkdir, mkdtemp, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";
import { BrainEventBus } from "../../../packages/gateway/src/brain/events.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { createBrainDb, createBrainHarness, OWNER } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Greptile #4164 fixes", () => {
  it("saves a note whose name is 250 bytes (the temp name is name-independent)", async () => {
    const h = await createBrainHarness();
    try {
      const name = `${"n".repeat(247)}.md`;
      const res = await h.request("/notes", { method: "PUT", body: json({ path: `Inbox/${name}`, content: "long", baseEtag: null }) });
      expect(res.status).toBe(200);
      expect((await readdir(join(h.home, "brain/Inbox"))).filter((entry) => entry.includes(".tmp"))).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("refuses a Files undo token on the Brain restore route without moving the file", async () => {
    const h = await createBrainHarness();
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/A.md", content: "a", baseEtag: null }) });
      const { fileDelete } = await import("../../../packages/gateway/src/trash.js");
      await writeFile(join(h.home, "outside.txt"), "not brain");
      const other = await fileDelete(h.home, "outside.txt", { withUndo: true });
      const res = await h.request("/notes/restore", { method: "POST", body: json({ trashPath: other.trashPath, entryId: other.entryId }) });
      expect(res.status).toBe(400);
      await expect(lstat(join(h.home, "outside.txt"))).rejects.toThrow();
    } finally {
      await h.close();
    }
  });

  it("never sweeps through a symlinked ~/brain", async () => {
    const home = await mkdtemp(join(tmpdir(), "brain-sweep-link-"));
    const elsewhere = join(home, "elsewhere");
    await mkdir(elsewhere);
    const temp = join(elsewhere, ".123e4567-e89b-42d3-a456-426614174000.tmp");
    await writeFile(temp, "x");
    const old = new Date(Date.now() - 60 * 60_000);
    await utimes(temp, old, old);
    await symlink(elsewhere, join(home, "brain"));
    expect(await new VaultService({ homePath: home }).sweepTemps()).toBe(0);
    expect(await readdir(elsewhere)).toEqual([".123e4567-e89b-42d3-a456-426614174000.tmp"]);
  });

  it("publishes concurrent appends in sequence order with no gaps", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const bus = new BrainEventBus({ db: store.db, timers: false });
      const seen: string[] = [];
      await bus.subscribe(OWNER, undefined, { event: (event) => { seen.push(event.seq); return true; }, heartbeat: () => true, resyncRequired: () => undefined, shutdown: () => undefined });
      await Promise.all(Array.from({ length: 20 }, (_, i) => bus.append(OWNER, { type: "brain.note.changed", payload: { path: `Inbox/n${i}.md`, change: "created", etag: null } })));
      const numbers = seen.map(Number);
      expect(numbers).toHaveLength(20);
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
      expect(numbers.at(-1)! - numbers[0]!).toBe(19);
      bus.close();
    } finally {
      await store.destroy();
    }
  });
});

describe("Greptile #4167 second review", () => {
  it("stops removing missing notes between batches once paused", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const { VaultIndex } = await import("../../../packages/gateway/src/brain/indexer/vault-index.js");
      const index = new VaultIndex(store.db, OWNER);
      // Seeded in one statement: one-by-one upserts take the per-vault admission lock and are slow.
      const sourceId = await index.sourceId();
      const { sql } = await import("kysely");
      await sql`INSERT INTO brain_items (source_id, scope_id, external_id, kind, path, title, body, occurred_at, content_hash)
        SELECT ${sourceId}, ${OWNER}, 'Inbox/n' || i || '.md', 'note', 'Inbox/n' || i || '.md', 'n' || i, 'x', now(), 'e' || i
        FROM generate_series(0, 1499) AS i`.execute(store.db);
      // Paused after the first batch began: the first 1,000 are removed, the rest wait for resume.
      const removed = await index.removeNotes(Array.from({ length: 1_500 }, (_, i) => `Inbox/n${i}.md`), () => true);
      expect(removed).toBe(1_000);
    } finally {
      await store.destroy();
    }
  });
});
