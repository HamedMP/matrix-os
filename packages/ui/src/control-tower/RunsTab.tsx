"use client";

import { Inbox } from "lucide-react";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import type { RunColumns } from "./model.js";
import { EmptyState } from "./primitives.js";
import { RunsBoard } from "./RunsBoard.js";
import type { RunWorker } from "./use-run-workers.js";

/** The Runs tab: a note under the first-run hero, an empty state before the first card, or the board. */
export function RunsTab({ firstRun, owner, columns, workers, employees, nowMs, selectedRunId, onSelectRun, onNewTask, onOpenChat }: {
  firstRun: boolean; owner: boolean; columns: RunColumns; workers: Readonly<Record<string, RunWorker>>;
  employees: readonly FactoryEmployee[]; nowMs: number; selectedRunId: string | null; onSelectRun(runId: string | null): void;
  onNewTask?(): void; onOpenChat?(prompt: string): void;
}) {
  // The first-run hero above is this tab's empty state.
  if (firstRun) return <p className="ct-muted" style={{ padding: "4px 20px 24px", fontSize: 13 }}>Runs show here by stage once the first card starts.</p>;
  const total = Object.values(columns).reduce((sum, list) => sum + list.length, 0);
  if (total === 0) {
    return <EmptyState icon={<Inbox size={20} />} title="No runs yet"
      description={owner
        ? "Give the factory a card: create a task here, assign a board card to the factory, or delegate a Linear issue to Matrix."
        : "Start a run by assigning a board card to the factory or delegating a Linear issue to Matrix. Runs show here by stage."}
      action={onNewTask ? "New task" : onOpenChat ? "Open Chat" : undefined}
      onAction={onNewTask ?? (onOpenChat ? () => onOpenChat("Start a factory run for: ") : undefined)} />;
  }
  return <RunsBoard columns={columns} workers={workers} employees={employees} nowMs={nowMs} selectedRunId={selectedRunId}
    onSelect={(run) => onSelectRun(run.id)} />;
}
