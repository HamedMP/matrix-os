/**
 * Copy, cut and paste.
 *
 * Copy puts tab-separated text and an HTML table on the clipboard and
 * remembers which cells they came from. The table carries a random mark of
 * that one copy; a paste whose HTML still carries it (and the same text)
 * takes the cells themselves: values, formulas with their references moved
 * along, and looks. A cut and paste is a move: formulas that read the moved
 * cells follow them. Matching text alone is no proof: another window may
 * have copied cells that read the same. Anything else pasted (from another program or another window) is
 * typed into the cells as text, formulas included when the HTML carries them,
 * and values copied from another Sheets window keep their full value and type.
 *
 * Rows a filter hides are skipped: copy takes the visible rows, and a paste
 * writes into visible rows only. Merged cells inside the block travel with it
 * (see `./clip-merges.ts`).
 */

import { applyInputs } from "../session/edits";
import { type CellRange, MAX_COLS, MAX_ROWS, type RawCell, type SheetId } from "../session/engine";
import { MAX_ACTION_CELLS, createCellWriter, report } from "./actions-data";
import { type ClipboardCell, type ParsedTable, clipMarkOf, newClipMark, readClipboard, serializeHtmlTable, serializeTsv } from "./clipboard";
import { cellLook } from "./cell-look";
import { CUT_PART_OF_MERGE, MAX_PASTE_MERGES, PASTE_OVER_MERGE, TOO_MANY_MERGES, landedMerges, mergesStaying, mergesToMake, mergesWithin } from "./clip-merges";
import type { GridContext } from "./context";
import { adjustFormula } from "./fill";
import { MERGED_CELLS, coveredIn } from "./merge-guard";
import { planMove } from "./move-cells";
import { activeRange, isSingleCell, rangeCols, rangeRows } from "./selection";
import { contiguous, hiddenIn, hiddenRows, visibleRowsFrom, visibleRowsIn } from "./visible-rows";

export interface ClipboardPayload {
  text: string;
  html: string;
}

/** The cells the last copy or cut took, to recognise its clipboard content when it is pasted back. */
export interface InternalClip {
  text: string;
  /** The mark put on the copy's HTML table; a paste must carry it to be taken for this copy. */
  mark: string;
  sheet: SheetId;
  range: CellRange;
  /** The rows of the range that were copied: the ones the filter showed. */
  rows: readonly number[];
  cut: boolean;
}

const clips = new WeakMap<GridContext, InternalClip>();
const pasting = new WeakSet<GridContext>();

/** True while a paste is writing cells, so that the change it causes does not end the copy it reads from. */
export function isPasting(ctx: GridContext): boolean {
  return pasting.has(ctx);
}
const TOO_MANY = "That is too many cells for one step. Select a smaller area.";
const CUT_FILTERED = "Cut does not work across rows a filter hides. Copy the cells instead, or clear the filter first.";
const MOVE_TOO_LARGE = "This workbook is too large to move cells and update the formulas that use them. Copy the cells instead.";
const PAST_LAST_COLUMN = "The paste would go past the last column of the sheet. Select a cell further left, then paste.";
const PAST_LAST_ROW = "The paste would go past the last row of the sheet. Select a cell further up, then paste.";

function normalize(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
}

/** The range a copy takes: the selected cells, cut to the used area for whole rows and columns. */
function copyRange(ctx: GridContext): CellRange {
  const range = activeRange(ctx.selection);
  if (range.kind === "cells") return { start: range.start, end: range.end };
  return ctx.usedRanges([range])[0] ?? { start: ctx.selection.active, end: ctx.selection.active };
}

function clipboardCell(ctx: GridContext, sheet: SheetId, row: number, col: number): ClipboardCell {
  const cell = ctx.session.cell(sheet, row, col);
  const entry: ClipboardCell = { text: cell.display, formula: cell.formula };
  if (cell.formula === null && (typeof cell.value === "number" || typeof cell.value === "string" || typeof cell.value === "boolean")) {
    entry.value = cell.value;
  }
  if (cell.styleId !== 0) {
    const style = ctx.session.workbook.getStyle(cell.styleId);
    const look = cellLook(style, cell.value);
    entry.bold = style.font.bold;
    entry.italic = style.font.italic;
    entry.underline = style.font.underline;
    entry.color = style.font.color;
    entry.background = style.fill.color;
    entry.align = style.alignment.horizontal === "general" ? null : look.align;
  }
  return entry;
}

