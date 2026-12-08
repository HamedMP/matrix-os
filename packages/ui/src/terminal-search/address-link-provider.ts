// xterm link provider for terminal addresses in output (spec 2772 S3, C1).
// Links attach only: activating one calls `attach`, never writes to any terminal.
import { findTerminalAddresses } from "@matrix-os/contracts/terminal-search";

/** The slice of xterm's buffer this provider reads. */
export interface AddressLinkBuffer {
  buffer: { active: { getLine(y: number): AddressLinkBufferLine | undefined } };
}

export interface AddressLinkBufferLine {
  /** True when this row continues the row above (the text wrapped at the right edge). */
  isWrapped?: boolean;
  /** Cells in the row; with `getCell`, text offsets map to cells by their widths. */
  length?: number;
  getCell?(x: number): AddressLinkBufferCell | undefined;
  translateToString(trimRight?: boolean): string;
}

/** One buffer cell: width 2 for wide characters, 0 for the cell a wide character covers. */
export interface AddressLinkBufferCell {
  getWidth(): number;
  getChars(): string;
}

/** Where one text offset sits: its buffer row index in the wrapped line, column (0-based) and width. */
interface CellSpan { row: number; x: number; width: number }

export interface AddressLinkRange {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

export interface AddressLink {
  range: AddressLinkRange;
  text: string;
  decorations: { underline: boolean; pointerCursor: boolean };
  activate(event: MouseEvent, text: string): void;
  hover?(event: MouseEvent, text: string): void;
  leave?(event: MouseEvent, text: string): void;
}

export interface AddressLinkOptions<T> {
  /** The terminal an address names, or undefined (unknown addresses are not links). */
  resolve(address: string): T | undefined;
  attach(target: T, address: string, event: MouseEvent): void;
  hover?(target: T, address: string, event: MouseEvent): void;
  leave?(target: T, address: string, event: MouseEvent): void;
}

/** Rows one wrapped line may span; longer lines are scanned in pieces. */
const MAX_WRAPPED_ROWS = 32;
// 32 computer characters + 64 space characters + 5 digits + two separators
// and one boundary character. Every link on the requested row fits in this overlap.
const ADDRESS_CONTEXT_LENGTH = 104;

/** A row's text, with the cell each UTF-16 offset belongs to. */
function rowText(line: AddressLinkBufferLine, row: number, trimRight: boolean): { text: string; cells: CellSpan[] } {
  if (!line.getCell || line.length === undefined) {
    // Without cell access, each string offset is one column.
    const text = line.translateToString(trimRight);
    return { text, cells: Array.from({ length: text.length }, (_, x) => ({ row, x, width: 1 })) };
  }
  let text = "";
  const cells: CellSpan[] = [];
  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    // The right half of a wide character holds no text of its own.
    if (width === 0) continue;
    // A cell may hold several code units (surrogate pairs, combining marks); all map to it.
    const chars = cell.getChars() || " ";
    for (let unit = 0; unit < chars.length; unit += 1) cells.push({ row, x, width });
    text += chars;
  }
  if (trimRight) {
    const trimmed = text.trimEnd();
    return { text: trimmed, cells: cells.slice(0, trimmed.length) };
  }
  return { text, cells };
}

/** The wrapped line around a buffer row (0-based): its text and the cell of each text offset. */
function wrappedLine(terminal: AddressLinkBuffer, row: number): { text: string; firstRow: number; cells: CellSpan[] } | null {
  const buffer = terminal.buffer.active;
  if (!buffer.getLine(row)) return null;
  let firstRow = row;
  while (firstRow > 0 && row - firstRow < MAX_WRAPPED_ROWS && buffer.getLine(firstRow)?.isWrapped) firstRow -= 1;
  const rows: AddressLinkBufferLine[] = [];
  for (let current = firstRow; rows.length < MAX_WRAPPED_ROWS * 2; current += 1) {
    const line = buffer.getLine(current);
    if (!line || (current > firstRow && !line.isWrapped)) break;
    rows.push(line);
  }
  let text = "";
  const cells: CellSpan[] = [];
  let startColumn = 0;
  let endColumn = 0;
  rows.forEach((line, index) => {
    // A row that wraps keeps its full width so the text continues across the edge.
    const part = rowText(line, index, index === rows.length - 1);
    if (firstRow + index === row) {
      startColumn = text.length;
      endColumn = startColumn + part.text.length;
    }
    text += part.text;
    cells.push(...part.cells);
  });
  const start = Math.max(0, startColumn - ADDRESS_CONTEXT_LENGTH);
  const end = endColumn + ADDRESS_CONTEXT_LENGTH;
  return { text: text.slice(start, end), firstRow, cells: cells.slice(start, end) };
}

/** The 1-based buffer cell where a text offset starts, or (with `end`) where its character ends. */
function cellAt(cells: CellSpan[], firstRow: number, offset: number, end = false): { x: number; y: number } {
  const span = cells[offset]!;
  return { x: span.x + 1 + (end ? span.width - 1 : 0), y: firstRow + span.row + 1 };
}

export function createTerminalAddressLinkProvider<T>(terminal: AddressLinkBuffer, options: AddressLinkOptions<T>) {
  return {
    provideLinks(bufferLineNumber: number, callback: (links: AddressLink[] | undefined) => void): void {
      const line = wrappedLine(terminal, bufferLineNumber - 1);
      if (!line || !line.text.trim()) { callback(undefined); return; }
      const links: AddressLink[] = [];
      for (const hit of findTerminalAddresses(line.text)) {
        const range = { start: cellAt(line.cells, line.firstRow, hit.start), end: cellAt(line.cells, line.firstRow, hit.end - 1, true) };
        // An address on another row of this wrapped line is that row's link.
        if (range.start.y > bufferLineNumber || range.end.y < bufferLineNumber) continue;
        const target = options.resolve(hit.address);
        if (target === undefined) continue;
        links.push({
          range,
          text: hit.address,
          decorations: { underline: true, pointerCursor: true },
          activate: (event: MouseEvent) => options.attach(target, hit.address, event),
          ...(options.hover ? { hover: (event: MouseEvent) => options.hover!(target, hit.address, event) } : {}),
          ...(options.leave ? { leave: (event: MouseEvent) => options.leave!(target, hit.address, event) } : {}),
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  };
}
