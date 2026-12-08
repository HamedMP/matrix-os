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
  translateToString(trimRight?: boolean): string;
}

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

/** The wrapped line around a buffer row (0-based): its text and each row's start offset. */
function wrappedLine(terminal: AddressLinkBuffer, row: number): { text: string; firstRow: number; rowStarts: number[] } | null {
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
  const rowStarts: number[] = [];
  rows.forEach((line, index) => {
    const next = rows[index + 1];
    rowStarts.push(text.length);
    // A row that wraps keeps its full width so offsets map back to columns.
    text += line.translateToString(!next);
  });
  return { text, firstRow, rowStarts };
}

/** A text offset as a 1-based buffer cell. */
function cellAt(rowStarts: number[], firstRow: number, offset: number): { x: number; y: number } {
  let index = rowStarts.length - 1;
  while (index > 0 && rowStarts[index]! > offset) index -= 1;
  return { x: offset - rowStarts[index]! + 1, y: firstRow + index + 1 };
}

export function createTerminalAddressLinkProvider<T>(terminal: AddressLinkBuffer, options: AddressLinkOptions<T>) {
  return {
    provideLinks(bufferLineNumber: number, callback: (links: AddressLink[] | undefined) => void): void {
      const line = wrappedLine(terminal, bufferLineNumber - 1);
      if (!line || !line.text.trim()) { callback(undefined); return; }
      const links: AddressLink[] = [];
      for (const hit of findTerminalAddresses(line.text)) {
        const range = { start: cellAt(line.rowStarts, line.firstRow, hit.start), end: cellAt(line.rowStarts, line.firstRow, hit.end - 1) };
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
