/**
 * Merged cells that travel with a copy or a cut. A merge wholly inside the
 * copied block arrives merged at the same shape where the block is pasted; a
 * cut also unmerges it where it was. A cut that takes only part of a merge,
 * and a paste whose merges would overlap merges already there, are refused.
 */

import type { CellRange } from "../session/engine";

export const CUT_PART_OF_MERGE = "Cut takes whole merged cells only. Select all of the merged cell, or unmerge it first.";
export const PASTE_OVER_MERGE = "The pasted cells would overlap merged cells already there. Unmerge them first, then try again.";

function intersects(a: CellRange, b: CellRange): boolean {
  return a.start.row <= b.end.row && b.start.row <= a.end.row && a.start.col <= b.end.col && b.start.col <= a.end.col;
}

function within(inner: CellRange, outer: CellRange): boolean {
  return inner.start.row >= outer.start.row && inner.end.row <= outer.end.row && inner.start.col >= outer.start.col && inner.end.col <= outer.end.col;
}

function same(a: CellRange, b: CellRange): boolean {
  return a.start.row === b.start.row && a.start.col === b.start.col && a.end.row === b.end.row && a.end.col === b.end.col;
}

/** The merges wholly inside `range`, and whether another one crosses its border. */
export function mergesWithin(merges: readonly CellRange[], range: CellRange): { inside: CellRange[]; partial: boolean } {
  const inside: CellRange[] = [];
  let partial = false;
  for (const merge of merges) {
    if (!intersects(merge, range)) continue;
    if (within(merge, range)) inside.push(merge);
    else partial = true;
  }
  return { inside, partial };
}

/**
 * Where the copied merges land when the block's rows go to `rows` (one sheet
 * row per copied row, in order) and its first column to `col`. A merge whose
 * rows were not all copied, or whose landing rows are not consecutive (a
 * filter hides some of them), is left out: it cannot keep its shape there.
 */
export function landedMerges(inside: readonly CellRange[], copiedRows: readonly number[], firstCol: number, rows: readonly number[], col: number): CellRange[] {
  const out: CellRange[] = [];
  for (const merge of inside) {
    const top = copiedRows.indexOf(merge.start.row);
    const bottom = copiedRows.indexOf(merge.end.row);
    if (top < 0 || bottom < 0 || bottom - top !== merge.end.row - merge.start.row) continue;
    const startRow = rows[top];
    const endRow = rows[bottom];
    if (startRow === undefined || endRow === undefined || endRow - startRow !== bottom - top) continue;
    out.push({ start: { row: startRow, col: col + merge.start.col - firstCol }, end: { row: endRow, col: col + merge.end.col - firstCol } });
  }
  return out;
}

/** The merges of `existing` that are not in `leaving`. */
export function mergesStaying(existing: readonly CellRange[], leaving: readonly CellRange[]): CellRange[] {
  return existing.filter((merge) => !leaving.some((gone) => same(gone, merge)));
}

/**
 * The landed merges still to be made: one already merged at exactly that
 * place is left alone. Null when one would overlap a merge of `existing`
 * (other than those in `leaving`, which the paste removes first).
 */
export function mergesToMake(landed: readonly CellRange[], existing: readonly CellRange[], leaving: readonly CellRange[] = []): CellRange[] | null {
  const staying = mergesStaying(existing, leaving);
  const out: CellRange[] = [];
  for (const merge of landed) {
    if (staying.some((other) => same(other, merge))) continue;
    if (staying.some((other) => intersects(other, merge))) return null;
    out.push(merge);
  }
  return out;
}
