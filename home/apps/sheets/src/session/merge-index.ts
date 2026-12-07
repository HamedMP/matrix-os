/**
 * Merged ranges indexed by row band, so that finding the merges a range
 * touches does not scan every merge of the sheet. A paste can make thousands
 * of merges at once; checking each against all the others would be slow.
 */

import type { CellRange } from "./engine";

/** Rows per band of the index. */
const BAND_ROWS = 64;
/** A merge spanning more bands than this goes on a short list checked by every lookup instead. */
const MAX_BANDS_PER_MERGE = 64;

export function rangeKey(range: CellRange): string {
  return `${range.start.row},${range.start.col},${range.end.row},${range.end.col}`;
}

export function rangesIntersect(a: CellRange, b: CellRange): boolean {
  return a.start.row <= b.end.row && b.start.row <= a.end.row && a.start.col <= b.end.col && b.start.col <= a.end.col;
}

export class MergeIndex {
  private readonly bands = new Map<number, CellRange[]>();
  private readonly tall: CellRange[] = [];
  private readonly keys = new Set<string>();

  constructor(merges: Iterable<CellRange>) {
    for (const merge of merges) this.add(merge);
  }

  add(merge: CellRange): void {
    this.keys.add(rangeKey(merge));
    const first = Math.floor(merge.start.row / BAND_ROWS);
    const last = Math.floor(merge.end.row / BAND_ROWS);
    if (last - first + 1 > MAX_BANDS_PER_MERGE) {
      this.tall.push(merge);
      return;
    }
    for (let band = first; band <= last; band++) {
      let list = this.bands.get(band);
      if (list === undefined) this.bands.set(band, (list = []));
      list.push(merge);
    }
  }

  /** True when exactly `range` is merged. */
  has(range: CellRange): boolean {
    return this.keys.has(rangeKey(range));
  }

  /** The merges that share a cell with `range`, each once. */
  touching(range: CellRange): CellRange[] {
    const found = new Set<CellRange>();
    for (const merge of this.tall) if (rangesIntersect(merge, range)) found.add(merge);
    const first = Math.floor(range.start.row / BAND_ROWS);
    const last = Math.floor(range.end.row / BAND_ROWS);
    if (this.bands.size < last - first + 1) {
      // A tall range: walking the filled bands is shorter than walking its rows.
      for (const list of this.bands.values()) for (const merge of list) if (rangesIntersect(merge, range)) found.add(merge);
    } else {
      for (let band = first; band <= last; band++) {
        for (const merge of this.bands.get(band) ?? []) if (rangesIntersect(merge, range)) found.add(merge);
      }
    }
    return [...found];
  }
}
