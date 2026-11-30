"use client";

import { CircleHelp, GitPullRequest, Repeat2 } from "lucide-react";
import type { FactoryEmployee, FactoryRun } from "@matrix-os/contracts/factory/client";
import { RUN_COLUMNS, RUN_OUTCOME_LABEL, RUN_STATUS_LABEL, formatMinutes, isRunEnded, minutesBetween, runSemantic, type RunColumns } from "./model.js";
import { EmployeeAvatar, StatusPill } from "./primitives.js";
import type { RunWorker } from "./use-run-workers.js";

export interface RunsBoardProps {
  columns: RunColumns;
  /** The employee working each active run, and its review round, from loaded run details. */
  workers?: Readonly<Record<string, RunWorker>>;
  employees?: readonly FactoryEmployee[];
  nowMs: number;
  selectedRunId: string | null;
  onSelect(run: FactoryRun): void;
}

const NO_WORKERS: Readonly<Record<string, RunWorker>> = Object.freeze({});
const NO_EMPLOYEES: readonly FactoryEmployee[] = Object.freeze([]);

/** Runs by stage: Queued, Implement, Review, Checks, Ship gate, Done. */
export function RunsBoard({ columns, workers = NO_WORKERS, employees = NO_EMPLOYEES, nowMs, selectedRunId, onSelect }: RunsBoardProps) {
  return <div className="ct-board" data-slot="control-tower-runs">
    {RUN_COLUMNS.map((column) => {
      const runs = columns[column.id];
      return <section key={column.id} aria-label={`${column.label} (${runs.length})`} className="ct-col">
        <h3 className="ct-col__head">{column.label}<span className="ct-tab__count">{runs.length}</span></h3>
        {runs.length === 0 ? <p className="ct-col__empty">Nothing here</p> : null}
        {runs.map((run) => {
          const worker = workers[run.id] ?? null;
          const employee = worker?.employeeId ? employees.find((candidate) => candidate.id === worker.employeeId) ?? null : null;
          return <RunCard key={run.id} run={run} employee={employee} reviewRound={worker?.reviewRound ?? null} nowMs={nowMs}
            selected={run.id === selectedRunId} onSelect={() => onSelect(run)} />;
        })}
      </section>;
    })}
  </div>;
}

/** What the card says about where the run is: a question waiting on a person, or its status once it is not simply running. */
function RunState({ run }: { run: FactoryRun }) {
  if (run.status === "waiting_human") return <span className="ct-run__ask"><CircleHelp size={13} aria-hidden />Needs you</span>;
  if (!isRunEnded(run) && (run.status === "running" || run.status === "queued")) return null;
  return <StatusPill semantic={runSemantic(run)}>{run.outcome ? RUN_OUTCOME_LABEL[run.outcome] : RUN_STATUS_LABEL[run.status]}</StatusPill>;
}

function showRound(run: FactoryRun, round: number | null): round is number {
  return round !== null && !isRunEnded(run) && (round > 1 || run.currentStage === "review");
}

function RunCard({ run, employee, reviewRound, nowMs, selected, onSelect }: {
  run: FactoryRun; employee: FactoryEmployee | null; reviewRound: number | null; nowMs: number; selected: boolean; onSelect(): void;
}) {
  const key = run.taskKey ?? run.title.slice(0, 24);
  const elapsed = isRunEnded(run) ? null : minutesBetween(run.startedAt ?? run.createdAt, null, nowMs);
  return <button type="button" onClick={onSelect} aria-pressed={selected} aria-label={`${key}: ${run.title}`} className="ct-run">
    <span className="ct-run__top">
      <span className="ct-mono">{key}</span>
      {run.prNumber ? <span className="ct-mono" style={{ display: "inline-flex", alignItems: "center", gap: 3, marginLeft: "auto" }}>
        <GitPullRequest size={12} aria-hidden />#{run.prNumber}
      </span> : null}
    </span>
    <span className="ct-run__title">{run.title}</span>
    <span className="ct-run__foot">
      {employee ? <span className="ct-run__who"><EmployeeAvatar name={employee.name} size={20} />{employee.name}</span> : null}
      <RunState run={run} />
      {showRound(run, reviewRound) ? <span title={`Review round ${reviewRound}`} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
        <Repeat2 size={12} aria-hidden /><span className="sr-only">Review round </span>r{reviewRound}
      </span> : null}
      {elapsed !== null ? <span className="ct-mono" style={{ marginLeft: "auto", color: "var(--ct-ink-3)" }}>{formatMinutes(elapsed)}</span> : null}
    </span>
  </button>;
}
