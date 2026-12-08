import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kysely, sql } from "kysely";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeError } from "../../../../packages/gateway/src/office/home/errors.js";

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

  // Fault: at the cap, eviction deletes a removed row inside its Undo window.
  it("keeps a removed row restorable at the 500-row cap", async () => {
    const entries = Array.from({ length: 500 }, (_, i) => ({ path: `docs/c-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
    for (let i = 0; i < entries.length; i += 100) await repo.import(OWNER, "docs", entries.slice(i, i + 100));
    const victim = (await repo.page(OWNER, "docs", "recent", { limit: 1 })).records[0]!;
    const revision = await repo.remove(OWNER, "docs", victim.id, victim.revision);
    await touch("docs/new-after-remove.docx");
    const restored = await repo.restore(OWNER, "docs", victim.id, revision);
    expect(restored.id).toBe(victim.id);
    const live = await db.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n")).where("removed_at", "is", null).executeTakeFirstOrThrow();
    expect(Number(live.n)).toBeLessThanOrEqual(501);
  });

  // Fault: removed rows are kept forever.
  it("deletes a removed row older than 30 s on the next touch", async () => {
    const row = await touch("docs/a.docx");
    await repo.remove(OWNER, "docs", row.id, row.revision);
    await repo.touch({ ownerId: OWNER, app: "docs", path: "docs/b.docx", source: "matrix_home", edited: false, at: new Date(Date.UTC(2026, 11, 8, 0, 5)) });
    const ids = (await db.selectFrom("office_home_items").select("id").execute()).map((r) => r.id);
    expect(ids).not.toContain(row.id);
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
});

describe("bootstrapOfficeHomeDatabase", () => {
  // Fault: a reboot re-runs a migration or records a version twice. (PGlite has
  // one session, so the advisory-lock race itself needs a real Postgres run.)
  it("applies each migration once across repeated boots", async () => {
    const fresh = new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
    try {
      const results = [await bootstrapOfficeHomeDatabase(fresh), await bootstrapOfficeHomeDatabase(fresh), await bootstrapOfficeHomeDatabase(fresh)];
      expect(results.flatMap((r) => r.applied)).toEqual([1]);
      const versions = await fresh.selectFrom("office_home_schema_migrations").select("version").execute();
      expect(versions).toEqual([{ version: 1 }]);
    } finally {
      await fresh.destroy();
    }
  });
});
