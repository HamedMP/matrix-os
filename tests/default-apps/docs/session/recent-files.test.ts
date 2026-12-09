import { describe, expect, it, vi } from "vitest";
import { RECENT_FILES_TABLE, RecentFilesStore } from "../../../../home/apps/docs/src/session/index";
import { createFakeDb, type FakeDb } from "./fakes";
import { firstId, harness } from "./helpers";

function store(limit = 3) {
  const db = createFakeDb();
  let tick = 0;
  const recents = new RecentFilesStore({ db, limit, now: () => new Date(Date.UTC(2026, 10, 23, 10, 0, tick++)), log: () => undefined });
  return { db, recents };
}

/** The entries in the stored list row, read straight from the table. */
function storedEntries(db: FakeDb): unknown[] {
  const rows = db.rows(RECENT_FILES_TABLE);
  expect(rows).toHaveLength(1);
  return (rows[0]?.payload as { entries: unknown[] }).entries;
}

describe("recent files mirror to the office home", () => {
  // Fault (Codex P1): a Save as by the owner reached the home as a plain open, so a later
  // owner edit could leave the Continue card crediting the Assistant.
  it("tells the mirror whether the touch was an open, a Save as, or a save in place", async () => {
    const mirror = vi.fn(async () => undefined);
    const db = createFakeDb();
    const recents = new RecentFilesStore({ db, limit: 3, now: () => new Date(0), log: () => undefined, mirror });
    await recents.touch({ path: "Documents/a.docx", name: "a.docx" });
    const savedAsAt = "2026-11-23T10:00:00.000Z";
    const savedAt = "2026-11-23T10:01:00.000Z";
    await recents.touch({ path: "Documents/b.docx", name: "b.docx" }, { editedAt: savedAsAt });
    recents.saved("Documents/b.docx", savedAt);
    expect(mirror.mock.calls).toEqual([
      ["Documents/a.docx", "open", undefined],
      ["Documents/b.docx", "saved-as", savedAsAt],
      ["Documents/b.docx", "saved", savedAt],
    ]);
    // A save in place does not reorder or add to the recents slot.
    expect((await recents.list()).map((entry) => entry.path)).toEqual(["Documents/b.docx", "Documents/a.docx"]);
  });
});

