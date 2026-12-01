// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CellRange, Workbook } from "../../../../home/apps/_shared/office-engine/index";
import { type GridHarness, renderGrid } from "./harness";

afterEach(cleanup);

const notice = (h: GridHarness) => h.container.querySelector(".sg-notice")?.textContent ?? "";
const value = (h: GridHarness, row: number, col: number) => h.session.workbook.getCell(h.sheet, { row, col }).value;
const merges = (h: GridHarness) =>
  h.session
    .sheet(h.sheet)
    .mergedRanges.map((range) => `${range.start.row},${range.start.col}:${range.end.row},${range.end.col}`)
    .sort();
const span = (row: number, col: number, endRow: number, endCol: number): CellRange => ({ start: { row, col }, end: { row: endRow, col: endCol } });

/** A1:B1 merged holding "title"; A2 = 1, B2 = 2; `more` adds to it. */
async function mergedTitle(more?: (workbook: Workbook, sheet: string) => void): Promise<GridHarness> {
  return renderGrid((workbook: Workbook, sheet: string) => {
    workbook.setRange(sheet, { row: 0, col: 0 }, [["title", null], [1, 2]]);
    workbook.mergeCells(sheet, span(0, 0, 0, 1));
    more?.(workbook, sheet);
  });
}

function clip(h: GridHarness, range: CellRange, cut: boolean): { text: string; html: string } {
  act(() => h.controller.select(range));
  let payload: ReturnType<typeof h.controller.cut> = null;
  act(() => {
    payload = cut ? h.controller.cut() : h.controller.copy();
  });
  expect(payload).not.toBeNull();
  return payload!;
}

function pasteAt(h: GridHarness, row: number, col: number, payload: { text: string; html: string }): boolean {
  act(() => h.controller.select({ row, col }));
  let pasted = false;
  act(() => {
    pasted = h.controller.paste(payload);
  });
  return pasted;
}

// Outcome: a merged cell that is cut and pasted arrives merged, and its old place is a plain cell again.
// Fault: the content moves but the merge stays behind, empty, and the pasted cells are not merged.
describe("cut and paste carries merged cells", () => {
  it("moves the merge with its content, and undo and redo restore both merges exactly", async () => {
    const h = await mergedTitle();
    expect(pasteAt(h, 0, 3, clip(h, span(0, 0, 0, 1), true))).toBe(true);
    expect([value(h, 0, 0), value(h, 0, 3)]).toEqual([null, "title"]);
    expect(merges(h)).toEqual(["0,3:0,4"]);
    act(() => {
      h.controller.undo();
    });
    expect([value(h, 0, 0), value(h, 0, 3)]).toEqual(["title", null]);
    expect(merges(h)).toEqual(["0,0:0,1"]);
    act(() => {
      h.controller.redo();
    });
    expect(merges(h)).toEqual(["0,3:0,4"]);
    expect(value(h, 0, 3)).toBe("title");
    h.unmount();
  });

  it("moves a merge onto a place that overlaps where it was", async () => {
    // A1 = "x" and B1:C1 merged "title"; A1:C1 moves one column right, so the merge lands on C1:D1.
    const h = await renderGrid((workbook: Workbook, sheet: string) => {
      workbook.setRange(sheet, { row: 0, col: 0 }, [["x", "title"]]);
      workbook.mergeCells(sheet, span(0, 1, 0, 2));
    });
    expect(pasteAt(h, 0, 1, clip(h, span(0, 0, 0, 2), true))).toBe(true);
    expect(merges(h)).toEqual(["0,2:0,3"]);
    expect([value(h, 0, 0), value(h, 0, 1), value(h, 0, 2)]).toEqual([null, "x", "title"]);
    h.unmount();
  });

  it("refuses a paste whose moved merge would overlap a merge already there, and changes nothing", async () => {
    const h = await mergedTitle((workbook, sheet) => {
      workbook.setCell(sheet, { row: 0, col: 4 }, "other");
      workbook.mergeCells(sheet, span(0, 4, 0, 5));
    });
    expect(pasteAt(h, 0, 3, clip(h, span(0, 0, 0, 1), true))).toBe(false);
    expect(notice(h)).toContain("merged");
    expect(merges(h)).toEqual(["0,0:0,1", "0,4:0,5"]);
    expect([value(h, 0, 0), value(h, 0, 3), value(h, 0, 4)]).toEqual(["title", null, "other"]);
    h.unmount();
  });

  it("refuses a cut that takes only part of a merged cell", async () => {
    // Region/Amount filtered to East hides row 3; C2:C3 is merged, so a cut of C1:C3 takes only half of it.
    const h = await renderGrid((workbook: Workbook, sheet: string) => {
      workbook.setRange(sheet, { row: 0, col: 0 }, [["Region", "Amount"], ["East", 1], ["West", 2], ["East", 3]]);
      workbook.setCell(sheet, { row: 1, col: 2 }, "m");
      workbook.mergeCells(sheet, span(1, 2, 2, 2));
    });
    act(() => h.controller.filter({ range: span(0, 0, 3, 1), criteria: [{ col: 0, values: ["East"] }] }));
    act(() => h.controller.select(span(0, 2, 2, 2)));
    let payload: ReturnType<typeof h.controller.cut> = null;
    act(() => {
      payload = h.controller.cut();
    });
    expect(payload).toBeNull();
    expect(notice(h)).toContain("merged");
    expect(merges(h)).toEqual(["1,2:2,2"]);
    h.unmount();
  });
});

