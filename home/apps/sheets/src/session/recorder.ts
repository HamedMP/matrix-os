/**
 * Records what an edit changes so that it can be undone.
 *
 * The recorder listens to the engine's cell mutations. Between `begin` and
 * `commit` every changed cell is kept once, with its content before the first
 * change and after the last, and what its element held besides that content
 * (rich text runs, cell metadata) before the first change. Structure and layout edits go through the
 * recorder's own methods, which make the change and note how to reverse it.
 *
 * A mutation that arrives outside a transaction (someone edited the workbook
 * directly) is reported through `onUntracked`; the session then clears the
 * history, because the recorded steps no longer describe the workbook.
 */

import {
  type CellChange,
  type CellMutation,
  type CellRange,
  type DefinedName,
  type FrozenPanes,
  type RawCell,
  type SheetId,
  type Workbook,
  type WorkbookInternals,
  getWorkbookInternals,
  isOfficeError,
} from "./engine";
import { MAX_TRANSACTION_CELLS, type MergeChange, type Transaction } from "./edits";
import { SheetSessionError } from "./file-io";
import { MergeIndex, rangeKey } from "./merge-index";
import { forEachStoredCell } from "./stored-cells";
import {
  type BandCell,
  type CellDelta,
  type DeletedBand,
  History,
  type HistoryEntry,
  type HistoryStep,
  type Rewritten,
  type SheetFeatures,
  applyEntry,
  structuralSheets,
} from "./history";

export { MAX_TRANSACTION_CELLS };

interface OpenTransaction {
  label: string;
  steps: HistoryStep[];
  cells: Map<string, CellDelta>;
  /** True when the transaction changed more cells than the history keeps. */
  overflow: boolean;
  /** The cells its edits claimed with `reserve` before writing them. */
  reserved: number;
}

/** The names in `before` that `after` no longer holds as they were. */
function changedNames(before: readonly DefinedName[], after: readonly DefinedName[]): DefinedName[] {
  return before.filter((name) => !after.some((now) => now.name === name.name && now.scope === name.scope && now.refersTo === name.refersTo));
}

function sameRaw(a: RawCell, b: RawCell): boolean {
  if (a.formula !== b.formula || a.styleId !== b.styleId) return false;
  if (a.value === b.value) return true;
  if (a.value !== null && b.value !== null && typeof a.value === "object" && typeof b.value === "object") {
    return a.value.code === b.value.code;
  }
  return false;
}

export class Recorder {
  readonly history = new History();
  readonly internals: WorkbookInternals;
  private readonly stop: () => void;
  private open: OpenTransaction | null = null;
  /** True while undo, redo or a rollback writes to the workbook. */
  private replaying = false;
  /** Where rewrite mutations go during a structural edit: a list, or null to drop them. */
  private rewrites: CellDelta[] | null | undefined = undefined;

  constructor(
    readonly workbook: Workbook,
    private readonly onUntracked: () => void,
  ) {
    this.internals = getWorkbookInternals(workbook);
    this.stop = this.internals.onCellMutation((mutation) => this.onMutation(mutation));
  }

  detach(): void {
    this.stop();
  }

  get active(): boolean {
    return this.open !== null;
  }

  private onMutation(mutation: CellMutation): void {
    if (this.replaying) return;
    if (mutation.reason === "rewrite" && this.rewrites !== undefined) {
      this.rewrites?.push({ sheet: mutation.sheet, row: mutation.row, col: mutation.col, before: mutation.before, after: mutation.after });
      return;
    }
    const open = this.open;
    if (open === null) {
      this.onUntracked();
      return;
    }
    const key = `${mutation.sheet}|${mutation.row}|${mutation.col}`;
    const known = open.cells.get(key);
    if (known !== undefined) {
      known.after = mutation.after;
      return;
    }
    if (open.cells.size >= MAX_TRANSACTION_CELLS) {
      open.overflow = true;
      return;
    }
    // Read now: the engine changes the element once the listener returns.
    const beforeMarkup = mutation.beforeMarkup?.() ?? null;
    open.cells.set(key, { sheet: mutation.sheet, row: mutation.row, col: mutation.col, before: mutation.before, after: mutation.after, beforeMarkup });
  }