/**
 * Builds the clipboard content for the selection and marks the cells as
 * copied (or cut: they are moved when pasted). Rows a filter hides are left
 * out. Null when nothing can be copied.
 */
export function copySelection(ctx: GridContext, cut: boolean): ClipboardPayload | null {
  const sheet = ctx.sheet;
  let range = copyRange(ctx);
  if (rangeRows(range) * rangeCols(range) > MAX_ACTION_CELLS) {
    ctx.notice(TOO_MANY);
    return null;
  }
  const rows = visibleRowsIn(range.start.row, range.end.row, hiddenRows(ctx));
  if (rows.length === 0) return null;
  if (cut && !contiguous(rows)) {
    ctx.notice(CUT_FILTERED);
    return null;
  }
  // A cut moves the visible run only: hidden rows above or below it in the selection stay where they are.
  if (cut) range = { start: { row: rows[0] as number, col: range.start.col }, end: { row: rows[rows.length - 1] as number, col: range.end.col } };
  // A cut carries whole merged cells with it; half of one cannot move.
  if (cut && mergesWithin(ctx.info().mergedRanges, range).partial) {
    ctx.notice(CUT_PART_OF_MERGE);
    return null;
  }
  const texts: string[][] = [];
  const cells: ClipboardCell[][] = [];
  for (const row of rows) {
    const cellRow: ClipboardCell[] = [];
    for (let col = range.start.col; col <= range.end.col; col++) cellRow.push(clipboardCell(ctx, sheet, row, col));
    texts.push(cellRow.map((cell) => cell.text));
    cells.push(cellRow);
  }
  const text = serializeTsv(texts);
  const mark = newClipMark();
  clips.set(ctx, { text: normalize(text), mark, sheet, range, rows, cut });
  ctx.store.set({ copy: { sheet, range, cut } });
  return { text, html: serializeHtmlTable(cells, { row: range.start.row, col: range.start.col }, rows, mark) };
}

/**
 * Pastes the cells last copied or cut in this window, for when the system
 * clipboard cannot be read. False when nothing is marked as copied.
 */
export function pasteOwnCopy(ctx: GridContext): boolean {
  const clip = clips.get(ctx);
  if (clip === undefined || ctx.store.getState().copy === null || !ctx.session.sheets().some((sheet) => sheet.id === clip.sheet)) return false;
  pasting.add(ctx);
  try {
    if (clip.cut) pasteMove(ctx, clip);
    else pasteCopy(ctx, clip);
  } finally {
    pasting.delete(ctx);
  }
  return true;
}

export function clearCopyMark(ctx: GridContext): void {
  clips.delete(ctx);
  ctx.store.set({ copy: null });
}

/** One place a block is pasted: the sheet row each block row goes to, and the first column. */
interface Tile {
  rows: number[];
  col: number;
}

/**
 * Where copies of a block of `height` by `width` cells go: once at the active
 * range, or tiled when the range is a multiple of the block. Rows a filter
 * hides are skipped.
 */
function targets(ctx: GridContext, height: number, width: number): Tile[] | null {
  const range = activeRange(ctx.selection);
  const origin = range.start;
  const hidden = hiddenRows(ctx);
  const single = (): Tile[] => [{ rows: visibleRowsFrom(origin.row, height, hidden), col: origin.col }];
  if (range.kind !== "cells" || isSingleCell(ctx.selection, ctx.info().mergedRanges)) return single();
  const cols = rangeCols(range);
  if (rangeRows(range) * cols > MAX_ACTION_CELLS) return rangeRows(range) % height === 0 && cols % width === 0 ? null : single();
  const visible = visibleRowsIn(range.start.row, range.end.row, hidden);
  if (visible.length === 0 || visible.length % height !== 0 || cols % width !== 0) return single();
  const out: Tile[] = [];
  for (let r = 0; r < visible.length / height; r++) {
    for (let c = 0; c < cols / width; c++) out.push({ rows: visible.slice(r * height, (r + 1) * height), col: origin.col + c * width });
  }
  return out;
}

