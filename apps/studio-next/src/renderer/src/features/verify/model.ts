import type { FilesTextSearchResult } from "@matrix-os/contracts/files-api";

/** "5 results in 3 files", plus why a result is partial. */
export function resultLine(result: FilesTextSearchResult): string {
  if (result.status === "unavailable") return result.reason === "regex_needs_ripgrep" ? "Regular expressions need ripgrep on this computer." : "Search failed on this computer.";
  const files = result.files.length;
  const base = `${result.total} ${result.total === 1 ? "result" : "results"} in ${files} ${files === 1 ? "file" : "files"}`;
  if (result.timedOut) return `${base} · stopped after 3 s`;
  if (result.truncated) return `${base} · first ${result.total} shown`;
  return base;
}

/**
 * Text split into plain and hit parts from [start, end) ranges. `shift` is how many leading characters
 * the caller trimmed, so ranges still land on the right letters. Overlapping or out-of-range ranges are dropped.
 */
export function splitHits(text: string, ranges: ReadonlyArray<readonly [number, number]>, shift = 0): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const [rawStart, rawEnd] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const start = rawStart - shift;
    const end = Math.min(rawEnd - shift, text.length);
    if (start < at || start >= text.length || end <= start) continue;
    if (start > at) parts.push({ text: text.slice(at, start), hit: false });
    parts.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

export function parentFolder(path: string): string {
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : "";
}

export type CheckState = "passed" | "failed" | "running" | "queued";

/** "2 failing", "running", "all passed". */
export function checksSummary(checks: ReadonlyArray<{ state: CheckState }>): { label: string; tone: "failed" | "working" | "done" } {
  const failing = checks.filter((check) => check.state === "failed").length;
  if (failing) return { label: `${failing} failing`, tone: "failed" };
  if (checks.some((check) => check.state === "running" || check.state === "queued")) return { label: "running", tone: "working" };
  return { label: "all passed", tone: "done" };
}
