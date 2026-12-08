import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainFeatureGate } from "../../../packages/gateway/src/brain/flags.js";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { bootstrapBrainDatabase } from "../../../packages/gateway/src/brain/migrations.js";
import { noteEtag } from "../../../packages/gateway/src/brain/vault-service.js";
import { startBrain, type BrainHandle } from "../../../packages/gateway/src/startup/brain.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

interface Started {
  home: string;
  brain: BrainHandle;
  gate: BrainFeatureGate & { on: boolean; calls: number };
  indexedPaths(): Promise<string[]>;
}

const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean | Promise<boolean>, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await check()) return; await settle(10); }
  throw new Error("condition not reached");
}

describe("Codex r2 P1-2: queued and in-flight index work honours pause and the Brain flag", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  /** The real Brain startup without a watcher: saves index through the hooks, rescans run in the background. */
  async function start(before?: (home: string) => Promise<void>): Promise<Started> {
    const home = await mkdtemp(join(tmpdir(), "brain-gates2-"));
    await before?.(home);
    const store = await createBrainDb();
    const gate = { on: true, calls: 0, async isEnabled() { this.calls += 1; return this.on; } };
    const brain = await startBrain({ app: new Hono(), homePath: home, db: store.db, ownerIds: [OWNER], flags: gate, env: {}, watchVault: false });
    cleanups.push(async () => { await brain.close(); await store.destroy(); await rm(home, { recursive: true, force: true }); });
    // The first save also writes the templates; do that now so each test sees only its own index job.
    if (!before) await brain.runtime!.vault.ensureVault();
    return {
      home, brain, gate,
      indexedPaths: async () => (await store.db.selectFrom("brain_items").select("external_id").where("deleted_at", "is", null).orderBy("external_id").execute()).map((row) => row.external_id),
    };
  }

  it("does not publish an index write that was in flight when the flag turned off", async () => {
    const h = await start();
    const original = VaultIndex.prototype.indexNote;
    vi.spyOn(VaultIndex.prototype, "indexNote").mockImplementation(function (this: VaultIndex, ...args) {
      // The job passed every earlier check and has read the file; the flag flips before it writes.
      h.gate.on = false;
      return original.apply(this, args);
    });
    await h.brain.runtime!.vault.write({ path: "Inbox/InFlight.md", content: "written while on", baseEtag: null });
    expect(await h.indexedPaths()).not.toContain("Inbox/InFlight.md");
  });

  it("does not publish an index write that was in flight when the owner paused", async () => {
    const h = await start();
    const settings = h.brain.runtime!.settings!;
    const { revision } = await settings.get();
    let pausing: Promise<unknown> = Promise.resolve();
    const original = VaultIndex.prototype.indexNote;
    vi.spyOn(VaultIndex.prototype, "indexNote").mockImplementation(async function (this: VaultIndex, ...args) {
      pausing = settings.setPaused(true, revision);
      await until(() => settings.isPausedCached());
      return original.apply(this, args);
    });
    await h.brain.runtime!.vault.write({ path: "Inbox/Paused.md", content: "saved as the owner paused", baseEtag: null });
    await pausing;
    expect(await h.indexedPaths()).not.toContain("Inbox/Paused.md");
  });

  it("confirms a pause only after the index write in flight has finished", async () => {
    const h = await start();
    const settings = h.brain.runtime!.settings!;
    const { revision } = await settings.get();
    let release!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    let entered = false;
    let finished = false;
    const original = VaultIndex.prototype.indexNote;
    vi.spyOn(VaultIndex.prototype, "indexNote").mockImplementation(async function (this: VaultIndex, ...args) {
      entered = true;
      await held;
      const result = await original.apply(this, args);
      finished = true;
      return result;
    });
    const saving = h.brain.runtime!.vault.write({ path: "Inbox/Slow.md", content: "slow index write", baseEtag: null });
    await until(() => entered);
    let confirmedBeforeFinish: boolean | null = null;
    const pausing = settings.setPaused(true, revision).then(() => { confirmedBeforeFinish = !finished; });
    await settle(200);
    release();
    await Promise.all([saving, pausing]);
    expect(confirmedBeforeFinish).toBe(false);
    expect(await h.indexedPaths()).not.toContain("Inbox/Slow.md");
  });

  it("checks the gate again when a queued job starts, not only when it was queued", async () => {
    const h = await start();
    const vault = h.brain.runtime!.vault;
    let release!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    const original = VaultIndex.prototype.indexNote;
    const indexNote = vi.spyOn(VaultIndex.prototype, "indexNote").mockImplementation(async function (this: VaultIndex, ...args) {
      await held;
      return original.apply(this, args);
    });
    // The first save's index job holds the path's queue; the second save queues behind it while the flag is on.
    const first = vault.write({ path: "Inbox/Queued.md", content: "one", baseEtag: null });
    await until(() => indexNote.mock.calls.length === 1);
    const queuedAt = h.gate.calls;
    const second = vault.write({ path: "Inbox/Queued.md", content: "two", baseEtag: noteEtag("one") });
    await until(() => h.gate.calls > queuedAt);
    await settle(50);
    h.gate.on = false;
    release();
    await Promise.all([first, second]);
    // The queued job never reached the index: it was stopped when it started.
    expect(indexNote).toHaveBeenCalledTimes(1);
    expect(await h.indexedPaths()).not.toContain("Inbox/Queued.md");
  });

  it("stops a running reconcile between files when the flag turns off", async () => {
    const h = await start(async (home) => {
      await mkdir(join(home, "brain/Inbox"), { recursive: true });
      for (const name of ["A", "B", "C", "D"]) await writeFile(join(home, `brain/Inbox/${name}.md`), `note ${name}`);
    });
    const settings = h.brain.runtime!.settings!;
    const original = VaultIndex.prototype.indexNote;
    vi.spyOn(VaultIndex.prototype, "indexNote").mockImplementation(async function (this: VaultIndex, ...args) {
      const result = await original.apply(this, args);
      h.gate.on = false;
      return result;
    });
    // Resume asks for a full reconcile; the flag turns off right after its first file is indexed.
    const paused = await settings.setPaused(true, (await settings.get()).revision);
    await settings.setPaused(false, paused.revision);
    await h.brain.idle();
    expect(await h.indexedPaths()).toHaveLength(1);
  });
});

describe("Codex r2 P1-2: the index write fence", () => {
  it("rolls back a note write and a removal the fence refuses", async () => {
    const store = await createBrainDb();
    try {
      await bootstrapBrainDatabase(store.db);
      const index = new VaultIndex(store.db, OWNER);
      const now = new Date();
      expect(await index.indexNote("Inbox/Kept.md", "kept [[Other]]", "hash-1", now, () => true)).toBe("indexed");
      expect(await index.indexNote("Inbox/Refused.md", "refused", "hash-2", now, () => false)).toBe("fenced");
      expect(await index.indexNote("Inbox/Kept.md", "changed", "hash-3", now, async () => false)).toBe("fenced");
      expect(await index.indexedHashes()).toEqual(new Map([["Inbox/Kept.md", "hash-1"]]));
      expect(await store.db.selectFrom("brain_links").select("to_target").execute()).toHaveLength(1);
      expect(await index.removeNote("Inbox/Kept.md", () => false)).toBe(false);
      expect(await index.liveCount()).toBe(1);
      expect(await index.removeNote("Inbox/Kept.md", () => true)).toBe(true);
      expect(await index.liveCount()).toBe(0);
    } finally {
      await store.destroy();
    }
  });
});
