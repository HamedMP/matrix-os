"use client";

import { CircleHelp, GitPullRequest } from "lucide-react";
import type { FactoryRun } from "@matrix-os/contracts/factory/client";
import { RUN_COLUMNS, RUN_OUTCOME_LABEL, RUN_STATUS_LABEL, runSemantic, type RunColumns } from "./model.js";
import { StatusPill } from "./primitives.js";
import { focusRing, panelStyle, tone } from "./style.js";

export interface RunsBoardProps {
  columns: RunColumns;
  /** Employee names working each run's current stage, by run id, when known (from loaded run details). */
  workers?: Readonly<Record<string, string>>;
  selectedRunId: string | null;
  onSelect(run: FactoryRun): void;
}

const NO_WORKERS: Readonly<Record<string, string>> = Object.freeze({});

/** Runs by stage: Queued, Implement, Review, Checks, Ship gate, Done. */
export function RunsBoard({ columns, workers = NO_WORKERS, selectedRunId, onSelect }: RunsBoardProps) {
  return <div className="grid min-h-0 grid-cols-6 gap-2 overflow-x-auto px-4 pb-3" data-slot="control-tower-runs">
    {RUN_COLUMNS.map((column) => {
      const runs = columns[column.id];
      return <section key={column.id} aria-label={`${column.label} (${runs.length})`} className="flex min-w-[150px] flex-col gap-1.5">
        <h3 className="flex items-center justify-between px-1 text-[12px] font-semibold" style={tone.secondary}>
          {column.label}<span style={tone.muted}>{runs.length}</span>
        </h3>
        {runs.map((run) => <RunCard key={run.id} run={run} worker={workers[run.id] ?? null}
          selected={run.id === selectedRunId} onSelect={() => onSelect(run)} />)}
      </section>;
    })}
  </div>;
}

function RunCard({ run, worker, selected, onSelect }: { run: FactoryRun; worker: string | null; selected: boolean; onSelect(): void }) {
  const key = run.taskKey ?? run.title.slice(0, 24);
  const waiting = run.status === "waiting_human";
  const label = `${key}: ${run.title}`;
  return <button type="button" onClick={onSelect} aria-pressed={selected} aria-label={label}
    className={`flex flex-col gap-1 rounded-xl border px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] aria-pressed:border-[var(--text-primary,var(--foreground))] ${focusRing}`}
    style={panelStyle}>
    <span className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={tone.primary}>
      {key}
      {run.prNumber ? <span className="inline-flex items-center gap-0.5 text-[11px] font-medium" style={tone.secondary}>
        <GitPullRequest size={11} aria-hidden />#{run.prNumber}
      </span> : null}
      {waiting ? <CircleHelp size={12} aria-label="Waiting for a person" /> : null}
    </span>
    <span className="line-clamp-2 text-[12px]" style={tone.secondary}>{run.title}</span>
    <span className="flex flex-wrap items-center gap-1">
      {worker ? <StatusPill semantic="info">{worker}</StatusPill> : null}
      <StatusPill semantic={runSemantic(run)}>{run.outcome ? RUN_OUTCOME_LABEL[run.outcome] : RUN_STATUS_LABEL[run.status]}</StatusPill>
    </span>
  </button>;
}