  begin(label: string): void {
    if (this.open !== null) throw new Error("a transaction is already open");
    this.open = { label, steps: [], cells: new Map(), overflow: false, reserved: 0 };
  }

  /**
   * Claims room for `cells` changed cells in the open transaction. Edits call
   * it before they write, so an edit too large to take back is refused while
   * the workbook is still as it was.
   */
  reserve(cells: number): void {
    const open = this.requireOpen();
    if (!Number.isFinite(cells) || cells < 0) throw new SheetSessionError("too_many_cells");
    if (open.reserved + cells > MAX_TRANSACTION_CELLS) throw new SheetSessionError("too_many_cells");
    open.reserved += cells;
  }

  /** Closes the cell changes gathered so far into a step, so that a structural step can follow. */
  private flushCells(open: OpenTransaction): void {
    if (open.cells.size === 0) return;
    const deltas: CellDelta[] = [];
    // A cell that ends with its first content may still have lost its rich text on the way: keep it to put that back.
    for (const delta of open.cells.values()) if (!sameRaw(delta.before, delta.after) || (delta.beforeMarkup ?? null) !== null) deltas.push(delta);
    open.cells = new Map();
    if (deltas.length > 0) open.steps.push({ kind: "cells", deltas });
  }

  private requireOpen(): OpenTransaction {
    if (this.open === null) throw new Error("no transaction is open");
    return this.open;
  }

  /**
   * Ends the transaction. Returns the entry that went on the undo stack, or
   * null when nothing changed.
   *
   * Throws `too_many_cells`, leaving the transaction open for `rollback`, when
   * it changed more cells than it kept: such a step cannot be undone, so it
   * must not count as done.
   */
  commit(): { entry: HistoryEntry | null; changed: boolean } {
    const open = this.requireOpen();
    this.flushCells(open);
    if (open.overflow) throw new SheetSessionError("too_many_cells");
    this.open = null;
    if (open.steps.length === 0) return { entry: null, changed: false };
    const entry: HistoryEntry = { label: open.label, steps: open.steps };
    this.history.push(entry);
    return { entry, changed: true };
  }

  /**
   * Takes back everything the open transaction did and drops it. `accepted`
   * are the proposed changes it accepted by writing over their cells; they
   * are proposed again, so they stay pending for review.
   *
   * Returns false when the transaction changed more than it kept, so part of
   * it stays in the workbook: the history is cleared, and the session must
   * treat the workbook as changed.
   */
  rollback(accepted: readonly CellChange[] = []): boolean {
    const open = this.requireOpen();
    this.flushCells(open);
    this.open = null;
    if (open.overflow) this.history.clear();
    const steps: HistoryStep[] = accepted.length > 0 ? [{ kind: "accepted", changes: [...accepted] }, ...open.steps] : open.steps;
    this.replay(() => applyEntry(this.internals, { label: open.label, steps }, false));
    return !open.overflow;
  }

  private replay(run: () => void): void {
    this.replaying = true;
    try {
      run();
    } finally {
      this.replaying = false;
    }
  }

  /**
   * The rules, links, notes, tables and hidden flags an insertion or deletion
   * changes. Throws `too_many_cells` when the sheet holds more than the engine
   * keeps, before anything changed: the edit could not be undone.
   */
  private captureFeatures(sheet: SheetId, axis: "row" | "col", index: number, count: number): SheetFeatures | null {
    try {
      return this.internals.captureSheetFeatures(sheet, axis, index, count);
    } catch (error: unknown) {
      if (!isOfficeError(error, "limit_exceeded")) throw error;
      throw new SheetSessionError("too_many_cells", { cause: error });
    }
  }

