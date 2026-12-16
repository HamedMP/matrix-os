/**
 * Skeleton thumbnails of the office homes (spec 2788 HOME-4): the shape of a
 * document (line roles and widths) or a workbook (a filled-cell grid). A
 * thumbnail never carries text, numbers, names or formulas: only roles,
 * widths in [0, 1], counts and a 0/1 bitmap.
 */
import type { DocxBlock, DocxDocument } from "./api/docx.js";
import type { Workbook } from "./api/xlsx.js";

export const THUMBNAIL_MAX_LINES = 16;
export const THUMBNAIL_MAX_COLS = 8;
export const THUMBNAIL_MAX_ROWS = 12;
/** Characters a body line holds before it wraps, on the thumbnail's page. */
const CHARS_PER_LINE = 90;
/** Lines one paragraph may take, so one long paragraph does not fill the page. */
const MAX_LINES_PER_PARAGRAPH = 3;

export type ThumbnailLineRole = "title" | "heading" | "body";

export interface DocumentThumbnail {
  kind: "document";
  lines: Array<{ role: ThumbnailLineRole; width: number }>;
  revisionCount: number | null;
  trackChanges: boolean | null;
}

export interface SheetThumbnail {
  kind: "sheet";
  cols: number;
  rows: number;
  filled: string;
  headerRow: boolean;
}

const round = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;

function paragraphRole(block: Extract<DocxBlock, { type: "paragraph" }>, isFirst: boolean): ThumbnailLineRole {
  const name = block.style.styleName?.toLowerCase() ?? "";
  if (name === "title" || (isFirst && block.style.headingLevel === 1)) return "title";
  return block.style.headingLevel > 0 ? "heading" : "body";
}

export function documentThumbnail(document: DocxDocument): DocumentThumbnail {
  const lines: DocumentThumbnail["lines"] = [];
  let first = true;
  for (const block of document.getView().body.blocks) {
    if (lines.length >= THUMBNAIL_MAX_LINES) break;
    if (block.type === "table") {
      lines.push({ role: "body", width: 1 });
      first = false;
      continue;
    }
    if (block.type !== "paragraph") continue;
    const length = block.text.trim().length;
    if (length === 0) continue;
    const role = paragraphRole(block, first);
    first = false;
    if (role !== "body") {
      lines.push({ role, width: round(Math.max(0.2, length / 40)) });
      continue;
    }
    const full = Math.floor(length / CHARS_PER_LINE);
    const wrapped = Math.min(MAX_LINES_PER_PARAGRAPH, full + (length % CHARS_PER_LINE > 0 ? 1 : 0));
    for (let index = 0; index < wrapped && lines.length < THUMBNAIL_MAX_LINES; index++) {
      const last = index === wrapped - 1 && full < MAX_LINES_PER_PARAGRAPH;
      lines.push({ role, width: last ? round(Math.max(0.15, (length % CHARS_PER_LINE || CHARS_PER_LINE) / CHARS_PER_LINE)) : 1 });
    }
  }
  return { kind: "document", lines, revisionCount: document.listRevisions().length, trackChanges: document.getTrackRevisions() };
}

function isText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "" && Number.isNaN(Number(value));
}

export function sheetThumbnail(workbook: Workbook): SheetThumbnail {
  const sheet = workbook.listSheets().find((info) => info.state === "visible");
  const range = sheet?.dimensions ?? null;
  if (!sheet || !range) return { kind: "sheet", cols: 0, rows: 0, filled: "", headerRow: false };
  const cols = Math.min(THUMBNAIL_MAX_COLS, range.end.col - range.start.col + 1);
  const rows = Math.min(THUMBNAIL_MAX_ROWS, range.end.row - range.start.row + 1);
  const cells = workbook.getRange(sheet.id, {
    start: range.start,
    end: { row: range.start.row + rows - 1, col: range.start.col + cols - 1 },
  });
  let filled = "";
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const value = cells[row]?.[col]?.value;
      filled += value === null || value === undefined || value === "" ? "0" : "1";
    }
  }
  const header = cells[0] ?? [];
  const headerRow = rows > 1 && header.length > 0 && header.some((cell) => isText(cell.value))
    && header.every((cell) => cell.value === null || cell.value === "" || isText(cell.value));
  return { kind: "sheet", cols, rows, filled, headerRow };
}
