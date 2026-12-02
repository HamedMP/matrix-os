"use client";

import { KeyRound, Laptop, Monitor, Plus, Sparkles, Users } from "lucide-react";
import type { FactoryEmployee, FactoryRun } from "@matrix-os/contracts/factory/client";
import { costText, formatMinutes, isRunEnded, minutesBetween } from "./model.js";
import type { ControlTowerClient } from "./client.js";
import { EmployeeFace, EmptyState, PresenceLabel } from "./primitives.js";
import { employeePresence } from "./team-model.js";
import type { RunWorker } from "./use-run-workers.js";

export interface EmployeesViewProps {
  client: ControlTowerClient;
  employees: readonly FactoryEmployee[];
  runs: readonly FactoryRun[];
  workers: Readonly<Record<string, RunWorker>>;
  owner: boolean;
  nowMs: number;
  selectedId: string | null;
  onSelect(employeeId: string): void;
  onHire?(): void;
}

const ACCESS_LABEL = { matrix_ai: "Matrix AI credits", own_login: "Own login" } as const;

/** The run an employee is working, from the active runs' workers. */
export function employeeRun(employee: FactoryEmployee, runs: readonly FactoryRun[], workers: Readonly<Record<string, RunWorker>>): FactoryRun | null {
  return runs.find((run) => !isRunEnded(run) && workers[run.id]?.employeeId === employee.id) ?? null;
}

/** The roster: who is on the team, what each is doing now, and what their work cost today. */
export function EmployeesView({ client, employees, runs, workers, owner, nowMs, selectedId, onSelect, onHire }: EmployeesViewProps) {
  const active = employees.filter((employee) => employee.status !== "retired");
  if (active.length === 0) {
    return <EmptyState icon={<Users size={20} />} title={owner ? "Hire your first employee" : "No one is on the team yet"}
      description={owner
        ? "Each employee gets its own computer and works the stages its roles allow: building, reviewing, fixing."
        : "The owner of this factory hires employees. Once they do, you can message them and steer their runs here."}
      action={owner ? "Hire your first employee" : undefined} onAction={owner ? onHire : undefined} />;
  }
  return <ul className="ct-roster" aria-label="Employees">
    {active.map((employee) => {
      const run = employeeRun(employee, runs, workers);
      return <li key={employee.id} style={{ display: "contents" }}>
        <PersonCard client={client} employee={employee} run={run} nowMs={nowMs} selected={employee.id === selectedId} onSelect={() => onSelect(employee.id)} />
      </li>;
    })}
    {owner && onHire ? <li style={{ display: "contents" }}>
      <button type="button" className="ct-person ct-person--hire" onClick={onHire}><Plus size={20} aria-hidden />Hire another employee</button>
    </li> : null}
  </ul>;
}

function PersonCard({ client, employee, run, nowMs, selected, onSelect }: {
  client: ControlTowerClient; employee: FactoryEmployee; run: FactoryRun | null; nowMs: number; selected: boolean; onSelect(): void;
}) {
  const presence = employeePresence(employee, run?.status);
  const started = run ? minutesBetween(run.startedAt ?? run.createdAt, null, nowMs) : null;
  return <button type="button" className="ct-person" aria-pressed={selected} onClick={onSelect} aria-label={`${employee.name}, ${employee.roles.map((role) => role.roleId).join(", ")}`}>
    <span className="ct-person__top">
      <EmployeeFace client={client} employee={employee} size={44} presence={presence} />
      <PersonHeading name={employee.name} title={employee.title} presence={presence} />
    </span>
    <span className="ct-person__work">
      {run ? <>
        <span style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <span className="ct-mono ct-quiet">{run.taskKey ?? ""}</span> {run.title}
        </span>
        <span className="ct-muted" style={{ fontSize: 12 }}>
          {[run.currentStage ?? "Queued", started !== null ? formatMinutes(started) : null, costText(run.usage).replace(/^Cost unknown$/, "cost unknown")].filter(Boolean).join(", ")}
        </span>
      </> : <span className="ct-muted">{presence === "needs_login" ? "Waiting for a sign-in" : presence === "setting_up" ? "Getting their computer ready" : "No card right now"}</span>}
    </span>
    <span className="ct-person__meta">
      {employee.roles.map((pin) => <span key={pin.roleId} className="ct-chip">{pin.roleId} <span className="ct-mono">v{pin.roleVersion}</span></span>)}
    </span>
    <span className="ct-person__foot">
      <span>{employee.local ? <Laptop size={13} aria-hidden /> : <Monitor size={13} aria-hidden />}{employee.local ? "This computer" : "Factory computer"}</span>
      <span>{employee.accessSource === "matrix_ai" ? <Sparkles size={13} aria-hidden /> : <KeyRound size={13} aria-hidden />}{ACCESS_LABEL[employee.accessSource]}</span>
    </span>
  </button>;
}

function PersonHeading({ name, title, presence }: { name: string; title: string | null; presence: ReturnType<typeof employeePresence> }) {
  return <span className="ct-section" style={{ gap: 2, minWidth: 0 }}>
    <span className="ct-person__name">{name}</span>
    {title ? <span className="ct-person__title">{title}</span> : null}
    <PresenceLabel presence={presence} />
  </span>;
}
