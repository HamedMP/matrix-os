import { describe, expect, it } from "vitest";
import { type SessionEvent, type SheetSession, openSheetSession } from "../../../../home/apps/sheets/src/session";
import { MAX_TRANSACTION_CELLS } from "../../../../home/apps/sheets/src/session/recorder";
import { sessionMessage } from "../../../../home/apps/sheets/src/session/file-io";
import { harness, sampleXlsx, settle } from "./fakes";

// Fault: an edit larger than the undo record went ahead, so a later failure left cells changed that nothing could put back.

async function open(): Promise<{ session: SheetSession; sheet: string; events: SessionEvent[] }> {
  const h = harness();
  h.files.put("Budget.xlsx", await sampleXlsx());
  const session = await openSheetSession(h.deps, "Budget.xlsx");
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, sheet: session.getState().activeSheetId, events };
}

/** `count` blocks of 1000 rows by 100 columns, one under the other: each small enough that no clamp cuts it. */
function blocks(count: number): Array<{ start: { row: number; col: number }; end: { row: number; col: number } }> {
  return Array.from({ length: count }, (_, i) => ({ start: { row: 10 + i * 1000, col: 0 }, end: { row: 10 + i * 1000 + 999, col: 99 } }));
}

describe("edits too large to take back", () => {
  it("refuses a format of several ranges that together touch more cells than one step keeps, before writing any", async () => {
    const { session, sheet, events } = await open();
    const ranges = blocks(Math.ceil(MAX_TRANSACTION_CELLS / 100_000) + 1);

    const result = session.setStyle(sheet, ranges, { font: { bold: true } });

    expect(result).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 10, 0).styleId).toBe(0);
    expect(session.getState()).toMatchObject({ dirty: false, canUndo: false });
    expect(events).toEqual([]);
  });

  it("checks every range of a format before it writes the first", async () => {
    const { session, sheet, events } = await open();
    // The second range is a whole sheet: cut to the used area plus a margin it is still far too large.
    session.transact("Seed", (tx) => tx.workbook.setCell(sheet, { row: 1_048_575, col: 16_383 }, 1));
    events.length = 0;
    const whole = { start: { row: 0, col: 0 }, end: { row: 1_048_575, col: 16_383 } };

    const result = session.setStyle(sheet, [{ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }, whole], { font: { bold: true } });

    expect(result).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 0, 0).styleId).toBe(0);
    expect(events).toEqual([]);
  });

  it("refuses cell edits and pasted text past the limit before writing any", async () => {
    const { session, sheet } = await open();
    const edits = Array.from({ length: MAX_TRANSACTION_CELLS + 1 }, (_, i) => ({ sheet, row: 10 + Math.floor(i / 1000), col: i % 1000, value: 1 }));
    expect(session.applyEdits(edits)).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 10, 0).value).toBeNull();

    const rows = Array.from({ length: Math.floor(MAX_TRANSACTION_CELLS / 1000) + 1 }, () => Array.from({ length: 1000 }, () => "1"));
    expect(session.setInputs(sheet, { row: 10, col: 0 }, rows)).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 10, 0).value).toBeNull();
    expect(session.getState()).toMatchObject({ dirty: false, canUndo: false });
  });

  it("refuses to clear more stored cells than one step keeps, before clearing any", async () => {
    const { session, sheet } = await open();
    const ranges = blocks(Math.ceil(MAX_TRANSACTION_CELLS / 100_000) + 1);
    for (const range of ranges) session.workbook.setStyle(sheet, range, { font: { bold: true } });
    const styled = session.cell(sheet, 10, 0).styleId;
    expect(styled).not.toBe(0);

    expect(session.clear(sheet, ranges, "formats")).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 10, 0).styleId).toBe(styled);
    // A few stored cells in a vast range are cleared as usual.
    expect(session.clear(sheet, [{ start: { row: 0, col: 0 }, end: { row: 2, col: 16_383 } }], "all")).toEqual({ ok: true });
    expect(session.cell(sheet, 0, 0).value).toBeNull();
  }, 60_000);

  it("counts what a step already claimed when another edit joins it", async () => {
    const { session, sheet } = await open();
    const result = session.transact("Joined", (tx) => {
      tx.reserve(MAX_TRANSACTION_CELLS);
      tx.workbook.setCell(sheet, { row: 0, col: 0 }, 5);
      const inner = session.applyEdits([{ sheet, row: 1, col: 0, value: 6 }]);
      if (!inner.ok) throw new Error("joined edit refused");
    });
    expect(result).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 0, 0).value).toBe(1);
    expect(session.cell(sheet, 1, 0).value).toBe(2);
  });

  // Fault: a merge cleared more cells than undo keeps; the history was dropped while the merge reported success.
  it("refuses a merge that would clear more cells than one step keeps, changing nothing", async () => {
    const { session, sheet, events } = await open();
    const filled = MAX_TRANSACTION_CELLS + 2;
    session.workbook.setRange(sheet, { row: 0, col: 0 }, Array.from({ length: filled }, (_, i) => [i + 1]));
    await settle();
    expect(session.setCellInput(sheet, { row: 0, col: 5 }, "kept")).toEqual({ ok: true });
    events.length = 0;

    const result = session.mergeCells(sheet, { start: { row: 0, col: 0 }, end: { row: filled - 1, col: 0 } });

    expect(result).toMatchObject({ ok: false, code: "too_many_cells", message: sessionMessage("too_many_cells") });
    expect(session.cell(sheet, 1, 0).value).toBe(2);
    expect(session.cell(sheet, filled - 1, 0).value).toBe(filled);
    expect(session.sheet(sheet).mergedRanges).toEqual([]);
    expect(session.getState()).toMatchObject({ canUndo: true, undoLabel: "Typing" });
    expect(events).toEqual([]);
    expect(session.undo()).toEqual({ ok: true });
    expect(session.cell(sheet, 0, 5).value).toBeNull();
  }, 120_000);

  it("still merges and undoes a merge that clears cells within the limit", async () => {
    const { session, sheet } = await open();
    session.transact("Seed", (tx) => tx.workbook.setRange(sheet, { row: 10, col: 0 }, [[1, 2, 3], [4, 5, 6], [7, 8, 9]]));
    const range = { start: { row: 10, col: 0 }, end: { row: 12, col: 2 } };

    expect(session.mergeCells(sheet, range)).toEqual({ ok: true });
    expect(session.sheet(sheet).mergedRanges).toEqual([range]);
    expect(session.cell(sheet, 10, 0).value).toBe(1);
    expect(session.cell(sheet, 12, 2).value).toBeNull();

    expect(session.undo()).toEqual({ ok: true });
    expect(session.sheet(sheet).mergedRanges).toEqual([]);
    expect(session.cell(sheet, 12, 2).value).toBe(9);
    expect(session.cell(sheet, 11, 1).value).toBe(5);
  });

  it("refuses to delete rows holding more cells than one step keeps, changing nothing", async () => {
    const { session, sheet } = await open();
    const rows = Math.floor(MAX_TRANSACTION_CELLS / 1000) + 1;
    session.workbook.setRange(sheet, { row: 20, col: 0 }, Array.from({ length: rows }, () => Array.from({ length: 1000 }, () => 1)));
    await settle();
    expect(session.setCellInput(sheet, { row: 0, col: 5 }, "kept")).toEqual({ ok: true });

    expect(session.deleteRows(sheet, 20, rows)).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 20 + rows - 1, 999).value).toBe(1);
    expect(session.getState()).toMatchObject({ canUndo: true, undoLabel: "Typing" });
  }, 120_000);

  // Fault: a step that wrote past the undo record without reserving reported success and dropped the whole history.
  it("fails and takes back a step that overflows the undo record without reserving", async () => {
    const { session, sheet } = await open();
    expect(session.setCellInput(sheet, { row: 0, col: 5 }, "kept")).toEqual({ ok: true });
    const rows = Math.floor(MAX_TRANSACTION_CELLS / 1000) + 1;

    const result = session.transact("Unreserved", (tx) => {
      tx.workbook.setCell(sheet, { row: 0, col: 0 }, 99);
      tx.workbook.setRange(sheet, { row: 20, col: 0 }, Array.from({ length: rows }, () => Array.from({ length: 1000 }, () => 1)));
    });

    expect(result).toMatchObject({ ok: false, code: "too_many_cells" });
    expect(session.cell(sheet, 0, 0).value).toBe(1);
    expect(session.cell(sheet, 20, 0).value).toBeNull();
    // What could not be put back stays a change to save, and the history no longer describes the workbook.
    expect(session.getState()).toMatchObject({ dirty: true, canUndo: false });
  }, 120_000);

  it("marks the workbook changed and drops the history when a failed step changed more than it could put back", async () => {
    const { session, sheet, events } = await open();
    const result = session.transact("Too big", (tx) => {
      for (const range of blocks(Math.ceil(MAX_TRANSACTION_CELLS / 100_000) + 1)) tx.workbook.setStyle(sheet, range, { font: { bold: true } });
      throw new Error("boom");
    });
    expect(result).toMatchObject({ ok: false });
    expect(session.getState()).toMatchObject({ dirty: true, canUndo: false });
    expect(events.some((event) => event.type === "change")).toBe(true);
  }, 120_000);
});
