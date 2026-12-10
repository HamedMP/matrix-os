import { terminalSearchHeader, type TerminalDirectoryStatus, type TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import type { AgentStatus } from "@matrix-os/studio-ui";

/** Search all terminal output (3c.5 `3039:6278`): pure view model over each computer's `GET /api/terminal/search`. */

export type ComputerAnswer =
  | { state: "ok"; hits: TerminalSearchHit[]; partial: boolean }
  | { state: "error" };

export interface OutputRow { key: string; slot: string; hit: TerminalSearchHit }

const RANK: Record<AgentStatus, number> = { failed: 0, "needs-you": 1, working: 2, idle: 3, done: 4, offline: 5 };

export function hitStatus(status: TerminalDirectoryStatus): AgentStatus {
  if (status === "working") return "working";
  if (status === "blocked") return "needs-you";
  if (status === "error") return "failed";
  if (status === "done") return "done";
  return "idle";
}

/** Rows in computer order; inside a computer, failing terminals first (3c.5 lists the error first). */
export function mergeHits(answers: Readonly<Record<string, ComputerAnswer>>, order: readonly string[], computer: string): OutputRow[] {
  const rows: OutputRow[] = [];
  for (const slot of order) {
    if (computer !== "all" && computer !== slot) continue;
    const answer = answers[slot];
    if (!answer || answer.state !== "ok") continue;
    const sorted = [...answer.hits].sort((a, b) => RANK[hitStatus(a.entry.status)] - RANK[hitStatus(b.entry.status)]);
    for (const hit of sorted) rows.push({ key: `${slot}|${hit.entry.ref.tabId}|${hit.lineNumber}`, slot, hit });
  }
  return rows;
}

export function searchSummary(answers: Readonly<Record<string, ComputerAnswer>>, total: number): string {
  const answered = Object.values(answers).filter((answer): answer is Extract<ComputerAnswer, { state: "ok" }> => answer.state === "ok");
  return terminalSearchHeader({
    matches: answered.reduce((sum, answer) => sum + answer.hits.length, 0),
    searched: answered.length,
    total,
    incomplete: answered.some((answer) => answer.partial),
  });
}

/** [before, match, after] for a literal, case-insensitive match. */
export function splitMatch(text: string, query: string): [string, string, string] {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at === -1) return [text, "", ""];
  return [text.slice(0, at), text.slice(at, at + q.length), text.slice(at + q.length)];
}

export function lineLabel(lineNumber: number): string {
  return `line ${lineNumber.toLocaleString("en-US")}`;
}

export function sinceDayAgo(now: Date): string {
  return new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
}
