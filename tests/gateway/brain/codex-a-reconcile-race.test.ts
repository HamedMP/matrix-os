import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { indexFromDisk, reconcileVault } from "../../../packages/gateway/src/brain/indexer/reconcile.js";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

describe("Codex P1-4: reconcile never tombstones a note saved while it runs", () => {
  let home: string;
  let store: Awaited<ReturnType<typeof createBrainDb>>;
  let index: VaultIndex;
  let vault: VaultService;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "brain-reconcile-"));
    await mkdir(join(home, "brain/Inbox"), { recursive: true });
    store = await createBrainDb();
    await bootstrapBrainDatabase(store.db);
    index = new VaultIndex(store.db, OWNER);
    vault = new VaultService({ homePath: home });
  });
  afterEach(async () => {
    await store.destroy();
    await rm(home, { recursive: true, force: true });
  });

  const live = async () => [...(await index.indexedHashes()).keys()].sort();

  it("keeps a note that was saved and indexed after the disk snapshot", async () => {
    await writeFile(join(home, "brain/Inbox/Old.md"), "old");
    await writeFile(join(home, "brain/Inbox/Gone.md"), "gone");
    await indexFromDisk(home, index, "Inbox/Old.md");
    await indexFromDisk(home, index, "Inbox/Gone.md");
    await unlink(join(home, "brain/Inbox/Gone.md"));
    // The save lands between reconcile's walk of the disk and its read of the index.
    const racing = Object.create(vault) as VaultService;
    racing.walkNotes = async (...args) => {
      const snapshot = await vault.walkNotes(...args);
      await writeFile(join(home, "brain/Inbox/Fresh.md"), "fresh");
      await indexFromDisk(home, index, "Inbox/Fresh.md");
      return snapshot;
    };
    const result = await reconcileVault(home, racing, index);
    expect(await live()).toEqual(["Inbox/Fresh.md", "Inbox/Old.md"]);
    expect(result.removed).toBe(1);
  });

  it("sends every file, including removals, through the shared per-path queue", async () => {
    await writeFile(join(home, "brain/Inbox/A.md"), "a");
    await writeFile(join(home, "brain/Inbox/B.md"), "b");
    await indexFromDisk(home, index, "Inbox/B.md");
    await index.upsertNote("Inbox/C.md", "c", "hash-c", new Date());
    const queued: string[] = [];
    const result = await reconcileVault(home, vault, index, () => false, (path) => {
      queued.push(path);
      return indexFromDisk(home, index, path);
    });
    expect(queued.sort()).toEqual(["Inbox/A.md", "Inbox/B.md", "Inbox/C.md"]);
    expect(await live()).toEqual(["Inbox/A.md", "Inbox/B.md"]);
    expect(result).toMatchObject({ indexed: 1, removed: 1, stopped: false });
  });

  it("removes nothing once stopped", async () => {
    await index.upsertNote("Inbox/Ghost.md", "ghost", "hash-g", new Date());
    const result = await reconcileVault(home, vault, index, () => true);
    expect(result).toMatchObject({ removed: 0, stopped: true });
    expect(await live()).toEqual(["Inbox/Ghost.md"]);
  });
});

describe("Codex P1-5: every indexing path honours the file cap", () => {
  it("refuses a new note at the cap, still updates known notes, and admits again after a removal", async () => {
    const home = await mkdtemp(join(tmpdir(), "brain-cap-"));
    const store = await createBrainDb();
    try {
      await mkdir(join(home, "brain/Inbox"), { recursive: true });
      await bootstrapBrainDatabase(store.db);
      const index = new VaultIndex(store.db, OWNER, null, 2);
      for (const name of ["A", "B", "C"]) await writeFile(join(home, `brain/Inbox/${name}.md`), name);
      expect(await indexFromDisk(home, index, "Inbox/A.md")).toBe("indexed");
      expect(await indexFromDisk(home, index, "Inbox/B.md")).toBe("indexed");
      expect(index.limitReached).toBe(false);
      expect(await indexFromDisk(home, index, "Inbox/C.md")).toBe("over_limit");
      expect(index.limitReached).toBe(true);
      expect(await index.liveCount()).toBe(2);
      await writeFile(join(home, "brain/Inbox/A.md"), "A changed");
      expect(await indexFromDisk(home, index, "Inbox/A.md")).toBe("indexed");
      await unlink(join(home, "brain/Inbox/B.md"));
      expect(await indexFromDisk(home, index, "Inbox/B.md")).toBe("removed");
      expect(await indexFromDisk(home, index, "Inbox/C.md")).toBe("indexed");
      expect(await index.liveCount()).toBe(2);
    } finally {
      await store.destroy();
      await rm(home, { recursive: true, force: true });
    }
  });
});
