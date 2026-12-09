import { useMemo } from "react";
import { bestEntryIds, type Race, type RaceEntry } from "@matrix-os/contracts/agents-orchestration";
import { ComparisonBar } from "./ComparisonBar.js";
import { Check, ChartColumn, FileDiff, Zap } from "lucide-react";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind, type AgentMarkKind } from "../studio/primitives/primitive-model.js";
import "./agents-page.css";

/** Race harness ids to Agent mark kinds (`agy` is Antigravity). */
const markOf = (harness: string) => (harness === "agy" ? "antigravity" : harness);

/** Figma 5.3b pane body: the test result ("✓ 18 passed", "✗ 2 failed · 16 passed"), else what it is doing. */
function testLine(entry: RaceEntry): { text: string; tone?: "done" | "failed" } {
  const { testsPassed, testsTotal, testsRan, testsExitCode } = entry.metrics;
  if (testsRan && testsPassed !== null && testsTotal !== null) {
    const failed = testsTotal - testsPassed;
    return failed > 0 || (testsExitCode ?? 0) !== 0
      ? { text: `✗ ${Math.max(failed, 1)} failed · ${testsPassed} passed`, tone: "failed" } : { text: `✓ ${testsPassed} passed`, tone: "done" };
  }
  return { text: ENTRY_STATE[entry.state] };
}

/** Figma 5.3b state pill: Done, Working, Tests failed, Failed, Starting. */
function paneState(entry: RaceEntry): { label: string; tone: "done" | "working" | "failed" | "neutral" } {
  if (entry.state === "failed") return { label: "Failed", tone: "failed" };
  if (entry.state === "pending") return { label: "Starting", tone: "neutral" };
  const testsFailed = entry.metrics.testsRan && entry.metrics.testsExitCode !== 0 && entry.metrics.testsExitCode !== undefined;
  if (entry.state === "done") return testsFailed ? { label: "Tests failed", tone: "failed" } : { label: "Done", tone: "done" };
  return { label: "Working", tone: "working" };
}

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
  const live = race.entries.filter((entry) => entry.state === "done" || entry.state === "running");
  return <section aria-label="Race" className="agents-race" data-testid="race-view">
    <header className="agents-race-head">
      <Zap aria-hidden size={14} />
      <h2>Race · {race.task}</h2>
      <span className="agents-race-meta">{race.entries.length} agents · {race.projectId} · from {race.baseRef}{race.baseCommit ? ` (${race.baseCommit.slice(0, 7)})` : ""}</span>
      <span className="agents-race-actions">
        {race.mergedBranch ? <Pill tone="done">Merged · {race.mergedBranch}</Pill>
          : onMerge && live.length >= 2 ? <Button tone="studio" size="sm" variant="outline" onClick={onMerge}><FileDiff aria-hidden size={13} />Merge the best parts</Button> : null}
        {onBenchmark ? <Button tone="studio" size="sm" variant="outline" onClick={onBenchmark}><ChartColumn aria-hidden size={13} />Save as benchmark</Button> : null}
        {race.state === "running" && onCancel ? <Button tone="studio" size="sm" variant="ghost" onClick={onCancel}>Cancel race</Button> : null}
        {race.state !== "picked" && race.state !== "cancelled" && onPick ? <Button tone="studio" size="sm" disabled={live.length === 0} onClick={onPick}>
          <Check aria-hidden size={13} />Pick winner</Button> : null}
      </span>
    </header>
    <div className="agents-race-grid" data-count={race.entries.length}>
      {race.entries.map((entry) => {
        const state = paneState(entry);
        return <article key={entry.id} data-testid="race-pane" className="agents-race-pane" data-winner={race.winnerEntryId === entry.id ? "true" : undefined}>
          <header className="agents-race-pane-head">
            {isAgentMarkKind(markOf(entry.harness)) ? <span aria-hidden><AgentMark agent={markOf(entry.harness) as AgentMarkKind} /></span> : null}
            <span className="agents-race-pane-name">{HARNESS_LABEL[entry.harness] ?? entry.harness}{entry.model ? ` · ${entry.model}` : ""}</span>
            <span className="agents-race-pane-branch">{entry.branch}</span>
            {race.winnerEntryId === entry.id ? <Pill tone="done">✓ Kept</Pill> : <Pill tone={state.tone}>{state.label}</Pill>}
          </header>
          <div className="agents-race-pane-body">
            {entry.failure ? <p role="alert" style={{ color: "var(--studio-tint-text-failed)" }}>Failed · {FAILURE[entry.failure]}</p>
              : <p className="agents-race-pane-state" data-tone={testLine(entry).tone}>{testLine(entry).text}</p>}
            {entry.workspaceId && entry.tabId ? <Button tone="studio" size="sm" variant="outline" onClick={() => onOpenEntry(entry)}>Open pane</Button> : null}
          </div>
          <ComparisonBar metrics={entry.metrics} best={best.get(entry.id)} />
        </article>;
      })}
    </div>
  </section>;
}