function selectPasted(ctx: GridContext, tiles: readonly Tile[], width: number): void {
  const first = tiles[0] as Tile;
  const last = tiles[tiles.length - 1] as Tile;
  const start = { row: first.rows[0] as number, col: first.col };
  const end = { row: last.rows[last.rows.length - 1] as number, col: last.col + width - 1 };
  ctx.select({ ranges: [{ start, end, kind: "cells" }], active: start, anchor: start, focus: end }, start);
}

/** The cells two ranges share. */
function overlap(a: CellRange, b: CellRange): number {
  const rows = Math.min(a.end.row, b.end.row) - Math.max(a.start.row, b.start.row) + 1;
  const cols = Math.min(a.end.col, b.end.col) - Math.max(a.start.col, b.start.col) + 1;
  return rows > 0 && cols > 0 ? rows * cols : 0;
}


/**
 * Why a block of `height` by `width` cells does not fit at every tile, or
 * null when it does. Checked before anything is written: the whole paste is
 * refused rather than losing the cells past the edge of the sheet.
 */
function pastEdge(tiles: readonly Tile[], height: number, width: number): string | null {
  for (const tile of tiles) {
    // Rows run out at the last row of the sheet, so a block that does not fit gets fewer rows than it has.
    const last = tile.rows[tile.rows.length - 1];
    if (tile.rows.length < height || last === undefined || last >= MAX_ROWS) return PAST_LAST_ROW;
    if (tile.col + width > MAX_COLS) return PAST_LAST_COLUMN;
  }
  return null;
}

/** Where a paste goes, or null, after a notice, when it is too large or would go past the edge of the sheet. */
function pasteTiles(ctx: GridContext, height: number, width: number): Tile[] | null {
  const tiles = targets(ctx, height, width);
  if (tiles === null || tiles.length * height * width > MAX_ACTION_CELLS) {
    ctx.notice(TOO_MANY);
    return null;
  }
  const edge = pastEdge(tiles, height, width);
  if (edge === null) return tiles;
  ctx.notice(edge);
  return null;
}

/**
 * True, after a notice, when a filled cell of the block would land under a
 * merged cell, where it would be stored but never shown. Checked before
 * anything is written.
 */
function landsUnderMerge(
  ctx: GridContext,
  tiles: readonly Tile[],
  width: number,
  filled: (r: number, c: number) => boolean,
  merges: readonly CellRange[] = ctx.info().mergedRanges,
): boolean {
  const first = tiles[0] as Tile;
  const last = tiles[tiles.length - 1] as Tile;
  let left = first.col;
  let right = first.col;
  for (const tile of tiles) {
    left = Math.min(left, tile.col);
    right = Math.max(right, tile.col);
  }
  const area: CellRange = {
    start: { row: first.rows[0] as number, col: left },
    end: { row: last.rows[last.rows.length - 1] as number, col: right + width - 1 },
  };
  const covered = coveredIn(merges, area);
  for (const tile of tiles) {
    for (let r = 0; r < tile.rows.length; r++) {
      for (let c = 0; c < width; c++) {
        if (filled(r, c) && covered(tile.rows[r] as number, tile.col + c)) {
          ctx.notice(MERGED_CELLS);
          return true;
        }
      }
    }
  }
  return false;
}

const blankRaw = (cell: RawCell | undefined): boolean => cell === undefined || (cell.formula === null && cell.value === null);

