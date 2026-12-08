import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
});
