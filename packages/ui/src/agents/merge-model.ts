import type { MergeRaceResult, Race, RaceDiffHunk } from "@matrix-os/contracts/agents-orchestration";

const SHORT: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", agy: "Antigravity", hermes: "Hermes", shell: "Shell" };

/** Racer names as the person sees them: "Claude", "Codex", and "Codex 2" when a harness repeats. */
export function racerLabels(race: Pick<Race, "entries">): Map<string, string> {
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const entry of race.entries) {
    const count = (seen.get(entry.harness) ?? 0) + 1;
    seen.set(entry.harness, count);
    labels.set(entry.id, `${SHORT[entry.harness] ?? entry.harness}${count > 1 ? ` ${count}` : ""}`);
  }
  return labels;
}

export const pickKey = (entryId: string, hunkId: string) => `${entryId}|${hunkId}`;

export function conflictKeys(result: MergeRaceResult | null): Set<string> {
  if (!result || result.state !== "conflict") return new Set();
  return new Set(result.conflicts.flatMap((conflict) => conflict.hunks.map((hunk) => pickKey(hunk.entryId, hunk.hunkId))));
}

export function hunkLineStyle(line: string): "add" | "del" | "ctx" {
  return line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
}

export function hunkLabel(hunk: Pick<RaceDiffHunk, "additions" | "deletions">): string {
  return `+${hunk.additions} −${hunk.deletions}`;
}