function pasteCopy(ctx: GridContext, clip: InternalClip): boolean {
  const session = ctx.session;
  const sheet = ctx.sheet;
  const height = clip.rows.length;
  const width = rangeCols(clip.range);
  const placed = pasteTiles(ctx, height, width);
  if (placed === null) return false;
  // Read the source first: the target may overlap it.
  const source: RawCell[][] = clip.rows.map((row) => {
    const cells: RawCell[] = [];
    for (let c = 0; c < width; c++) cells.push(session.raw(clip.sheet, row, clip.range.start.col + c));
    return cells;
  });
  if (landsUnderMerge(ctx, placed, width, (r, c) => !blankRaw(source[r]?.[c]))) return false;
  // Merged cells inside the copied block arrive merged at each place it is pasted.
  const { inside } = mergesWithin(session.sheet(clip.sheet).mergedRanges, clip.range);
  if (inside.length * placed.length > MAX_PASTE_MERGES) {
    ctx.notice(TOO_MANY_MERGES);
    return false;
  }
  const landed = placed.flatMap((tile) => landedMerges(inside, clip.rows, clip.range.start.col, tile.rows, tile.col));
  const merges = mergesToMake(landed, ctx.info().mergedRanges);
  if (merges === null) {
    ctx.notice(PASTE_OVER_MERGE);
    return false;
  }
  const ok = report(
    ctx,
    session.transact("Paste", (tx) => {
      tx.reserve(placed.length * height * width);
      const write = createCellWriter(tx.workbook, sheet, (row, col) => session.raw(sheet, row, col).styleId);
      for (const tile of placed) {
        for (let r = 0; r < height; r++) {
          const row = tile.rows[r] as number;
          for (let c = 0; c < width; c++) {
            const cell = (source[r] as RawCell[])[c] as RawCell;
            const col = tile.col + c;
            // A copied formula moves its relative references by the distance it travelled.
            const formula = cell.formula === null ? null : adjustFormula(cell.formula, row - (clip.rows[r] as number), col - (clip.range.start.col + c));
            write(row, col, { value: cell.value, formula, styleId: cell.styleId });
          }
        }
      }
      tx.setMerges(sheet, { add: merges });
    }),
  );
  if (ok) selectPasted(ctx, placed, width);
  return ok;
}

/** Cut and paste: the cells move, and every formula that reads them follows. */
function pasteMove(ctx: GridContext, clip: InternalClip): boolean {
  const session = ctx.session;
  const sheet = ctx.sheet;
  const height = rangeRows(clip.range);
  const width = rangeCols(clip.range);
  const origin = activeRange(ctx.selection).start;
  const rows = visibleRowsFrom(origin.row, height, hiddenRows(ctx));
  const edge = pastEdge([{ rows, col: origin.col }], height, width);
  if (edge !== null) {
    ctx.notice(edge);
    return false;
  }
  if (!contiguous(rows)) {
    ctx.notice(CUT_FILTERED);
    return false;
  }
  // A filter set since the cut may hide some of the cut rows now; they would be moved unseen.
  if (visibleRowsIn(clip.range.start.row, clip.range.end.row, hiddenIn(ctx, clip.sheet)).length < height) {
    ctx.notice(CUT_FILTERED);
    return false;
  }
  // The block lands on the visible rows: when the paste starts on a hidden row, at the first visible one below it.
  const target = { row: rows[0] as number, col: origin.col };
  const tile: Tile = { rows, col: target.col };
  const plan = planMove(session.workbook, clip.sheet, clip.range, { sheet, row: target.row, col: target.col });
  if (plan === null) {
    ctx.notice(MOVE_TOO_LARGE);
    return false;
  }
  // The move empties the cut cells, fills the target and rewrites the formulas and names that follow them: all in one step.
  const landing: CellRange = { start: target, end: { row: target.row + height - 1, col: target.col + width - 1 } };
  const changed = 2 * height * width - (clip.sheet === sheet ? overlap(clip.range, landing) : 0) + plan.others.length + plan.names.length;
  if (changed > MAX_ACTION_CELLS) {
    ctx.notice(TOO_MANY);
    return false;
  }
  const source: RawCell[][] = [];
  for (let r = 0; r < height; r++) {
    const cells: RawCell[] = [];
    for (let c = 0; c < width; c++) cells.push(session.raw(clip.sheet, clip.range.start.row + r, clip.range.start.col + c));
    source.push(cells);
  }
  // Merged cells inside the cut block move with it: unmerged where they were, merged at the same shape where they land.
  const { inside, partial } = mergesWithin(session.sheet(clip.sheet).mergedRanges, clip.range);
  if (partial) {
    ctx.notice(CUT_PART_OF_MERGE);
    return false;
  }
  if (inside.length > MAX_PASTE_MERGES) {
    ctx.notice(TOO_MANY_MERGES);
    return false;
  }
  const leaving = clip.sheet === sheet ? inside : [];
  const cutRows = Array.from({ length: height }, (_, r) => clip.range.start.row + r);
  const merges = mergesToMake(landedMerges(inside, cutRows, clip.range.start.col, rows, target.col), ctx.info().mergedRanges, leaving);
  if (merges === null) {
    ctx.notice(PASTE_OVER_MERGE);
    return false;
  }
  const staying = mergesStaying(ctx.info().mergedRanges, leaving);
  if (landsUnderMerge(ctx, [tile], width, (r, c) => !blankRaw(source[r]?.[c]), staying)) return false;
  const ok = report(
    ctx,
    session.transact("Cut and paste", (tx) => {
      tx.reserve(changed);
      tx.setMerges(clip.sheet, { remove: inside });
      tx.workbook.clearRange(clip.sheet, clip.range, "all");
      const write = createCellWriter(tx.workbook, sheet, (row, col) => session.raw(sheet, row, col).styleId);
      for (let r = 0; r < height; r++) {
        for (let c = 0; c < width; c++) {
          const cell = (source[r] as RawCell[])[c] as RawCell;
          const formula = cell.formula === null ? null : (plan.moved.get(`${r},${c}`) ?? cell.formula);
          write(target.row + r, target.col + c, { value: cell.value, formula, styleId: cell.styleId });
        }
      }
      // Formulas elsewhere that read the moved cells now point at their new place.
      for (const other of plan.others) tx.workbook.setFormula(other.sheet, { row: other.row, col: other.col }, other.formula);
      tx.setDefinedNames(plan.names);
      tx.setMerges(sheet, { add: merges });
    }),
  );
  if (!ok) return false;
  clearCopyMark(ctx);
  selectPasted(ctx, [tile], width);
  return true;
}

