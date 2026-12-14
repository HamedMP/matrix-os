import type { IBuffer, Terminal } from "@xterm/xterm";

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

export const showRange = (term: Terminal, start: number, end: number) => {
  const row = Math.floor(end / term.cols);
  const buffer = term.buffer.active;
  if (row < buffer.viewportY || row >= buffer.viewportY + term.rows)
    term.scrollToLine(Math.max(0, row - Math.floor(term.rows / 2)));
  const low = Math.min(start, end);
  term.select(low % term.cols, Math.floor(low / term.cols), Math.abs(start - end) + 1);
};

const cellAt = (buffer: IBuffer, row: number, offset: number, cols: number) => {
  for (let y = row; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) break;
    for (let x = 0; x < cols; x++) {
      const cell = line.getCell(x);
      if (!cell || !cell.getWidth()) continue;
      offset -= cell.getChars().length || 1;
      if (offset < 0) return y * cols + x;
    }
  }
  return buffer.length * cols - 1;
};

// Start at the viewport, visit each wrapped line once and yield during long misses.
export const findText = async (term: Terminal, query: string, from: number, backward: boolean, signal: AbortSignal) => {
  if (!query) return undefined;
  const buffer = term.buffer.active;
  const needle = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), query === query.toLowerCase() ? "giu" : "gu");
  const cols = term.cols;
  const length = buffer.length;
  const origin = Math.floor(from / cols);
  const beginning = (row: number) => {
    while (row > 0 && buffer.getLine(row)?.isWrapped) row--;
    return row;
  };
  const initial = beginning(clamp(origin, length - 1));
  let start = initial;
  let visited = 0;
  let wrap: number | undefined;
  let deadline = performance.now() + 6;
  const select = (row: number, offset: number) => {
    const pos = cellAt(buffer, row, offset, cols);
    const end = cellAt(buffer, row, offset + query.length - 1, cols);
    showRange(term, pos, end);
    return pos;
  };
  do {
    if (performance.now() > deadline) {
      // eslint-disable-next-line no-await-in-loop -- yield between batches of ordered buffer reads
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (signal.aborted || term.cols !== cols || term.buffer.active !== buffer) return undefined;
      deadline = performance.now() + 6;
    }
    let text = "";
    let row = start;
    let pivot = Infinity;
    do {
      const line = buffer.getLine(row);
      if (row === origin) pivot = text.length + (line?.translateToString(false, 0, from % cols).length ?? 0);
      text += line?.translateToString(false) ?? "";
      row++;
    } while (row < length && buffer.getLine(row)?.isWrapped);
    text = text.trimEnd();
    needle.lastIndex = 0;
    let hit: number | undefined;
    for (let match = needle.exec(text); match; match = needle.exec(text)) {
      if (start !== initial || (backward ? match.index < pivot : match.index > pivot)) {
        hit = match.index;
        if (!backward) break;
      } else if (backward || wrap === undefined) wrap = match.index;
    }
    if (hit !== undefined) return select(start, hit);
    visited += row - start;
    start = backward ? beginning(start ? start - 1 : length - 1) : row % length;
  } while (start !== initial && visited < length);
  return wrap === undefined ? undefined : select(initial, wrap);
};

const words = (term: Terminal, pos: number, key: string) => {
  const back = key.toLowerCase() === "b";
  const end = key.toLowerCase() === "e";
  const buffer = term.buffer.active;
  for (let y = Math.floor(pos / term.cols); y >= 0 && y < buffer.length; y += back ? -1 : 1) {
    const text = buffer.getLine(y)?.translateToString(true) ?? "";
    const pattern = key === key.toUpperCase() ? /\S+/gu : /[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]+/gu;
    const matches = Array.from(text.matchAll(pattern));
    for (const match of back ? matches.toReversed() : matches) {
      const offset = match.index + (end ? match[0].length - 1 : 0);
      const target = cellAt(buffer, y, offset, term.cols);
      if (back ? target < pos : target > pos) return target;
    }
  }
  return pos;
};

export const moveCursor = (term: Terminal, pos: number, key: string) => {
  const cols = term.cols;
  const row = Math.floor(pos / cols);
  const buffer = term.buffer.active;
  const page = term.rows * cols;
  const half = Math.floor(term.rows / 2) * cols;
  const steps: Record<string, number> = {
    h: -1,
    l: 1,
    j: cols,
    k: -cols,
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowDown: cols,
    ArrowUp: -cols,
    PageDown: page,
    PageUp: -page,
    "Control+f": page,
    "Control+b": -page,
    "Control+d": half,
    "Control+u": -half,
  };
  if (key === "0" || key === "Home") return row * cols;
  if (key === "$" || key === "End") {
    const text = buffer.getLine(row)?.translateToString(true) ?? "";
    return cellAt(buffer, row, Math.max(0, text.length - 1), cols);
  }
  if (key === "g") return 0;
  if (key === "G") return (buffer.baseY + buffer.cursorY) * cols + Math.min(buffer.cursorX, cols - 1);
  if (/^[wWbBeE]$/.test(key)) return words(term, pos, key);
  if (key === "{" || key === "}") {
    const step = key === "{" ? -1 : 1;
    let y = row + step;
    const filled = () => Boolean(buffer.getLine(y)?.translateToString(true).trim());
    while (y >= 0 && y < buffer.length && !filled()) y += step;
    while (y >= 0 && y < buffer.length && filled()) y += step;
    return clamp(y, buffer.length - 1) * cols;
  }
  return clamp(pos + (steps[key] ?? 0), buffer.length * cols - 1);
};