  /** Runs a structural edit and keeps the formulas and names it rewrote. */
  private rewriting(edit: () => void): Rewritten {
    const names = this.workbook.listDefinedNames();
    const rewrites: CellDelta[] = [];
    this.rewrites = rewrites;
    try {
      edit();
    } finally {
      this.rewrites = undefined;
    }
    return { rewrites, names: changedNames(names, this.workbook.listDefinedNames()) };
  }

  /** What deleting a band takes away. Throws `too_many_cells`, before anything changed, when it is more than one step keeps. */
  private captureBand(sheet: SheetId, axis: "row" | "col", index: number, count: number): Omit<DeletedBand, "rewrites"> {
    const info = this.workbook.getSheet(sheet);
    const cells: BandCell[] = [];
    const used = info.dimensions;
    if (used !== null) {
      const band: CellRange = {
        start: { row: axis === "row" ? Math.max(index, used.start.row) : used.start.row, col: axis === "col" ? Math.max(index, used.start.col) : used.start.col },
        end: { row: axis === "row" ? Math.min(index + count - 1, used.end.row) : used.end.row, col: axis === "col" ? Math.min(index + count - 1, used.end.col) : used.end.col },
      };
      // The stored cells, not every position: a band of a mostly empty sheet can span billions of them.
      const complete = forEachStoredCell(this.internals, sheet, band, (row, col) => {
        const cell = this.internals.readRawCell(sheet, { row, col });
        if (cell.value === null && cell.formula === null && cell.styleId === 0) return true;
        if (cells.length >= MAX_TRANSACTION_CELLS) return false;
        cells.push({ row, col, cell });
        return true;
      });
      // More cells than one step keeps, or cells that could not be walked: the deletion could not be undone.
      if (!complete) throw new SheetSessionError("too_many_cells");
      this.reserve(cells.length);
    }
    const sizes: Array<{ index: number; size: number }> = [];
    if (axis === "row") {
      for (const row of info.rows) if (row.index >= index && row.index < index + count) sizes.push({ index: row.index, size: row.heightPt });
    } else {
      for (const col of info.columns) if (col.index >= index && col.index < index + count) sizes.push({ index: col.index, size: col.width });
    }
    const features = this.captureFeatures(sheet, axis, index, count);
    return { cells, sizes, merges: info.mergedRanges, names: this.workbook.listDefinedNames(), features };
  }

  /** Inserts or deletes rows or columns inside the open transaction. */
  axis(sheet: SheetId, axis: "row" | "col", index: number, count: number, insert: boolean): void {
    const open = this.requireOpen();
    this.flushCells(open);
    const workbook = this.workbook;
    if (insert) {
      // Deleting the rows again does not mend what the insertion broke or clipped: keep it to put back.
      const features = this.captureFeatures(sheet, axis, index, count);
      const rewritten = this.rewriting(() => {
        if (axis === "row") workbook.insertRows(sheet, index, count);
        else workbook.insertColumns(sheet, index, count);
      });
      open.steps.push({ kind: "axis", sheet, axis, index, count, insert: true, rewritten, features });
      return;
    }
    const band = this.captureBand(sheet, axis, index, count);
    const rewrites: CellDelta[] = [];
    this.rewrites = rewrites;
    try {
      if (axis === "row") workbook.deleteRows(sheet, index, count);
      else workbook.deleteColumns(sheet, index, count);
    } finally {
      this.rewrites = undefined;
    }
    open.steps.push({ kind: "axis", sheet, axis, index, count, insert: false, band: { ...band, rewrites } });
  }

  /** Sets row heights (points) or column widths (characters); null restores the default. */
  sizes(sheet: SheetId, axis: "row" | "col", indexes: readonly number[], size: number | null): void {
    const open = this.requireOpen();
    const info = this.workbook.getSheet(sheet);
    const changes: Array<{ index: number; before: number | null; after: number | null }> = [];
    const current = new Map<number, number>();
    if (axis === "row") for (const row of info.rows) current.set(row.index, row.heightPt);
    else for (const col of info.columns) current.set(col.index, col.width);
    for (const index of indexes) {
      const before = current.get(index) ?? null;
      if (before === size) continue;
      if (axis === "row") this.workbook.setRowHeight(sheet, index, size);
      else this.workbook.setColumnWidth(sheet, index, size);
      changes.push({ index, before, after: size });
    }
    if (changes.length === 0) return;
    this.flushCells(open);
    open.steps.push({ kind: "size", sheet, axis, changes });
  }

