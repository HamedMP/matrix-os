/**
 * The Continue anchor of the Sheets home (spec 2788 HOME-3, §5 `cell`):
 * where the owner left a workbook, as "Assumptions, B3", and the way back to it.
 */
import type { OfficeHomeAnchor } from "../../../_shared/matrix-os";
import { MAX_COLS, MAX_ROWS, formatA1, isOfficeError, parseA1, type CellAddress, type SheetId } from "../session/engine";

/** A cell position on the office home (the Continue card's anchor). */
export type CellAnchor = Extract<OfficeHomeAnchor, { kind: "cell" }>;

const MAX_SHEET = 31;
const MAX_LABEL = 120;
/** The contract's ref shape (`OFFICE_CELL_REF`). */
const CELL_REF = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;

/** The anchor of a cell, or null when the sheet name or the address cannot be one. */
export function cellAnchor(sheetName: string, address: CellAddress): CellAnchor | null {
  const sheet = sheetName.slice(0, MAX_SHEET);
  const ref = formatA1(address);
  if (sheet === "" || !CELL_REF.test(ref)) return null;
  return { kind: "cell", sheet, ref, label: `${sheet}, ${ref}`.slice(0, MAX_LABEL) };
}

/** What Resume asks the opened workbook to do (Figma H.2 "Resume" and "Open the Assistant"). */
export interface ResumeRequest {
  /** The anchor's sheet name and A1 ref, or null for none. */
  sheet: string | null;
  ref: string | null;
  assistant: boolean;
}

/**
 * The sheet and cell Resume goes to, or null without an anchor. A sheet that
 * is gone or a ref that is not a cell on the sheet opens at A1 of the first
 * sheet instead.
 */
export function resumeTarget(sheets: readonly { id: SheetId; name: string }[], request: Pick<ResumeRequest, "sheet" | "ref">): { sheet: SheetId; address: CellAddress } | null {
  const first = sheets[0];
  // Without an anchor the workbook opens as it was saved.
  if (first === undefined || (request.sheet === null && request.ref === null)) return null;
  const fallback = { sheet: first.id, address: { row: 0, col: 0 } };
  const sheet = request.sheet === null ? undefined : sheets.find((entry) => entry.name === request.sheet);
  if (sheet === undefined || request.ref === null) return fallback;
  let address: CellAddress;
  try {
    address = parseA1(request.ref);
  } catch (error: unknown) {
    // Not a cell on a sheet (the contract allows refs past the edge): open at the fallback, as documented.
    if (isOfficeError(error)) return fallback;
    throw error;
  }
  if (address.row >= MAX_ROWS || address.col >= MAX_COLS) return fallback;
  return { sheet: sheet.id, address };
}