// Outcome: copying a merged cell pastes a merged cell of the same shape, as other spreadsheets do.
// Fault: the copy arrives as plain cells, so a heading no longer spans its columns.
describe("copy and paste carries merged cells", () => {
  it("merges the pasted cells like the copied ones, keeps the source merged, and undo removes the new merge", async () => {
    const h = await mergedTitle();
    expect(pasteAt(h, 3, 0, clip(h, span(0, 0, 1, 1), false))).toBe(true);
    expect([value(h, 3, 0), value(h, 4, 0), value(h, 4, 1)]).toEqual(["title", 1, 2]);
    expect(merges(h)).toEqual(["0,0:0,1", "3,0:3,1"]);
    act(() => {
      h.controller.undo();
    });
    expect(merges(h)).toEqual(["0,0:0,1"]);
    expect(value(h, 3, 0)).toBeNull();
    h.unmount();
  });

  it("refuses a paste whose merged cells would overlap a merge already there", async () => {
    const h = await mergedTitle((workbook, sheet) => workbook.mergeCells(sheet, span(3, 1, 3, 2)));
    expect(pasteAt(h, 3, 0, clip(h, span(0, 0, 0, 1), false))).toBe(false);
    expect(notice(h)).toContain("merged");
    expect(merges(h)).toEqual(["0,0:0,1", "3,1:3,2"]);
    h.unmount();
  });
});

interface MergeStep {
  kind: string;
  added?: CellRange[];
  removed?: CellRange[];
  before?: CellRange[];
  after?: CellRange[];
}

/** The merged ranges the last undo entry keeps, counted over all its merge steps. */
function keptMergeRanges(h: GridHarness): number {
  const history = (h.session as unknown as { recorder: { history: { peekUndo(): { steps: MergeStep[] } | null } } }).recorder.history;
  const entry = history.peekUndo();
  expect(entry).not.toBeNull();
  let kept = 0;
  for (const step of entry!.steps) {
    if (step.kind !== "merges") continue;
    kept += (step.added?.length ?? 0) + (step.removed?.length ?? 0) + (step.before?.length ?? 0) + (step.after?.length ?? 0);
  }
  return kept;
}

// Outcome: a merged cell pasted over a tall selection makes every merge in one quick step that undo can take back.
// Fault: each new merge snapshots the whole growing merge list, so the paste freezes Sheets and its undo entry holds ~100M ranges.
describe("pasting many merged cells", () => {
  it("pastes a merged cell into 10,000 places quickly, keeps only the new merges for undo, and undo and redo restore them", async () => {
    const h = await mergedTitle();
    const payload = clip(h, span(0, 0, 0, 1), false);
    act(() => h.controller.select(span(2, 0, 10_001, 1)));
    let pasted = false;
    const started = performance.now();
    act(() => {
      pasted = h.controller.paste(payload);
    });
    const took = performance.now() - started;
    expect(pasted).toBe(true);
    expect(took).toBeLessThan(5_000);
    expect(merges(h)).toHaveLength(10_001);
    expect(value(h, 10_001, 0)).toBe("title");
    expect(keptMergeRanges(h)).toBe(10_000);
    const after = merges(h);
    act(() => {
      h.controller.undo();
    });
    expect(merges(h)).toEqual(["0,0:0,1"]);
    expect(value(h, 10_001, 0)).toBeNull();
    act(() => {
      h.controller.redo();
    });
    expect(merges(h)).toEqual(after);
    h.unmount();
  });

  it("refuses a paste that would make more merged cells than one step takes, and changes nothing", async () => {
    const h = await mergedTitle();
    const payload = clip(h, span(0, 0, 0, 1), false);
    act(() => h.controller.select(span(2, 0, 10_002, 1)));
    let pasted = true;
    act(() => {
      pasted = h.controller.paste(payload);
    });
    expect(pasted).toBe(false);
    expect(notice(h)).toContain("merged cells");
    expect(merges(h)).toEqual(["0,0:0,1"]);
    expect(value(h, 2, 0)).toBeNull();
    h.unmount();
  });

  it("keeps only the moved merge for the undo of a cut and paste, however many other merges the sheet has", async () => {
    const h = await mergedTitle((workbook, sheet) => {
      for (let row = 10; row < 510; row++) workbook.mergeCells(sheet, span(row, 0, row, 1));
    });
    expect(pasteAt(h, 0, 3, clip(h, span(0, 0, 0, 1), true))).toBe(true);
    expect(keptMergeRanges(h)).toBe(2);
    h.unmount();
  });
});
