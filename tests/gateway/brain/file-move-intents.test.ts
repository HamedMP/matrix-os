import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OwnerFileLockBusyError, OwnerFileLockLostError, withOwnerFileLock } from "@matrix-os/contracts/owner-file-lock";
import type { QueryId } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertBrainMoveWritable, createBrainFileMoves } from "../../../packages/gateway/src/brain/file-moves.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

describe("tracked Files move recovery", () => {
  let h: BrainHarness;
  beforeEach(async () => {
    h = await createBrainHarness({ watchVault: false });
    await mkdir(join(h.home, "brain"), { recursive: true });
  });
  afterEach(async () => { await h.close(); });
  const port = () => createBrainFileMoves(h.db, OWNER, h.home);
  const path = (name: string) => join(h.home, "brain", name);
  async function capture(name: string) {
    await writeFile(path(name), "owner text");
    const row = await h.db.insertInto("brain_captures").values({
      owner_id: OWNER, client_capture_id: randomUUID(), channel: "keyboard", text: "owner text",
      target_path: name, local_date: "2026-12-08", status: "saved",
    }).returning("id").executeTakeFirstOrThrow();
    return async () => (await h.db.selectFrom("brain_captures").select("target_path").where("id", "=", row.id).executeTakeFirstOrThrow()).target_path;
  }
  it("recovers each entry from disk after a restart halfway through a batch and can repeat recovery", async () => {
    const first = await capture("First.md");
    const second = await capture("Second.md");
    const firstStat = await lstat(path("First.md"), { bigint: true });
    const plan = await port().prepare(OWNER, [
      { from: "brain/First.md", to: "brain/Moved.md", identity: { dev: String(firstStat.dev), ino: String(firstStat.ino), birthtimeNs: String(firstStat.birthtimeNs), kind: "file" } },
      { from: "brain/Second.md", to: "brain/Other.md" },
    ]);
    expect(plan.kind).toBe("tracked");
    await rename(path("First.md"), path("Moved.md"));
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await first()).toBe("Moved.md");
    expect(await second()).toBe("Second.md");
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
  });
  it("retires the learned search copy at the old path when the move publishes without a watcher", async () => {
    const ref = await capture("Ada.md");
    const vault = await h.db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "vault" })
      .returning("id").executeTakeFirstOrThrow();
    const source = await h.db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "gmail" })
      .returning("id").executeTakeFirstOrThrow();
    await h.db.insertInto("brain_source_artifacts").values({ source_id: source.id, kind: "note", ref: "Ada.md" }).execute();
    const copy = await h.db.insertInto("brain_items").values({
      source_id: vault.id, scope_id: OWNER, external_id: "Ada.md", kind: "note", path: "Ada.md",
      title: "Ada", body: "A learned detail", content_hash: "test-hash", occurred_at: new Date(), google_origin: true,
    }).returning("id").executeTakeFirstOrThrow();
    const liveCopy = () => h.db.selectFrom("brain_items").select("id").where("id", "=", copy.id)
      .where("deleted_at", "is", null).executeTakeFirst();
    const move = { from: "brain/Ada.md", to: "brain/Moved.md" };
    expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await liveCopy()).toBeDefined();
    expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
    await rename(path("Ada.md"), path("Moved.md"));
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await ref()).toBe("Moved.md");
    expect(await liveCopy()).toBeUndefined();
  });
  it("leaves an interrupted folder move pending if a tracked leaf was replaced inside it", async () => {
    await mkdir(path("Family"));
    const selected = await capture("Family/Ada.md");
    const plan = await port().prepare(OWNER, [{ from: "brain/Family", to: "brain/Moved" }]);
    expect(plan.kind).toBe("tracked");
    await rename(path("Family"), path("Moved"));
    await rename(path("Moved/Ada.md"), path("Preserved.md"));
    await writeFile(path("Moved/Ada.md"), "replacement");
    expect(await port().recover(OWNER)).toEqual({ pending: 1 });
    expect(await selected()).toBe("Family/Ada.md");
    expect(await port().hasTrackedPaths(OWNER, ["brain/Moved"])).toBe(true);
    expect((await port().prepare(OWNER, [{ from: "brain/Moved", to: "brain/Third" }])).kind).toBe("blocked");
    const admit = (owner: string, file: string) => h.db.transaction().execute((tx) => assertBrainMoveWritable(tx, owner, file));
    await expect(admit(OWNER, "Family/New.md")).rejects.toMatchObject({ code: "conflict" });
    await expect(admit(OWNER, "Moved/Ada.md")).rejects.toMatchObject({ code: "conflict" });
    await expect(admit(OWNER, "Moved friends/Ada.md")).resolves.toBeUndefined();
    await expect(admit("another-owner", "Moved/Ada.md")).resolves.toBeUndefined();
  });
  it("acknowledges a repeated settlement after the owner has moved their note again", async () => {
    const ref = await capture("A.md");
    const move = { from: "brain/A.md", to: "brain/B.md" };
    const plan = await port().prepare(OWNER, [move]);
    if (plan.kind !== "tracked") throw new Error("expected tracked move");
    await rename(path("A.md"), path("B.md"));
    await plan.settle({ ...move, outcome: "published" });
    const next = await port().prepare(OWNER, [{ from: "brain/B.md", to: "brain/C.md" }]);
    if (next.kind !== "tracked") throw new Error("expected tracked move");
    await rename(path("B.md"), path("C.md"));
    await next.commit();
    await plan.settle({ ...move, outcome: "published" });
    expect(await ref()).toBe("C.md");
  });
  it("protects a tracked destination when a different untracked file would occupy its missing name", async () => {
    const ref = await capture("Old.md");
    await rename(path("Old.md"), path("Original.md"));
    await writeFile(path("Unrelated.md"), "different content");
    const move = { from: "brain/Unrelated.md", to: "brain/Old.md" };
    expect(await port().prepare(OWNER, [move])).toEqual({ kind: "blocked" });
    expect(await ref()).toBe("Old.md");
  });
  it("allows another move when an earlier Files batch declined the tracked plan before publishing", async () => {
    const ref = await capture("A.md");
    const moves = port();
    expect((await moves.prepare(OWNER, [{ from: "brain/A.md", to: "brain/B.md" }])).kind).toBe("tracked");
    const single = await moves.prepare(OWNER, [{ from: "brain/A.md", to: "brain/C.md" }]);
    if (single.kind !== "tracked") throw new Error("new single move is blocked after declined batch");
    await rename(path("A.md"), path("C.md"));
    await single.commit();
    expect(await ref()).toBe("C.md");
  });
  it("keeps the move pending while the vault is absent and can recover when it returns", async () => {
    const ref = await capture("A.md");
    const move = { from: "brain/A.md", to: "brain/B.md" };
    expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
    await rename(join(h.home, "brain"), join(h.home, "held-vault"));
    expect(await port().recover(OWNER)).toEqual({ pending: 1 });
    await rename(join(h.home, "held-vault"), join(h.home, "brain"));
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await ref()).toBe("A.md");
  });
  it("waits for Files to finish its batch rollback before inferring a published entry", async () => {
    const ref = await capture("A.md");
    const moves = port();
    const move = { from: "brain/A.md", to: "brain/B.md" };
    expect((await moves.prepare(OWNER, [move])).kind).toBe("tracked");
    const jobs = join(h.home, "system", "file-jobs");
    await mkdir(jobs, { recursive: true });
    const journal = join(jobs, "rename-journal.json");
    await writeFile(journal, "opaque Files state");
    await rename(path("A.md"), path("B.md"));
    expect(await moves.recover(OWNER)).toEqual({ pending: 1 });
    expect(await moves.recoverPaths(OWNER, ["brain/B.md"])).toEqual({ pending: 1 });
    expect((await moves.prepare(OWNER, [{ from: "brain/B.md", to: "brain/C.md" }])).kind).toBe("blocked");
    expect(await ref()).toBe("A.md");
    await rename(path("B.md"), path("A.md"));
    await rm(journal);
    // An aliased state directory cannot prove that Files has finished either.
    await rename(jobs, jobs + "-held");
    await symlink(jobs + "-held", jobs);
    expect(await moves.recover(OWNER)).toEqual({ pending: 1 });
    await rm(jobs);
    await rename(jobs + "-held", jobs);
    expect(await moves.recover(OWNER)).toEqual({ pending: 0 });
    expect(await ref()).toBe("A.md");
  });
  it("keeps all folder endpoints and tracked leaves locked until recovered references commit", async () => {
    await mkdir(path("Family"));
    const ref = await capture("Family/Ada.md");
    const move = { from: "brain/Family", to: "brain/Moved" };
    expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
    await rename(path("Family"), path("Moved"));

    // At this point in the real transaction the journal row has been deleted and COMMIT is next.
    // Probe with the same cross-process lock the sync daemon uses to publish a replacement.
    const deletes = new WeakSet<QueryId>();
    let attempts = 0;
    const db = h.db.withPlugin({
      transformQuery({ node, queryId }) {
        if (node.kind === "DeleteQueryNode") deletes.add(queryId);
        return node;
      },
      async transformResult({ result, queryId }) {
        if (deletes.has(queryId)) {
          for (const p of ["Family", "Moved", "Family/Ada.md", "Moved/Ada.md"]) {
            await expect(withOwnerFileLock(h.home, path(p), async () => true, { timeoutMs: 0 }))
              .rejects.toBeInstanceOf(OwnerFileLockBusyError);
            attempts++;
          }
        }
        return result;
      },
    });
    expect(await createBrainFileMoves(db, OWNER, h.home).recover(OWNER)).toEqual({ pending: 0 });
    expect(attempts).toBe(4);
    expect(await ref()).toBe("Moved/Ada.md");
  });
  it("retains a move while sync holds a leaf lock, allowing a later recovery to verify its identity", async () => {
    await mkdir(path("Family"));
    const ref = await capture("Family/Ada.md");
    expect((await port().prepare(OWNER, [{ from: "brain/Family", to: "brain/Moved" }])).kind).toBe("tracked");
    await rename(path("Family"), path("Moved"));
    await withOwnerFileLock(h.home, path("Moved/Ada.md"), async () => {
      expect(await port().recover(OWNER)).toEqual({ pending: 1 });
      expect(await ref()).toBe("Family/Ada.md");
    });
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await ref()).toBe("Moved/Ada.md");
  });
  it("rolls back metadata when a borrowed endpoint lock is lost before commit", async () => {
    const ref = await capture("A.md");
    const move = { from: "brain/A.md", to: "brain/B.md" };
    const plan = await port().prepare(OWNER, [move]);
    if (plan.kind !== "tracked") throw new Error("expected tracked move");
    await rename(path("A.md"), path("B.md"));
    let checks = 0;
    await withOwnerFileLock(h.home, path("B.md"), async (lock) => {
      await expect(plan.settle({ ...move, outcome: "published" }, [{
        absolutePath: path("B.md"),
        lock: { async assertHeld() {
          await lock.assertHeld();
          if (++checks === 2) throw new OwnerFileLockLostError();
        } },
      }])).rejects.toBeInstanceOf(OwnerFileLockLostError);
    });
    expect(await ref()).toBe("A.md");
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await ref()).toBe("B.md");
  });
  it("preserves the intent after a transient database lock timeout while surfacing a missing schema", async () => {
    const ref = await capture("A.md");
    const move = { from: "brain/A.md", to: "brain/B.md" };
    expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
    await rename(path("A.md"), path("B.md"));
    let code = "55P03";
    const busy = h.db.withPlugin({
      transformQuery({ node }) {
        if (node.kind === "DeleteQueryNode") throw Object.assign(new Error("settlement interrupted"), { code });
        return node;
      },
      async transformResult({ result }) { return result; },
    });
    const recover = () => createBrainFileMoves(busy, OWNER, h.home).recover(OWNER);
    expect(await recover()).toEqual({ pending: 1 });
    code = "42P01";
    await expect(recover()).rejects.toMatchObject({ code });
    expect(await ref()).toBe("A.md");
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    expect(await ref()).toBe("B.md");
  });
});