  /**
   * Unmerges every merged range that a range of `change.remove` touches, then
   * merges each range of `change.add`. Undo keeps only the ranges that
   * changed, not the merges of the whole sheet.
   */
  mergeChanges(sheet: SheetId, change: MergeChange): void {
    const open = this.requireOpen();
    const index = new MergeIndex(this.workbook.getSheet(sheet).mergedRanges);
    const leaving = new Set<string>();
    const removed: CellRange[] = [];
    for (const range of change.remove ?? []) {
      for (const merge of index.touching(range)) {
        const key = rangeKey(merge);
        if (leaving.has(key)) continue;
        leaving.add(key);
        removed.push(merge);
      }
    }
    const adding: CellRange[] = [];
    for (const range of change.add ?? []) {
      if (range.start.row === range.end.row && range.start.col === range.end.col) continue;
      // Already merged at exactly that place, and staying: nothing to do.
      if (index.has(range) && !leaving.has(rangeKey(range))) continue;
      adding.push(range);
    }
    // A merge clears the cells it covers: claim them before the first change, so a merge too large to undo changes nothing.
    this.reserve(this.clearedByMerges(sheet, adding));
    const step: Extract<HistoryStep, { kind: "merges" }> = { kind: "merges", sheet, added: [], removed: [] };
    try {
      for (const merge of removed) {
        this.workbook.unmergeCells(sheet, merge);
        step.removed.push(merge);
      }
      for (const range of adding) {
        this.workbook.mergeCells(sheet, range);
        step.added.push({ start: { ...range.start }, end: { ...range.end } });
      }
    } finally {
      // The cells a merge cleared go first, so undo unmerges before it puts them back. A failed merge keeps what was done for the rollback.
      this.flushCells(open);
      if (step.added.length + step.removed.length > 0) open.steps.push(step);
    }
  }

  /**
   * The cells merging `ranges` clears: each one a range covers, other than
   * its top-left cell, that holds a value or formula. Walks the cells the
   * sheet stores, not every position, and stops just past what one step
   * keeps. Where the stored cells cannot be walked, every covered position counts.
   */
  private clearedByMerges(sheet: SheetId, ranges: readonly CellRange[]): number {
    if (ranges.length === 0) return 0;
    const covering = new MergeIndex(ranges);
    const first = ranges[0] as CellRange;
    const bounds: CellRange = { start: { ...first.start }, end: { ...first.end } };
    let area = 0;
    for (const range of ranges) {
      bounds.start.row = Math.min(bounds.start.row, range.start.row);
      bounds.start.col = Math.min(bounds.start.col, range.start.col);
      bounds.end.row = Math.max(bounds.end.row, range.end.row);
      bounds.end.col = Math.max(bounds.end.col, range.end.col);
      area += (range.end.row - range.start.row + 1) * (range.end.col - range.start.col + 1) - 1;
    }
    let count = 0;
    const complete = forEachStoredCell(this.internals, sheet, bounds, (row, col) => {
      const at: CellRange = { start: { row, col }, end: { row, col } };
      if (!covering.touching(at).some((range) => range.start.row !== row || range.start.col !== col)) return true;
      const cell = this.internals.readRawCell(sheet, { row, col });
      if (cell.value === null && cell.formula === null) return true;
      return ++count <= MAX_TRANSACTION_CELLS;
    });
    return complete ? count : Math.max(count, area);
  }

  frozen(sheet: SheetId, frozen: FrozenPanes): void {
    const open = this.requireOpen();
    const before = this.workbook.getSheet(sheet).frozen;
    if (before.rows === frozen.rows && before.cols === frozen.cols) return;
    this.workbook.setFrozenPanes(sheet, frozen);
    this.flushCells(open);
    open.steps.push({ kind: "frozen", sheet, before: { ...before }, after: { ...frozen } });
  }

