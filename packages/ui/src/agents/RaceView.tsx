import { useMemo, type CSSProperties } from "react";
import { bestEntryIds, type Race, type RaceEntry } from "@matrix-os/contracts/agents-orchestration";
import { ComparisonBar } from "./ComparisonBar.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };
const HARNESS_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", pi: "Pi", agy: "Antigravity", hermes: "Hermes" };
const ENTRY_STATE: Record<RaceEntry["state"], string> = { pending: "creating worktree…", running: "working", done: "done", failed: "failed" };
const FAILURE: Record<NonNullable<RaceEntry["failure"]>, string> = { worktree: "worktree could not be created", spawn: "agent could not start", crash: "interrupted by a restart", exit: "agent exited with an error" };

/** Cells highlighted green: only where at least two racers have a value (RAC-5, vacuous-truth rule). */
function bestCells(entries: readonly RaceEntry[]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const mark = (metric: string, ids: string[]) => { for (const id of ids) result.set(id, new Set([...(result.get(id) ?? []), metric])); };
  mark("timeMs", bestEntryIds(entries, "timeMs", "min"));
  mark("costUsd", bestEntryIds(entries, "costUsd", "min"));
  mark("tokens", bestEntryIds(entries, "tokens", "min"));
  mark("tests", bestEntryIds(entries, "testsPassed", "max"));
  return result;
}

/**
 * 5.3b Race: up to four panes side by side (fewer reflow), each with its racer's
 * state and comparison bar. Opening a pane jumps to the racer's terminal.
 */
export function RaceView({ race, onOpenEntry, onCancel, onPick, onBenchmark, onMerge }: {
  race: Race;
  onOpenEntry(entry: RaceEntry): void;
  onCancel?(): void;
  onPick?(): void;
  onBenchmark?(): void;
  /** RAC-7: open "Merge the best parts". */
  onMerge?(): void;
}) {
  const best = useMemo(() => bestCells(race.entries), [race.entries]);
  return <section aria-label="Race" className="flex flex-col gap-3" data-testid="race-view">
    <header className="flex items-baseline gap-2 text-xs">
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{race.task}</h2>
      <span style={muted}>{race.projectId} · from {race.baseRef}{race.baseCommit ? ` (${race.baseCommit.slice(0, 7)})` : ""} · {race.state}</span>
      {race.state !== "picked" && race.state !== "cancelled" && onPick ? <button type="button" className="rounded-md border px-2 py-0.5" style={border} onClick={onPick}
        disabled={!race.entries.some((entry) => entry.state === "done" || entry.state === "running")}>Pick winner</button> : null}
      {race.mergedBranch ? <span style={{ color: "#15803D" }}>Merged · {race.mergedBranch}</span>
        : onMerge && race.entries.filter((entry) => entry.state === "done" || entry.state === "running").length >= 2
          ? <button type="button" className="rounded-md border px-2 py-0.5" style={border} onClick={onMerge}>Merge the best parts</button> : null}
      {onBenchmark ? <button type="button" className="rounded-md border px-2 py-0.5" style={border} onClick={onBenchmark}>Save as benchmark</button> : null}
      {race.state === "running" && onCancel ? <button type="button" className="rounded-md border px-2 py-0.5" style={border} onClick={onCancel}>Cancel race</button> : null}
    </header>
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${race.entries.length}, minmax(0, 1fr))` }}>
      {race.entries.map((entry) => <article key={entry.id} data-testid="race-pane" className="flex flex-col gap-2 rounded-lg border p-2 text-xs"
        style={{ ...border, ...(race.winnerEntryId === entry.id ? { borderColor: "#16A34A" } : {}) }}>
        {race.winnerEntryId === entry.id ? <p className="font-medium" style={{ color: "#15803D" }}>✓ Kept</p> : null}
        <div className="flex items-center gap-2">
          <span className="font-medium">{HARNESS_LABEL[entry.harness] ?? entry.harness}{entry.model ? ` · ${entry.model}` : ""}</span>
          <span className="ml-auto" style={muted}>{ENTRY_STATE[entry.state]}</span>
        </div>
        <p className="truncate font-mono text-[11px]" style={muted}>{entry.branch}</p>
        {entry.failure ? <p role="alert" style={{ color: "#B91C1C" }}>Failed · {FAILURE[entry.failure]}</p> : null}
        <ComparisonBar metrics={entry.metrics} best={best.get(entry.id)} />
        {entry.workspaceId && entry.tabId ? <button type="button" className="self-start rounded-md border px-2 py-0.5" style={border} onClick={() => onOpenEntry(entry)}>Open pane</button> : null}
      </article>)}
    </div>
  </section>;
}
