import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kysely, sql } from "kysely";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OFFICE_HOME_MAX_REMOVED, OFFICE_HOME_REMOVED_TTL_MS, OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeError } from "../../../../packages/gateway/src/office/home/errors.js";
import { OFFICE_HOME_MAX_PINNED } from "../../../../packages/contracts/src/office-home";

const OWNER = "user_owner";
let db: Kysely<OfficeHomeDatabase>;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 8, 0, 0, tick++));
let repo: OfficeHomeRepository;

beforeEach(async () => {
  tick = 0;
  db = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapOfficeHomeDatabase(db);
  repo = new OfficeHomeRepository(db, clock);
});
afterEach(async () => { await db.destroy(); });

const touch = (path: string, extra: Partial<Parameters<OfficeHomeRepository["touch"]>[0]> = {}) =>
  repo.touch({ ownerId: OWNER, app: "docs", path, source: "matrix_home", edited: false, at: clock(), ...extra });

/** Imports `docs/<prefix>-000.docx` … in opening order, oldest first. */
async function seed(count: number, prefix: string): Promise<void> {
  const entries = Array.from({ length: count }, (_, i) => ({ path: `docs/${prefix}-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
  for (let i = 0; i < entries.length; i += 100) await repo.import(OWNER, "docs", entries.slice(i, i + 100));
}
/** Pins the newest rows in the table directly, so a test at the pin cap does not make hundreds of pin calls. */
const pinNewest = (count: number) => sql`
  UPDATE office_home_items SET pinned_at = last_opened_at
  WHERE id IN (SELECT id FROM office_home_items ORDER BY last_opened_at DESC, id DESC LIMIT ${count})`.execute(db);
const liveCount = async () => Number((await db.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n")).where("removed_at", "is", null).executeTakeFirstOrThrow()).n);
const livePaths = async () => (await db.selectFrom("office_home_items").select("path").where("removed_at", "is", null).execute()).map((r) => r.path);

describe("OfficeHomeRepository", () => {
  // Fault: touch inserts a duplicate row per open instead of upserting.
  it("touch is idempotent per path and bumps the revision", async () => {
    const first = await touch("docs/a.docx");
    const second = await touch("docs/a.docx", { anchor: { kind: "paragraph", index: 7, label: "Background, paragraph 7" } });
    expect(second.id).toBe(first.id);
    expect(second.revision).toBe(first.revision + 1);
    expect(second.anchor).toEqual({ kind: "paragraph", index: 7, label: "Background, paragraph 7" });
    const page = await repo.page(OWNER, "docs", "recent", { limit: 10 });
    expect(page.records).toHaveLength(1);
  });

  // Fault: an edited touch does not record who edited.
  it("records the editor on an edited touch and keeps it on a plain open", async () => {
    await touch("docs/a.docx", { edited: true, by: { kind: "agent", label: "Assistant" } });
    const reopened = await touch("docs/a.docx");
    expect(reopened.lastEditedBy).toEqual({ kind: "agent", label: "Assistant" });
    expect(reopened.lastEditedAt).not.toBeNull();
  });

  // Fault: recording where the owner left document A, after document B opened, moves A back above B in Recent.
  it("an anchor touch moves only the anchor: no reorder, no new row, no revived row", async () => {
    const anchor = { kind: "paragraph", index: 4, label: "Scope, paragraph 4" } as const;
    const a = await touch("docs/a.docx");
    const b = await touch("docs/b.docx");
    const left = await touch("docs/a.docx", { intent: "anchor", anchor });
    expect(left.id).toBe(a.id);
    expect(left.anchor).toEqual(anchor);
    expect(left.lastOpenedAt).toBe(a.lastOpenedAt);
    expect(left.lastEditedAt).toBeNull();
    expect(left.revision).toBe(a.revision + 1);
    expect((await repo.page(OWNER, "docs", "recent", { limit: 10 })).records.map((r) => r.path)).toEqual(["docs/b.docx", "docs/a.docx"]);
    // A file that is not on the home gets no row from an anchor.
    await expect(touch("docs/never.docx", { intent: "anchor", anchor })).rejects.toMatchObject({ code: "not_found" });
    // A removed row stays removed, with its Undo intact.
    const revision = await repo.remove(OWNER, "docs", b.id, b.revision);
    await expect(touch("docs/b.docx", { intent: "anchor", anchor })).rejects.toMatchObject({ code: "not_found" });
    expect((await db.selectFrom("office_home_items").select("path").execute()).map((r) => r.path).sort()).toEqual(["docs/a.docx", "docs/b.docx"]);
    expect((await repo.restore(OWNER, "docs", b.id, revision)).anchor).toBeNull();
    // An anchor touch with no anchor is a bad request, not an open.
    await expect(touch("docs/a.docx", { intent: "anchor" })).rejects.toMatchObject({ code: "invalid_request" });
  });

  // Fault: an owner save after an Assistant edit leaves the card crediting the Assistant, or a save reorders Recent.
  // Fault (Codex P1): a delayed owner save report (sent when the editor closed) overwrote a newer
  // Assistant edit, crediting the owner for the latest change.
  it("never lets an older edit time replace a newer one", async () => {
    const agent = { kind: "agent", label: "Assistant" } as const;
    await repo.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", intent: "save", by: agent, at: new Date("2026-12-08T10:05:00.000Z") });
    const late = await repo.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", intent: "save",
      editedAt: new Date("2026-12-08T10:01:00.000Z"), at: new Date("2026-12-08T10:06:00.000Z") });
    expect(late.lastEditedBy).toEqual(agent);
    expect(late.lastEditedAt).toBe("2026-12-08T10:05:00.000Z");
    const newer = await repo.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", intent: "save",
      editedAt: new Date("2026-12-08T10:07:00.000Z"), at: new Date("2026-12-08T10:08:00.000Z") });
    expect(newer.lastEditedBy).toEqual({ kind: "owner", label: "You" });
    expect(newer.lastEditedAt).toBe("2026-12-08T10:07:00.000Z");
  });

  it("a save touch records the edit and who made it without reordering", async () => {
    const agent = { kind: "agent", label: "Assistant" } as const;
    const a = await touch("docs/a.docx", { edited: true, by: agent });
    await touch("docs/b.docx");
    const saved = await touch("docs/a.docx", { intent: "save" });
    expect(saved.lastEditedBy).toEqual({ kind: "owner", label: "You" });
    expect(Date.parse(saved.lastEditedAt as string)).toBeGreaterThan(Date.parse(a.lastEditedAt as string));
    expect(saved.lastOpenedAt).toBe(a.lastOpenedAt);
    expect(saved.revision).toBe(a.revision + 1);
    expect((await repo.page(OWNER, "docs", "recent", { limit: 10 })).records.map((r) => r.path)).toEqual(["docs/b.docx", "docs/a.docx"]);
    const byAgent = await touch("docs/a.docx", { intent: "save", by: agent });
    expect(byAgent.lastEditedBy).toEqual(agent);
    expect(byAgent.lastOpenedAt).toBe(a.lastOpenedAt);
    // A save of a file that is not on the home yet is its first touch.
    const fresh = await touch("docs/new.docx", { intent: "save" });
    expect(fresh.lastEditedBy).toEqual({ kind: "owner", label: "You" });
    expect(fresh.lastEditedAt).toBe(fresh.lastOpenedAt);
    expect((await repo.page(OWNER, "docs", "recent", { limit: 10 })).records.map((r) => r.path)).toEqual(["docs/new.docx", "docs/b.docx", "docs/a.docx"]);
  });

  // Fault: a stale pin overwrites a newer change (lost update).
  it("pin with a stale baseRevision is a conflict and changes nothing", async () => {
    const row = await touch("docs/a.docx");
    const pinned = await repo.pin(OWNER, "docs", row.id, true, row.revision);
    expect(pinned.pinnedAt).not.toBeNull();
    await expect(repo.pin(OWNER, "docs", row.id, false, row.revision)).rejects.toMatchObject({ code: "conflict" });
    expect((await repo.page(OWNER, "docs", "pinned", { limit: 10 })).records).toHaveLength(1);
  });

  // Fault: two writers at the same base revision both win.
  it("of two pins at the same baseRevision exactly one wins", async () => {
    const row = await touch("docs/a.docx");
    const results = await Promise.allSettled([
      repo.pin(OWNER, "docs", row.id, true, row.revision),
      repo.pin(OWNER, "docs", row.id, true, row.revision),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(OfficeHomeError);
    expect(rejected.reason.code).toBe("conflict");
  });

  // Fault: a repeated remove refreshes the tombstone instead of answering not_found.
  it("remove hides the row; a repeat is not_found; reopening brings it back unpinned", async () => {
    const row = await touch("docs/a.docx");
    const pinned = await repo.pin(OWNER, "docs", row.id, true, row.revision);
    const revision = await repo.remove(OWNER, "docs", row.id, pinned.revision);
    expect((await repo.page(OWNER, "docs", "recent", { limit: 10 })).records).toHaveLength(0);
    await expect(repo.remove(OWNER, "docs", row.id, revision)).rejects.toMatchObject({ code: "not_found" });
    const stamp = await db.selectFrom("office_home_items").select("removed_at").where("id", "=", row.id).executeTakeFirstOrThrow();
    await expect(repo.remove(OWNER, "docs", row.id, revision)).rejects.toMatchObject({ code: "not_found" });
    const again = await db.selectFrom("office_home_items").select("removed_at").where("id", "=", row.id).executeTakeFirstOrThrow();
    expect(again.removed_at).toEqual(stamp.removed_at);
    const back = await touch("docs/a.docx");
    expect(back.id).toBe(row.id);
    expect(back.pinnedAt).toBeNull();
  });

  // Fault: undo after a remove loses the pin or the place, or a touch in the undo window deletes the removed row.
  it("restores a removed pinned row with its pin and place, even after another touch", async () => {
    const row = await touch("docs/a.docx");
    const pinned = await repo.pin(OWNER, "docs", row.id, true, row.revision);
    const revision = await repo.remove(OWNER, "docs", row.id, pinned.revision);
    await touch("docs/b.docx");
    await expect(repo.restore(OWNER, "docs", row.id, revision - 1)).rejects.toMatchObject({ code: "conflict" });
    const restored = await repo.restore(OWNER, "docs", row.id, revision);
    expect(restored.pinnedAt).toBe(pinned.pinnedAt);
    expect(restored.lastOpenedAt).toBe(row.lastOpenedAt);
    expect((await repo.page(OWNER, "docs", "pinned", { limit: 10 })).records.map((r) => r.id)).toEqual([row.id]);
  });

  // Fault (Codex r8 P1 #5): a save written before Remove from Recent and reported after it brings the row back unpinned, so Undo conflicts.
  it("ignores a save report written before the removal and keeps its Undo; a later save brings the row back", async () => {
    const row = await touch("docs/a.docx");
    const pinned = await repo.pin(OWNER, "docs", row.id, true, row.revision);
    const savedAt = clock();
    const revision = await repo.remove(OWNER, "docs", row.id, pinned.revision);
    await expect(touch("docs/a.docx", { intent: "save", editedAt: savedAt })).rejects.toMatchObject({ code: "not_found" });
    expect(await livePaths()).toEqual([]);
    const restored = await repo.restore(OWNER, "docs", row.id, revision);
    expect(restored.pinnedAt).toBe(pinned.pinnedAt);
    await repo.remove(OWNER, "docs", row.id, restored.revision);
    const back = await touch("docs/a.docx", { intent: "save", editedAt: clock() });
    expect(back.id).toBe(row.id);
    expect(await livePaths()).toEqual(["docs/a.docx"]);
  });

  // Fault (Codex r8 P1 #2): a write runs with no database timeout, starts after its caller gave up, or commits after the caller was told it failed.
  it("bounds a write in the database and never commits past its caller's budget", async () => {
    const statements: string[] = [];
    let spent = false;
    const logged = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect, log: (event) => {
      statements.push(event.query.sql);
      // The row's own UPDATE, not the retention sweep that runs beside it.
      if (event.query.sql.startsWith("update") && event.query.sql.includes(`"revision" =`)) spent = true;
    } });
    try {
      await bootstrapOfficeHomeDatabase(logged);
      const bounded = new OfficeHomeRepository(logged, clock);
      const row = await bounded.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", edited: false });
      await expect(bounded.pin(OWNER, "docs", row.id, true, row.revision, { remainingMs: () => 0 })).rejects.toMatchObject({ code: "unavailable" });
      statements.length = 0;
      // The budget runs out while the UPDATE is in flight: the pin is rolled back.
      await expect(bounded.pin(OWNER, "docs", row.id, true, row.revision, { remainingMs: () => (spent ? 0 : 1_000) })).rejects.toMatchObject({ code: "unavailable" });
      expect(statements.slice(0, 2)).toEqual(["BEGIN", expect.stringMatching(/lock_timeout.*statement_timeout/s)]);
      expect((await bounded.page(OWNER, "docs", "recent", { limit: 1 })).records[0]).toMatchObject({ pinnedAt: null, revision: row.revision });
      for (const write of [
        () => bounded.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", intent: "anchor", anchor: { kind: "paragraph", index: 1, label: "p1" } }),
        () => bounded.remove(OWNER, "docs", row.id, row.revision + 1),
        () => bounded.restore(OWNER, "docs", row.id, row.revision + 2),
        () => bounded.import(OWNER, "docs", [{ path: "docs/b.docx", openedAt: "2026-12-01T00:00:00.000Z" }]),
      ]) {
        statements.length = 0;
        await write();
        expect(statements[1]).toMatch(/lock_timeout.*statement_timeout/s);
      }
    } finally {
      await logged.destroy();
    }
  });

  // Fault: imported microsecond timestamps make the next page skip rows.
  it("pages through imported rows that share a sub-millisecond timestamp", async () => {
    const entries = Array.from({ length: 5 }, (_, i) => ({ path: `docs/same-${i}.docx`, openedAt: "2026-12-01T00:00:00.123456Z" }));
    await repo.import(OWNER, "docs", entries);
    const first = await repo.page(OWNER, "docs", "recent", { limit: 2 });
    const seen = first.records.map((r) => r.path);
    let after = first.last;
    while (after) {
      const next = await repo.page(OWNER, "docs", "recent", { limit: 2, after });
      seen.push(...next.records.map((r) => r.path));
      after = next.last;
    }
    expect(seen.sort()).toEqual(entries.map((e) => e.path).sort());
  });

  // Fault: at the cap, eviction deletes a removed row inside its Undo window, or the Undo leaves the list at 501 live rows.
  it("keeps a removed row restorable at the 500-row cap, and the restore makes room for itself", async () => {
    await seed(500, "c");
    const victim = (await repo.page(OWNER, "docs", "recent", { limit: 1 })).records[0]!;
    const revision = await repo.remove(OWNER, "docs", victim.id, victim.revision);
    await touch("docs/new-after-remove.docx");
    const restored = await repo.restore(OWNER, "docs", victim.id, revision);
    expect(restored.id).toBe(victim.id);
    expect(await liveCount()).toBe(500);
    const paths = await livePaths();
    expect(paths).toContain(victim.path);
    expect(paths).toContain("docs/new-after-remove.docx");
    // The room comes from the oldest unpinned row, never from the restored one.
    expect(paths).not.toContain("docs/c-000.docx");
    expect(paths).toContain("docs/c-001.docx");
  });

  // Fault: pins are unbounded, so 500 pinned rows leave nothing to evict and every new file grows the list (501, 502, ...).
  it("refuses a pin past the pin cap, so a new file always finds room", async () => {
    await seed(500, "p");
    await pinNewest(OFFICE_HOME_MAX_PINNED - 1);
    const unpinned = (await db.selectFrom("office_home_items").selectAll().where("pinned_at", "is", null).orderBy("last_opened_at", "desc").limit(2).execute());
    const [last, over] = unpinned as [typeof unpinned[number], typeof unpinned[number]];
    const filled = await repo.pin(OWNER, "docs", last.id, true, Number(last.revision));
    expect(await repo.countPinned(OWNER, "docs")).toBe(OFFICE_HOME_MAX_PINNED);
    await expect(repo.pin(OWNER, "docs", over.id, true, Number(over.revision))).rejects.toMatchObject({ code: "limit" });
    const untouched = await db.selectFrom("office_home_items").select(["pinned_at", "revision"]).where("id", "=", over.id).executeTakeFirstOrThrow();
    expect([untouched.pinned_at, Number(untouched.revision)]).toEqual([null, Number(over.revision)]);
    // A stale or unknown row keeps its own answer at the cap.
    await expect(repo.pin(OWNER, "docs", over.id, true, Number(over.revision) + 5)).rejects.toMatchObject({ code: "conflict" });
    await expect(repo.pin(OWNER, "docs", "4f9f0a0e-4a8c-4a39-9d4c-0b1c1d1e1f10", true, 1)).rejects.toMatchObject({ code: "not_found" });
    // Pinning a row that is already pinned adds no pin, so the cap does not refuse it.
    const again = await repo.pin(OWNER, "docs", last.id, true, filled.revision);
    expect(again.pinnedAt).not.toBeNull();

    // The loop of the finding: open a new file at the cap, pin it, repeat. The open finds room; the pin is refused.
    const opened = await touch("docs/new.docx");
    expect(await liveCount()).toBe(500);
    expect(await repo.countPinned(OWNER, "docs")).toBe(OFFICE_HOME_MAX_PINNED);
    expect(await livePaths()).toContain("docs/new.docx");
    await expect(repo.pin(OWNER, "docs", opened.id, true, opened.revision)).rejects.toMatchObject({ code: "limit" });
    // Unpinning frees a pin.
    const freed = await repo.pin(OWNER, "docs", last.id, false, again.revision);
    expect(freed.pinnedAt).toBeNull();
    expect((await repo.pin(OWNER, "docs", opened.id, true, opened.revision)).pinnedAt).not.toBeNull();
  });

  // Fault: a pin takes the place of a removed pinned row, so its Undo brings back one pin too many.
  it("keeps the pin of a removed row reserved for its Undo, then frees it", async () => {
    await seed(450, "u");
    await pinNewest(OFFICE_HOME_MAX_PINNED);
    const pinned = (await repo.page(OWNER, "docs", "pinned", { limit: 1 })).records[0]!;
    const other = await db.selectFrom("office_home_items").selectAll().where("pinned_at", "is", null).limit(1).executeTakeFirstOrThrow();
    const revision = await repo.remove(OWNER, "docs", pinned.id, pinned.revision);
    await expect(repo.pin(OWNER, "docs", other.id, true, Number(other.revision))).rejects.toMatchObject({ code: "limit" });
    expect((await repo.restore(OWNER, "docs", pinned.id, revision)).pinnedAt).toBe(pinned.pinnedAt);
    expect(await repo.countPinned(OWNER, "docs")).toBe(OFFICE_HOME_MAX_PINNED);
    // Once the removal is past its retention the pin is free again.
    await repo.remove(OWNER, "docs", pinned.id, revision + 1);
    tick += 60;
    expect((await repo.pin(OWNER, "docs", other.id, true, Number(other.revision))).pinnedAt).not.toBeNull();
    expect(await repo.countPinned(OWNER, "docs")).toBe(OFFICE_HOME_MAX_PINNED);
    // The removal itself is kept longer than its Undo; restored that late it comes back without the pin it gave up.
    expect((await repo.restore(OWNER, "docs", pinned.id, revision + 2)).pinnedAt).toBeNull();
    expect(await repo.countPinned(OWNER, "docs")).toBe(OFFICE_HOME_MAX_PINNED);
  });

  // Fault: a growth path trusts that something is evictable; with every live row pinned the list grows past 500.
  it("refuses to grow a list whose 500 live rows are all pinned", async () => {
    await seed(500, "g");
    // Rows pinned before the pin cap existed (the state of the finding).
    await sql`UPDATE office_home_items SET pinned_at = last_opened_at`.execute(db);
    await expect(touch("docs/one-more.docx")).rejects.toMatchObject({ code: "limit" });
    await expect(touch("docs/one-more.docx", { intent: "save" })).rejects.toMatchObject({ code: "limit" });
    // An imported row is unpinned, so it is the one that makes room: nothing is kept of it.
    await repo.import(OWNER, "docs", [{ path: "docs/imported.docx", openedAt: "2026-12-01T00:00:00.000Z" }]);
    expect(await liveCount()).toBe(500);
    expect(await livePaths()).not.toContain("docs/imported.docx");
    // Reopening a file already on the home adds no row, so it still works.
    expect((await touch("docs/g-010.docx")).path).toBe("docs/g-010.docx");
    // A removed row cannot come back once its place is taken by another pinned row.
    const row = (await repo.page(OWNER, "docs", "recent", { limit: 1 })).records[0]!;
    const revision = await repo.remove(OWNER, "docs", row.id, row.revision);
    await touch("docs/fills-the-gap.docx");
    await sql`UPDATE office_home_items SET pinned_at = last_opened_at WHERE removed_at IS NULL`.execute(db);
    await expect(repo.restore(OWNER, "docs", row.id, revision)).rejects.toMatchObject({ code: "limit" });
    expect(await liveCount()).toBe(500);
    expect((await db.selectFrom("office_home_items").select("removed_at").where("id", "=", row.id).executeTakeFirstOrThrow()).removed_at).not.toBeNull();
  });

  // Fault: an import at the cap leaves the list over 500 live rows.
  it("an import at the cap keeps 500 live rows and every pin", async () => {
    await seed(500, "i");
    await pinNewest(10);
    const imported = await repo.import(OWNER, "docs", Array.from({ length: 100 }, (_, i) => ({ path: `docs/late-${i}.docx`, openedAt: new Date(Date.UTC(2026, 5, 1) + i * 1000).toISOString() })));
    expect(imported).toBe(100);
    expect(await liveCount()).toBe(500);
    expect(await repo.countPinned(OWNER, "docs")).toBe(10);
  });

  // Fault: removed rows are kept forever.
  it("deletes a removed row past its retention on the next touch", async () => {
    const row = await touch("docs/a.docx");
    await repo.remove(OWNER, "docs", row.id, row.revision);
    await repo.touch({ ownerId: OWNER, app: "docs", path: "docs/b.docx", source: "matrix_home", edited: false, at: new Date(Date.UTC(2026, 11, 8, 0, 20)) });
    const ids = (await db.selectFrom("office_home_items").select("id").execute()).map((r) => r.id);
    expect(ids).not.toContain(row.id);
  });

  // Fault (Codex r9 P1 3): the tombstone was purged after 30 s, so a save report held longer than that
  // (Sheets coalesces for about a minute) created a fresh row and the removed file came back.
  it("refuses a save report written before the removal for as long as one can arrive, purge included", async () => {
    const row = await touch("docs/a.docx");
    const savedAt = clock();
    const revision = await repo.remove(OWNER, "docs", row.id, row.revision);
    // A minute later another file is opened: the removal is still on record.
    tick += 60;
    await touch("docs/b.docx");
    await expect(touch("docs/a.docx", { intent: "save", editedAt: savedAt })).rejects.toMatchObject({ code: "not_found" });
    expect((await repo.restore(OWNER, "docs", row.id, revision)).id).toBe(row.id);
    await repo.remove(OWNER, "docs", row.id, revision + 1);
    // Past the retention the tombstone is purged, and a report that old no longer creates a row.
    tick += OFFICE_HOME_REMOVED_TTL_MS / 1000 + 60;
    await touch("docs/c.docx");
    expect((await db.selectFrom("office_home_items").select("id").where("id", "=", row.id).execute())).toEqual([]);
    await expect(touch("docs/a.docx", { intent: "save", editedAt: savedAt })).rejects.toMatchObject({ code: "not_found" });
    await expect(touch("docs/a.docx", { edited: true, editedAt: savedAt })).rejects.toMatchObject({ code: "not_found" });
    expect((await livePaths()).sort()).toEqual(["docs/b.docx", "docs/c.docx"]);
    // The same old report still updates a file that is on the home, and an open still adds one.
    expect((await touch("docs/b.docx", { intent: "save", editedAt: savedAt })).lastEditedAt).toBe(savedAt.toISOString());
    expect((await touch("docs/a.docx")).id).not.toBe(row.id);
  });

  // Fault (Codex r10 P2): the 501st removal evicted the oldest tombstone inside its reporting window, so a
  // save written before that removal and reported after it created a fresh row and the file came back.
  it("never creates a row from an owner's dated save, so a removal evicted at the cap stays removed", async () => {
    const row = await touch("docs/a.docx");
    const savedAt = clock();
    await repo.remove(OWNER, "docs", row.id, row.revision);
    await seed(OFFICE_HOME_MAX_REMOVED, "t");
    await sql`UPDATE office_home_items SET removed_at = ${clock()} WHERE removed_at IS NULL`.execute(db);
    const last = await touch("docs/b.docx");
    await repo.remove(OWNER, "docs", last.id, last.revision);
    expect(await db.selectFrom("office_home_items").select("id").where("id", "=", row.id).execute()).toEqual([]);
    await expect(touch("docs/a.docx", { intent: "save", editedAt: savedAt })).rejects.toMatchObject({ code: "not_found" });
    await expect(touch("docs/a.docx", { intent: "save", editedAt: clock() })).rejects.toMatchObject({ code: "not_found" });
    expect(await livePaths()).toEqual([]);
    // The Assistant's save is reported as it is written and may be the file's first row (spec 2788 §5).
    const agent = { kind: "agent", label: "Assistant" } as const;
    expect((await touch("docs/agent.docx", { intent: "save", editedAt: clock(), by: agent })).lastEditedBy).toEqual(agent);
  });

  // Fault (Codex r9 P1 3): with a long retention, opening and removing files in a loop grows the table without bound.
  it("keeps at most OFFICE_HOME_MAX_REMOVED removed rows per owner and app, dropping the oldest removal", async () => {
    await seed(OFFICE_HOME_MAX_REMOVED, "t");
    await sql`UPDATE office_home_items SET removed_at = last_opened_at + interval '340 days 23 hours 50 minutes'`.execute(db);
    const oldest = await db.selectFrom("office_home_items").select("id").orderBy("removed_at", "asc").limit(1).executeTakeFirstOrThrow();
    const other = await repo.touch({ ownerId: OWNER, app: "sheets", path: "sheets/kept.xlsx", source: "matrix_home", edited: false, at: clock() });
    await repo.remove(OWNER, "sheets", other.id, other.revision);
    const row = await touch("docs/a.docx");
    await repo.remove(OWNER, "docs", row.id, row.revision);
    const removed = await db.selectFrom("office_home_items").select(["id", "app"]).where("removed_at", "is not", null).execute();
    expect(removed.filter((r) => r.app === "docs")).toHaveLength(OFFICE_HOME_MAX_REMOVED);
    expect(removed.map((r) => r.id)).toContain(row.id);
    expect(removed.map((r) => r.id)).toContain(other.id);
    expect(removed.map((r) => r.id)).not.toContain(oldest.id);
    // Removed rows are not live rows: the list has room for 500 files again.
    expect(await liveCount()).toBe(0);
  });

  // Fault: unbounded growth, or eviction of pinned rows.
  it("evicts the oldest unpinned row past 500 and keeps pinned rows", async () => {
    const oldest = await touch("docs/old-0.docx");
    await repo.pin(OWNER, "docs", oldest.id, true, oldest.revision);
    const now = new Date(Date.UTC(2026, 0, 1));
    const rows = Array.from({ length: 499 }, (_, i) => ({ path: `docs/f-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(now.getTime() + i * 1000).toISOString() }));
    for (let i = 0; i < rows.length; i += 100) await repo.import(OWNER, "docs", rows.slice(i, i + 100));
    const count = async () => Number((await db.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n")).executeTakeFirstOrThrow()).n);
    expect(await count()).toBe(500);
    await touch("docs/new.docx");
    expect(await count()).toBe(500);
    const paths = (await db.selectFrom("office_home_items").select("path").execute()).map((r) => r.path);
    expect(paths).toContain("docs/old-0.docx");
    expect(paths).toContain("docs/new.docx");
    expect(paths).not.toContain("docs/f-000.docx");
    expect(paths).toContain("docs/f-001.docx");
  });

  // Fault: keyset pages repeat or skip rows when sort times tie.
  it("keyset pages never repeat or skip", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    await repo.import(OWNER, "docs", Array.from({ length: 25 }, (_, i) => ({ path: `docs/t-${i}.docx`, openedAt: i < 10 ? at : new Date(Date.UTC(2026, 11, 2, 0, i)).toISOString() })));
    const seen: string[] = [];
    let after: { at: string; id: string } | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = await repo.page(OWNER, "docs", "recent", { limit: 4, ...(after ? { after } : {}) });
      seen.push(...page.records.map((r) => r.path));
      if (!page.last) break;
      after = page.last;
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
  });

  // Fault: import overwrites or duplicates rows on a second run or a concurrent window.
  it("import twice inserts once and never overwrites an existing row", async () => {
    const opened = await touch("docs/a.docx", { anchor: { kind: "paragraph", index: 2, label: "Intro" } });
    const entries = [{ path: "docs/a.docx", openedAt: "2025-01-01T00:00:00.000Z" }, { path: "docs/b.docx", openedAt: "2025-01-01T00:00:00.000Z" }];
    const [one, two] = await Promise.all([repo.import(OWNER, "docs", entries), repo.import(OWNER, "docs", entries)]);
    expect(one + two).toBe(1);
    const a = (await repo.page(OWNER, "docs", "recent", { limit: 10 })).records.find((r) => r.path === "docs/a.docx");
    expect(a?.revision).toBe(opened.revision);
    expect(a?.anchor).toEqual(opened.anchor);
  });

  // Fault: rows leak across owners or apps.
  it("scopes every read and write to (owner, app)", async () => {
    const row = await touch("docs/a.docx");
    await repo.touch({ ownerId: "someone_else", app: "docs", path: "docs/x.docx", source: "matrix_home", edited: false });
    await repo.touch({ ownerId: OWNER, app: "sheets", path: "docs/a.docx", source: "matrix_home", edited: false });
    expect((await repo.page(OWNER, "docs", "recent", { limit: 10 })).records.map((r) => r.path)).toEqual(["docs/a.docx"]);
    await expect(repo.pin("someone_else", "docs", row.id, true, row.revision)).rejects.toMatchObject({ code: "not_found" });
    await expect(repo.pin(OWNER, "sheets", row.id, true, row.revision)).rejects.toMatchObject({ code: "not_found" });
  });

  // Fault (Codex r9 P1 1): the budget was read before the connection was checked out, so a removal that
  // waited for a connection past its deadline still ran its statements behind a caller told it failed.
  it("sends no statement for a write whose budget ran out while it waited for a connection", async () => {
    const statements: string[] = [];
    let checkedOut = false;
    const logged = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect, log: (event) => {
      statements.push(event.query.sql);
      if (/^begin$/i.test(event.query.sql)) checkedOut = true;
    } });
    try {
      await bootstrapOfficeHomeDatabase(logged);
      const bounded = new OfficeHomeRepository(logged, clock);
      const row = await bounded.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", edited: false });
      const budget = { remainingMs: () => (checkedOut ? 0 : 1_000) };
      for (const write of [
        () => bounded.remove(OWNER, "docs", row.id, row.revision, budget),
        () => bounded.pin(OWNER, "docs", row.id, true, row.revision, budget),
        () => bounded.touch({ ownerId: OWNER, app: "docs", path: "docs/a.docx", source: "matrix_home", intent: "save" }, budget),
      ]) {
        statements.length = 0; checkedOut = false;
        await expect(write()).rejects.toMatchObject({ code: "unavailable" });
        expect(statements.filter((statement) => !/^(begin|rollback)$/i.test(statement))).toEqual([]);
      }
      expect((await bounded.page(OWNER, "docs", "recent", { limit: 1 })).records[0]).toMatchObject({ pinnedAt: null, revision: row.revision });
    } finally {
      await logged.destroy();
    }
  });

  // Fault (Codex r9 P1 1): a client told `unavailable` recovers its Undo by restoring at baseRevision + 1;
  // any other revision after a remove (a sweep that bumps it, a double bump) loses that Undo.
  it("leaves a removed row at exactly baseRevision + 1, whatever the retention sweep does beside it", async () => {
    const [old, row] = [await touch("docs/old.docx"), await touch("docs/a.docx")];
    const oldPinned = await repo.pin(OWNER, "docs", old.id, true, old.revision);
    const oldRemoved = await repo.remove(OWNER, "docs", old.id, oldPinned.revision);
    expect(oldRemoved).toBe(oldPinned.revision + 1);
    const pinned = await repo.pin(OWNER, "docs", row.id, true, row.revision);
    // Not removed yet: the recovery restore says so instead of succeeding.
    await expect(repo.restore(OWNER, "docs", row.id, pinned.revision + 1)).rejects.toMatchObject({ code: "conflict" });
    // The sweep in this remove frees the older removal's pin; neither revision moves for it.
    tick += 60;
    const revision = await repo.remove(OWNER, "docs", row.id, pinned.revision);
    expect(revision).toBe(pinned.revision + 1);
    const stored = await db.selectFrom("office_home_items").select(["id", "revision", "pinned_at"]).where("id", "in", [old.id, row.id]).execute();
    const kept = (id: string) => stored.filter((r) => r.id === id).map((r) => [Number(r.revision), r.pinned_at === null]);
    expect(kept(row.id)).toEqual([[pinned.revision + 1, false]]);
    expect(kept(old.id)).toEqual([[oldRemoved, true]]);
    const restored = await repo.restore(OWNER, "docs", row.id, pinned.revision + 1);
    expect(restored).toMatchObject({ revision: pinned.revision + 2, pinnedAt: pinned.pinnedAt });
  });

  // Fault (Codex r10 P1 1): a removal whose COMMIT landed after its caller was told `unavailable` could not
  // be told from one that never happened: asking again answered `not_found`, so its Undo was a guess.
  it("answers a repeated remove under the same operation id with the removal that committed", async () => {
    const [opId, otherOp] = ["7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c11", "7f1f0c0e-6f0a-4f43-9d55-0a4f8f8b6c12"];
    const row = await touch("docs/a.docx");
    const pinned = await repo.pin(OWNER, "docs", row.id, true, row.revision);
    // The first answer is lost; the removal is committed.
    const revision = await repo.remove(OWNER, "docs", row.id, pinned.revision, undefined, opId);
    const tombstone = () => db.selectFrom("office_home_items").select(["removed_at", "revision"]).where("id", "=", row.id).executeTakeFirstOrThrow();
    const first = await tombstone();
    tick += 3;
    expect(await repo.remove(OWNER, "docs", row.id, pinned.revision, undefined, opId)).toBe(revision);
    // The repeat changed nothing: the Undo window of the row's pin is not refreshed.
    expect(await tombstone()).toEqual(first);
    // Another operation, or none, did not remove this row.
    await expect(repo.remove(OWNER, "docs", row.id, pinned.revision, undefined, otherOp)).rejects.toMatchObject({ code: "not_found" });
    await expect(repo.remove(OWNER, "docs", row.id, pinned.revision)).rejects.toMatchObject({ code: "not_found" });
    // Once undone, the operation is over: its repeat is a stale write, not a second removal.
    const restored = await repo.restore(OWNER, "docs", row.id, revision);
    await expect(repo.remove(OWNER, "docs", row.id, pinned.revision, undefined, opId)).rejects.toMatchObject({ code: "conflict" });
    expect(await livePaths()).toEqual(["docs/a.docx"]);
    // A removal that never happened is still made by its repeat.
    expect(await repo.remove(OWNER, "docs", row.id, restored.revision, undefined, otherOp)).toBe(restored.revision + 1);
  });

  // Fault (Codex r9 P1 5): pages of Pinned read around a pin swap had the same count, so a client could
  // not tell that the list it was paging had changed.
  it("gives the pinned list a version that changes with every change of its rows or order, and with nothing else", async () => {
    // One instant for every write: the version must not depend on the clock moving.
    const still = new OfficeHomeRepository(db, () => new Date(Date.UTC(2026, 11, 8, 1)));
    const version = async (app: "docs" | "sheets" = "docs") => (await still.pinState(OWNER, app)).version;
    const [a, b] = [await touch("docs/a.docx"), await touch("docs/b.docx")];
    const empty = await version();
    expect(await still.pinState(OWNER, "docs")).toEqual({ count: 0, version: empty });
    expect(empty).toMatch(/^.{1,64}$/);
    const pinnedA = await still.pin(OWNER, "docs", a.id, true, a.revision);
    const onlyA = await version();
    expect(onlyA).not.toBe(empty);
    expect(await version()).toBe(onlyA);
    expect(await version("sheets")).toBe(empty);
    // Opening, saving or moving the anchor of a pinned file, and any change to an unpinned one, leave it alone.
    await touch("docs/a.docx", { intent: "save" });
    const reopened = await touch("docs/a.docx");
    const removedB = await still.remove(OWNER, "docs", b.id, b.revision);
    const backB = await still.restore(OWNER, "docs", b.id, removedB);
    expect(await version()).toBe(onlyA);
    // The swap: A out, B in, same count, same instant.
    const unpinnedA = await still.pin(OWNER, "docs", a.id, false, reopened.revision);
    expect(await version()).toBe(empty);
    await still.pin(OWNER, "docs", b.id, true, backB.revision);
    const onlyB = await version();
    expect((await still.pinState(OWNER, "docs")).count).toBe(1);
    expect(onlyB).not.toBe(onlyA);
    // Removing a pinned row changes it; its Undo puts the same list, and the same version, back.
    const removed = await still.remove(OWNER, "docs", b.id, backB.revision + 1);
    expect(await version()).toBe(empty);
    await still.restore(OWNER, "docs", b.id, removed);
    expect(await version()).toBe(onlyB);
    // A row pinned again at another time sits elsewhere in Pinned: a different version.
    await repo.pin(OWNER, "docs", a.id, true, unpinnedA.revision);
    const both = await version();
    await sql`UPDATE office_home_items SET pinned_at = pinned_at + interval '1 second' WHERE id = ${a.id}`.execute(db);
    expect(await version()).not.toBe(both);
    expect(pinnedA.pinnedAt).not.toBeNull();
  });
});

describe("bootstrapOfficeHomeDatabase", () => {
  // Fault: a reboot re-runs a migration or records a version twice. (PGlite has
  // one session, so the advisory-lock race itself needs a real Postgres run.)
  it("applies each migration once across repeated boots", async () => {
    const fresh = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
    try {
      const results = [await bootstrapOfficeHomeDatabase(fresh), await bootstrapOfficeHomeDatabase(fresh), await bootstrapOfficeHomeDatabase(fresh)];
      expect(results.flatMap((r) => r.applied)).toEqual([1, 2]);
      const versions = await fresh.selectFrom("office_home_schema_migrations").select("version").orderBy("version").execute();
      expect(versions).toEqual([{ version: 1 }, { version: 2 }]);
    } finally {
      await fresh.destroy();
    }
  });
});