  rename(sheet: SheetId, name: string): void {
    const open = this.requireOpen();
    const before = this.workbook.getSheet(sheet).name;
    if (before === name) return;
    this.rewrites = null;
    try {
      this.workbook.renameSheet(sheet, name);
    } finally {
      this.rewrites = undefined;
    }
    this.flushCells(open);
    open.steps.push({ kind: "rename", sheet, before, after: name });
  }

  /** Changes the text of existing defined names inside the open transaction, keeping each as it was. */
  names(definitions: readonly DefinedName[]): void {
    const open = this.requireOpen();
    const current = this.workbook.listDefinedNames();
    const same = (a: DefinedName, b: DefinedName): boolean => a.scope === b.scope && a.name.toLowerCase() === b.name.toLowerCase();
    const before: DefinedName[] = [];
    const after: DefinedName[] = [];
    for (const definition of definitions) {
      const was = current.find((entry) => same(entry, definition));
      // Undo puts back a name the edit changed; one the edit added has nothing to go back to.
      if (was === undefined) throw new Error("only existing names can be changed in a transaction");
      if (was.refersTo === definition.refersTo) continue;
      before.push({ ...was });
      after.push({ ...definition });
    }
    if (after.length === 0) return;
    this.flushCells(open);
    // The step goes in first: when a write fails part way, a rollback still puts back the names already changed.
    open.steps.push({ kind: "names", before, after });
    for (const definition of after) this.workbook.setDefinedName(definition);
  }

  /** True when an entry cannot be replayed now: one of its sheets has pending changes, which block structural edits. */
  private blocked(entry: HistoryEntry): boolean {
    for (const sheet of structuralSheets(entry)) {
      if (this.workbook.getSheet(sheet).pendingChangeCount > 0) return true;
    }
    return false;
  }

  /** Takes back the last entry. Returns it, null when there is none, or `"blocked"`. */
  undo(): HistoryEntry | null | "blocked" {
    const entry = this.history.peekUndo();
    if (entry === null) return null;
    if (this.blocked(entry)) return "blocked";
    this.replay(() => applyEntry(this.internals, entry, false));
    this.history.settleUndo();
    return entry;
  }

  redo(): HistoryEntry | null | "blocked" {
    const entry = this.history.peekRedo();
    if (entry === null) return null;
    if (this.blocked(entry)) return "blocked";
    this.replay(() => applyEntry(this.internals, entry, true));
    this.history.settleRedo();
    return entry;
  }
}

/** The edits a session transaction offers, recorded for undo. */
export function transactionFor(recorder: Recorder, workbook: Workbook): Transaction {
  return {
    workbook,
    reserve: (cells) => recorder.reserve(cells),
    insertRows: (sheet, index, count) => recorder.axis(sheet, "row", index, count, true),
    deleteRows: (sheet, index, count) => recorder.axis(sheet, "row", index, count, false),
    insertColumns: (sheet, index, count) => recorder.axis(sheet, "col", index, count, true),
    deleteColumns: (sheet, index, count) => recorder.axis(sheet, "col", index, count, false),
    setColumnWidths: (sheet, cols, width) => recorder.sizes(sheet, "col", cols, width),
    setRowHeights: (sheet, rows, heightPt) => recorder.sizes(sheet, "row", rows, heightPt),
    mergeCells: (sheet, range) => recorder.mergeChanges(sheet, { add: [range] }),
    unmergeCells: (sheet, range) => recorder.mergeChanges(sheet, { remove: [range] }),
    setMerges: (sheet, change) => recorder.mergeChanges(sheet, change),
    setFrozenPanes: (sheet, frozen) => recorder.frozen(sheet, frozen),
    renameSheet: (sheet, name) => recorder.rename(sheet, name),
    setDefinedNames: (names) => recorder.names(names),
  };
}
