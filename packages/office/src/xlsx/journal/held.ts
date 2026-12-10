/**
 * The positions pending structural changes keep, as rows and columns move.
 *
 * A pending deletion keeps, by position, the cells of other sheets whose
 * formulas it broke and the feature markup of other sheets. When rows or
 * columns of such a sheet move, those positions move with them. When one is
 * deleted by a plain edit, what it held is gone and the change is marked
 * lost. When a later pending proposal deletes it, it is only held by that
 * proposal: rejecting the proposal brings the rows back and the position
 * with them, accepting it loses the position.
 */

import type { SheetId } from "../../api/xlsx.js";
import { type StructuralOp, movePoint } from "../workbook/refs-rewrite.js";
import type { JournalContext } from "./context.js";
import type { AxisEntry, HeldParts, JournalEntry } from "./types.js";

function axisEntries(ctx: JournalContext): AxisEntry[] {
  const found: AxisEntry[] = [];
  for (const entry of ctx.store.entries.values()) if (isAxis(entry)) found.push(entry);
  return found;
}

function isAxis(entry: JournalEntry): entry is AxisEntry {
  return entry.kind !== "cell" && entry.kind !== "addSheet" && entry.kind !== "renameSheet";
}

/**
 * Moves what pending structural changes keep by position on `sheet` as the rows or columns of `op` moved
 * the sheet. A deleted position is held by `holder`, the pending deletion making the edit, or lost when
 * there is none. The sheet's own pending changes cannot exist here: a sheet with pending changes refuses
 * structural edits.
 */
export function moveKeptPositions(ctx: JournalContext, sheet: SheetId, op: StructuralOp, holder: string | null): void {
  for (const entry of axisEntries(ctx)) {
    const held: HeldParts = { by: holder ?? "", rewrites: [], linked: [] };
    if (entry.rewrites !== null && entry.rewrites.some((r) => r.sheet === sheet)) {
      const kept = [];
      for (const r of entry.rewrites) {
        if (r.sheet !== sheet) {
          kept.push(r);
          continue;
        }
        const at = movePoint(op.axis === "row" ? r.row : r.col, op);
        if (at >= 0) kept.push(op.axis === "row" ? { ...r, row: at } : { ...r, col: at });
        else if (holder !== null) held.rewrites.push(r);
        else entry.lost = true;
      }
      entry.rewrites = kept;
    }
    const linked = [];
    for (const record of entry.linked) {
      if (record.sheet !== sheet) {
        linked.push(record);
        continue;
      }
      const moved = ctx.internals.moveLinkedFeatures(record, op.axis, op.index, op.count);
      // Rejecting the holder puts back every feature it removed, so the markup from before it is kept whole.
      if (moved.removed && holder !== null) {
        held.linked.push(record);
        continue;
      }
      if (moved.lost) entry.lost = true;
      linked.push(moved.linked);
    }
    entry.linked = linked;
    if (held.rewrites.length > 0 || held.linked.length > 0) entry.held.push(held);
  }
}

/** Gives back what the pending deletion `holder` held, once its rows or columns are back. */
export function releaseHeld(ctx: JournalContext, holder: string): void {
  for (const entry of axisEntries(ctx)) {
    if (!entry.held.some((parts) => parts.by === holder)) continue;
    for (const parts of entry.held) {
      if (parts.by !== holder) continue;
      entry.rewrites = [...(entry.rewrites ?? []), ...parts.rewrites];
      entry.linked = [...entry.linked, ...parts.linked];
    }
    entry.held = entry.held.filter((parts) => parts.by !== holder);
  }
}

/** Marks as lost what is held by deletions that are no longer pending (they were accepted). */
export function settleHeld(ctx: JournalContext): void {
  for (const entry of axisEntries(ctx)) {
    if (entry.held.every((parts) => ctx.store.entries.has(parts.by))) continue;
    entry.held = entry.held.filter((parts) => ctx.store.entries.has(parts.by));
    entry.lost = true;
  }
}

/** True when the structural change cannot be rejected now: something it keeps is lost or held. */
export function keptPartsMissing(entry: AxisEntry): boolean {
  return entry.lost || entry.held.length > 0;
}