describe("recent files", () => {
  it("lists documents newest first and moves a reopened one to the top", async () => {
    const { recents, db } = store();
    await recents.touch({ path: "Documents/a.docx", name: "a.docx" });
    await recents.touch({ path: "Documents/b.docx", name: "b.docx" });
    await recents.touch({ path: "Documents/a.docx", name: "a.docx" });
    expect((await recents.list()).map((entry) => entry.path)).toEqual(["Documents/a.docx", "Documents/b.docx"]);
    expect(storedEntries(db)).toHaveLength(2);
  });

  it("keeps at most the configured number of entries", async () => {
    const { recents, db } = store(3);
    for (const name of ["a", "b", "c", "d", "e"]) await recents.touch({ path: `${name}.docx`, name: `${name}.docx` });
    expect((await recents.list()).map((entry) => entry.name)).toEqual(["e.docx", "d.docx", "c.docx"]);
    expect(storedEntries(db)).toHaveLength(3);
  });

  it("removes an entry and ignores entries it cannot read", async () => {
    const { recents, db } = store();
    await recents.touch({ path: "a.docx", name: "a.docx" });
    const [row] = db.rows(RECENT_FILES_TABLE);
    const payload = row?.payload as { entries: unknown[] };
    const tampered = {
      ...payload,
      entries: [{ path: 42, name: null, openedAt: "2026-11-23T11:00:00.000Z" }, { path: "../escape.docx", name: "x", openedAt: "2026-11-23T11:00:01.000Z" }, ...payload.entries],
    };
    expect(await db.compareAndSwap(RECENT_FILES_TABLE, String(row?.id), payload, { payload: tampered })).toEqual({ ok: true });
    expect((await recents.list()).map((entry) => entry.path)).toEqual(["a.docx"]);
    await recents.remove("a.docx");
    expect(await recents.list()).toEqual([]);
  });

  it("records each change with one database statement", async () => {
    const { recents, db } = store(3);
    for (const name of ["a", "b", "c", "d", "b"]) await recents.touch({ path: `${name}.docx`, name: `${name}.docx` });
    await recents.remove("c.docx");
    // bulkInsert (ON CONFLICT DO NOTHING) creates the list once; every later change is one compare-and-swap.
    expect(db.writes).toEqual([`bulkInsert ${RECENT_FILES_TABLE}`, ...Array.from({ length: 5 }, () => `compareAndSwap ${RECENT_FILES_TABLE}`)]);
    expect(db.rows(RECENT_FILES_TABLE)).toHaveLength(1);
    expect((await recents.list()).map((entry) => entry.path)).toEqual(["b.docx", "d.docx"]);
  });

  it("keeps every document when two windows change the list at the same time", async () => {
    const db = createFakeDb();
    const first = new RecentFilesStore({ db, log: () => undefined });
    const second = new RecentFilesStore({ db, log: () => undefined });
    await Promise.all([first.touch({ path: "a.docx", name: "a.docx" }), second.touch({ path: "b.docx", name: "b.docx" })]);
    await Promise.all([first.touch({ path: "c.docx", name: "c.docx" }), second.touch({ path: "d.docx", name: "d.docx" })]);
    expect(db.rows(RECENT_FILES_TABLE)).toHaveLength(1);
    expect((await first.list()).map((entry) => entry.path).sort()).toEqual(["a.docx", "b.docx", "c.docx", "d.docx"]);
  });

  it("returns an empty list and logs when the store is unavailable", async () => {
    const db = createFakeDb();
    const log = vi.fn();
    const recents = new RecentFilesStore({ db, log });
    db.failNext();
    expect(await recents.list()).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("is updated by the session when a document opens or is saved under a new path", async () => {
    const db = createFakeDb();
    const recents = new RecentFilesStore({ db, log: () => undefined });
    const { session } = await harness({ "a.docx": ["Alpha"], "b.docx": ["Beta"] }, { recents });
    await session.open("a.docx");
    await session.open("b.docx");
    await session.saveAs("Documents/c.docx");
    await vi.waitFor(async () => expect((await recents.list()).map((entry) => entry.path)).toEqual(["Documents/c.docx", "b.docx", "a.docx"]));
  });

  // Fault (Codex P1): a save in place (manual or autosave) never reached the office home, so the
  // Continue card kept crediting the Assistant after the owner edited and saved.
  it("reports a save in place to the office home, at most once a minute per file", async () => {
    const mirror = vi.fn(async () => undefined);
    const recents = new RecentFilesStore({ db: createFakeDb(), log: () => undefined, mirror });
    const { session } = await harness({ "Documents/a.docx": ["Alpha"] }, { recents });
    await session.open("Documents/a.docx");
    session.apply([{ type: "insertText", at: { blockId: firstId(session), offset: 0 }, text: "x" }]);
    expect((await session.save()).status).toBe("saved");
    session.apply([{ type: "insertText", at: { blockId: firstId(session), offset: 0 }, text: "y" }]);
    expect((await session.save()).status).toBe("saved");
    const saves = mirror.mock.calls.filter(([, kind]) => kind === "saved");
    expect(saves.map(([path, kind]) => [path, kind])).toEqual([["Documents/a.docx", "saved"]]);
    // The write's own time goes with the report (Codex P1: a late report never outdates a newer edit).
    expect(saves[0]![2]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  // Fault (Codex P1): a save inside the minute was dropped for good, so after an Assistant edit
  // between two owner saves the home could still credit the Assistant.
  it("reports the last throttled save when the document is left", async () => {
    const mirror = vi.fn(async () => undefined);
    const recents = new RecentFilesStore({ db: createFakeDb(), log: () => undefined, mirror });
    const { session } = await harness({ "Documents/a.docx": ["Alpha"], "Documents/b.docx": ["Beta"] }, { recents });
    await session.open("Documents/a.docx");
    session.apply([{ type: "insertText", at: { blockId: firstId(session), offset: 0 }, text: "x" }]);
    await session.save();
    session.apply([{ type: "insertText", at: { blockId: firstId(session), offset: 0 }, text: "y" }]);
    await session.save();
    expect(mirror.mock.calls.filter(([, kind]) => kind === "saved")).toHaveLength(1);
    await session.open("Documents/b.docx");
    expect(mirror.mock.calls.filter(([path, kind]) => path === "Documents/a.docx" && kind === "saved")).toHaveLength(2);
  });

  it("does not stop a document from opening when the store fails", async () => {
    const db = createFakeDb();
    const recents = new RecentFilesStore({ db, log: () => undefined });
    const { session } = await harness({ "a.docx": ["Alpha"] }, { recents });
    db.failNext();
    expect(await session.open("a.docx")).toEqual({ status: "opened", path: "a.docx" });
  });
});
