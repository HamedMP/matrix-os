import type { ChangedFile, DiffHunk, DiffLine, FileStatus, RepoStatus } from "./types";

/** Pure helpers for the Changes views: labels, status letters, unified-diff parsing, split rows. */

export const STATUS_LABEL: Record<FileStatus, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  U: "Untracked",
};

/** Tint text tokens per letter (Figma 83.7: M blue, A green, D red, R violet-ish working, U orange). */
export const STATUS_TONE: Record<FileStatus, string> = {
  M: "text-tint-text-info",
  A: "text-tint-text-done",
  D: "text-tint-text-failed",
  R: "text-tint-text-working",
  U: "text-tint-text-needs-you",
};

/** A git porcelain code or a letter from the gateway as one of our five letters. Unknown codes read as Modified. */
export function statusLetter(code: string): FileStatus {
  const value = code.trim().toUpperCase();
  if (value === "??" || value === "U" || value === "UNTRACKED") return "U";
  if (value.startsWith("R") || value === "RENAMED") return "R";
  if (value === "A" || value === "C" || value === "ADDED" || value.startsWith("A")) return "A";
  if (value === "D" || value === "DELETED" || value.startsWith("D")) return "D";
  return "M";
}

export function fileName(path: string): string {
  const at = path.lastIndexOf("/");
  return at >= 0 ? path.slice(at + 1) : path;
}

export function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : "";
}

export function changeTotals(files: readonly ChangedFile[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}

/** "3 files · +18 −4" (3h.1 toolbar). */
export function changeSummary(files: readonly ChangedFile[]): string {
  const { additions, deletions } = changeTotals(files);
  return `${files.length} ${files.length === 1 ? "file" : "files"} · +${additions} −${deletions}`;
}

export function commitLabel(count: number): string {
  return `Commit ${count} ${count === 1 ? "file" : "files"}`;
}

/** "origin/main" → "main". */
export function baseName(base: string | null): string | null {
  if (!base) return null;
  const at = base.indexOf("/");
  return at >= 0 ? base.slice(at + 1) : base;
}

/** "fix-ci · 2 ahead of main" (83.7 branch row). */
export function branchLine(status: Pick<RepoStatus, "branch" | "base" | "ahead" | "behind">): string {
  const base = baseName(status.base);
  if (!base) return status.branch;
  const parts: string[] = [];
  if (status.ahead > 0) parts.push(`${status.ahead} ahead`);
  if (status.behind > 0) parts.push(`${status.behind} behind`);
  return parts.length ? `${status.branch} · ${parts.join(", ")} of ${base}` : `${status.branch} · up to date with ${base}`;
}

/** A PR link the views may render: https on github.com only; anything else stays plain text. */
export function pullRequestHref(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") ? parsed.toString() : null;
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export interface SplitRow { left: DiffLine | null; right: DiffLine | null }

/** Pairs each run of removed lines with the added lines after it (Split view). */
export function splitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = [];
  let at = 0;
  while (at < hunk.lines.length) {
    const line = hunk.lines[at]!;
    if (line.kind === "context") {
      rows.push({ left: line, right: line });
      at += 1;
      continue;
    }
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (at < hunk.lines.length && hunk.lines[at]!.kind === "del") removed.push(hunk.lines[at++]!);
    while (at < hunk.lines.length && hunk.lines[at]!.kind === "add") added.push(hunk.lines[at++]!);
    for (let row = 0; row < Math.max(removed.length, added.length); row += 1) rows.push({ left: removed[row] ?? null, right: added[row] ?? null });
  }
  return rows;
}

/** The selected file after `files` changed: keep it if still there, else the first file. */
export function keepSelection(files: readonly ChangedFile[], selected: string | null): string | null {
  if (selected && files.some((file) => file.path === selected)) return selected;
  return files[0]?.path ?? null;
}

/** Paths to commit: every changed file that isn't switched off. */
export function includedPaths(files: readonly ChangedFile[], excluded: ReadonlySet<string> | readonly string[]): string[] {
  const off = excluded instanceof Set ? excluded : new Set(excluded);
  return files.filter((file) => !off.has(file.path)).map((file) => file.path);
}
