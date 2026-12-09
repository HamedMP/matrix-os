export const LINE_DIFF_MAX_LINES = 2_000;

export interface DiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

export interface LineDiff {
  lines: DiffLine[];
  /** True when either side exceeded the line cap and only the first lines were compared. */
  truncated: boolean;
}

/**
 * Line diff of `mine` against `theirs` (removed = only in mine, added = only in theirs), by longest
 * common subsequence after trimming the shared prefix and suffix. Capped at 2,000 lines per side.
 */
export function lineDiff(mine: string, theirs: string, maxLines = LINE_DIFF_MAX_LINES): LineDiff {
  let a = mine.split("\n");
  let b = theirs.split("\n");
  const truncated = a.length > maxLines || b.length > maxLines;
  a = a.slice(0, maxLines);
  b = b.slice(0, maxLines);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const rows = midA.length + 1;
  const cols = midB.length + 1;
  // lengths[i * cols + j] = LCS length of midA[i..] and midB[j..].
  const lengths = new Uint16Array(rows * cols);
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      lengths[i * cols + j] = midA[i] === midB[j]
        ? lengths[(i + 1) * cols + j + 1]! + 1
        : Math.max(lengths[(i + 1) * cols + j]!, lengths[i * cols + j + 1]!);
    }
  }
  const lines: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) { lines.push({ kind: "same", text: midA[i]! }); i++; j++; }
    else if (lengths[(i + 1) * cols + j]! >= lengths[i * cols + j + 1]!) { lines.push({ kind: "remove", text: midA[i]! }); i++; }
    else { lines.push({ kind: "add", text: midB[j]! }); j++; }
  }
  while (i < midA.length) lines.push({ kind: "remove", text: midA[i++]! });
  while (j < midB.length) lines.push({ kind: "add", text: midB[j++]! });
  for (const text of a.slice(endA)) lines.push({ kind: "same", text });
  return { lines, truncated };
}