function pasteExternal(ctx: GridContext, table: ParsedTable): boolean {
  const sheet = ctx.sheet;
  const height = table.rows.length;
  const width = table.rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (height === 0 || width === 0) return false;
  // Every field must land on the sheet: applyInputs would leave out the ones past its edge without a word.
  const placed = pasteTiles(ctx, height, width);
  if (placed === null) return false;
  if (landsUnderMerge(ctx, placed, width, (r, c) => (table.rows[r]?.[c] ?? "") !== "" || (table.formulas[r]?.[c] ?? null) !== null)) return false;
  const ok = report(
    ctx,
    ctx.session.transact("Paste", (tx) => {
      tx.reserve(placed.length * height * width);
      for (const tile of placed) {
        table.rows.forEach((fields, r) => {
          const row = tile.rows[r] as number;
          fields.forEach((text, c) => {
            const col = tile.col + c;
            const formula = table.formulas[r]?.[c] ?? null;
            const value = table.values?.[r]?.[c];
            // Copied from another Sheets window: the stored value and its type, not the display text.
            if (formula === null && value !== undefined) tx.workbook.setCell(sheet, { row, col }, value);
            else {
              // Shifted from the cell it was copied from: its column, and its row (a copy leaves out rows a filter hid).
              const from = table.origin === null ? null : { row: table.sourceRows?.[r] ?? table.origin.row + r, col: table.origin.col + c };
              const input = formula === null || from === null ? text : `=${adjustFormula(formula, row - from.row, col - from.col)}`;
              applyInputs(tx.workbook, sheet, { row, col }, [[input]]);
            }
          });
        });
      }
    }),
  );
  if (ok) selectPasted(ctx, placed, width);
  return ok;
}

/** True when the clipboard still holds this window's last copy or cut: its HTML carries the copy's mark, with the same text. */
function holdsClip(clip: InternalClip, data: { text?: string | null; html?: string | null }): boolean {
  if (typeof data.html !== "string" || clipMarkOf(data.html) !== clip.mark) return false;
  return (typeof data.text === "string" ? normalize(data.text) : "") === clip.text;
}

/** Pastes clipboard content at the selection. Returns true when cells were written. */
export function pasteClipboard(ctx: GridContext, data: { text?: string | null; html?: string | null }): boolean {
  const clip = clips.get(ctx) ?? null;
  pasting.add(ctx);
  try {
    if (clip !== null && holdsClip(clip, data) && ctx.session.sheets().some((sheet) => sheet.id === clip.sheet)) {
      return clip.cut ? pasteMove(ctx, clip) : pasteCopy(ctx, clip);
    }
    const table = readClipboard(data);
    if (table === null) return false;
    if (table.tooLarge === true) {
      ctx.notice(TOO_MANY);
      return false;
    }
    const pasted = pasteExternal(ctx, table);
    if (pasted) clearCopyMark(ctx);
    return pasted;
  } finally {
    pasting.delete(ctx);
  }
}
