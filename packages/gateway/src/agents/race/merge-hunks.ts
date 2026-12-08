import { createHash } from "node:crypto";

/**
 * Spec 2782 RAC-5/RAC-7: racers' diffs as hunks with stable ids, overlap detection for the
 * person's picks, and one patch that applies them onto the base. Overlaps are reported,
 * never resolved silently.
 */
export const MAX_FILES = 200;
export const MAX_HUNKS_PER_FILE = 50;
export const MAX_HUNK_LINES = 400;

export interface DiffHunk {
  id: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  additions: number;
  deletions: number;
  /** The hunk body (context, `-` and `+` lines), capped. */
  lines: string[];
  truncated: boolean;
}
export interface DiffFile {
  path: string;
  /** `diff --git`, mode, `---` and `+++` lines, kept to rebuild a patch. */
  header: string;
  hunks: DiffHunk[];
}
export interface PickedHunk { entryId: string; path: string; header: string; hunk: DiffHunk }
export interface MergeConflict { path: string; hunks: Array<{ entryId: string; hunkId: string }> }

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function hunkId(path: string, header: string, body: readonly string[]): string {
  return createHash("sha256").update(`${path}\n${header}\n${body.join("\n")}`).digest("hex").slice(0, 16);
}

/** `git diff` (unified) → files and hunks. Binary files and anything past the caps are skipped. */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let headerLines: string[] = [];
  let hunk: { header: string; oldStart: number; oldLines: number; newStart: number; newLines: number; body: string[] } | null = null;
  const closeHunk = () => {
    if (!file || !hunk) return;
    if (file.hunks.length < MAX_HUNKS_PER_FILE) {
      const additions = hunk.body.filter((line) => line.startsWith("+")).length;
      const deletions = hunk.body.filter((line) => line.startsWith("-")).length;
      file.hunks.push({
        id: hunkId(file.path, hunk.header, hunk.body), oldStart: hunk.oldStart, oldLines: hunk.oldLines, newStart: hunk.newStart, newLines: hunk.newLines,
        additions, deletions, lines: hunk.body.slice(0, MAX_HUNK_LINES), truncated: hunk.body.length > MAX_HUNK_LINES,
      });
    }
    hunk = null;
  };
  const closeFile = () => {
    closeHunk();
    if (file && file.hunks.length > 0 && files.length < MAX_FILES) files.push(file);
    file = null;
  };
  for (const line of text.replace(/\r/g, "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      closeFile();
      headerLines = [line];
      continue;
    }
    const match = HUNK_HEADER.exec(line);
    if (match) {
      if (!file) {
        const plus = headerLines.find((entry) => entry.startsWith("+++ "));
        const minus = headerLines.find((entry) => entry.startsWith("--- "));
        const raw = plus && plus !== "+++ /dev/null" ? plus.slice(4) : minus?.slice(4) ?? "";
        const path = raw.replace(/^[ab]\//, "");
        if (!path) continue;
        file = { path, header: headerLines.join("\n"), hunks: [] };
      }
      closeHunk();
      hunk = {
        header: line, oldStart: Number(match[1]), oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]), newLines: match[4] === undefined ? 1 : Number(match[4]), body: [],
      };
      continue;
    }
    if (hunk && (line.startsWith(" ") || line.startsWith("+") || line.startsWith("-") || line.startsWith("\\"))) {
      hunk.body.push(line);
    } else if (!hunk && !file) {
      headerLines.push(line);
    } else if (line === "") {
      continue;
    }
  }
  closeFile();
  return files;
}

/** Picks whose old-side ranges intersect in the same file (different hunks). */
export function findOverlaps(picks: readonly PickedHunk[]): MergeConflict[] {
  const conflicts: MergeConflict[] = [];
  const byPath = new Map<string, PickedHunk[]>();
  for (const pick of picks) byPath.set(pick.path, [...(byPath.get(pick.path) ?? []), pick]);
  for (const [path, list] of byPath) {
    const sorted = [...list].sort((a, b) => a.hunk.oldStart - b.hunk.oldStart);
    const clashing = new Set<PickedHunk>();
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i]!.hunk;
        const b = sorted[j]!.hunk;
        if (a.id === b.id) continue;
        const aEnd = a.oldStart + Math.max(a.oldLines, 1) - 1;
        if (b.oldStart <= aEnd) {
          clashing.add(sorted[i]!);
          clashing.add(sorted[j]!);
        }
      }
    }
    if (clashing.size) conflicts.push({ path, hunks: sorted.filter((pick) => clashing.has(pick)).map((pick) => ({ entryId: pick.entryId, hunkId: pick.hunk.id })) });
  }
  return conflicts;
}

/** One patch: per file, hunks in old-side order with new-side starts shifted by earlier hunks. */
export function buildPatch(picks: readonly PickedHunk[]): string {
  const byPath = new Map<string, PickedHunk[]>();
  for (const pick of picks) byPath.set(pick.path, [...(byPath.get(pick.path) ?? []), pick]);
  const out: string[] = [];
  for (const [, list] of [...byPath].sort(([a], [b]) => a.localeCompare(b))) {
    const unique = [...new Map(list.map((pick) => [pick.hunk.id, pick])).values()].sort((a, b) => a.hunk.oldStart - b.hunk.oldStart);
    out.push(unique[0]!.header);
    let shift = 0;
    for (const { hunk } of unique) {
      const newStart = hunk.oldLines === 0 && hunk.oldStart === 0 ? hunk.newStart : hunk.oldStart + shift;
      out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@`);
      out.push(...hunk.lines);
      shift += hunk.newLines - hunk.oldLines;
    }
  }
  return `${out.join("\n")}\n`;
}
