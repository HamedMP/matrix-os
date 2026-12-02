"use client";

import { Check, Minus, X } from "lucide-react";
import { PHASE1_STAGE_KINDS, type FactoryEmployee, type FactoryRun, type FactoryStageRun, type Phase1StageKind } from "@matrix-os/contracts/factory/client";
import { costText, formatMinutes, isRunEnded, minutesBetween } from "./model.js";
import { EmployeeAvatar } from "./primitives.js";

const KIND_LABEL: Record<Phase1StageKind, string> = { implement: "Implement", review: "Review", checks: "Checks", ship: "Ship gate" };
type StepState = "done" | "current" | "failed" | "cancelled" | "upcoming";

export interface TimelineStep {
  kind: Phase1StageKind;
  state: StepState;
  stage: FactoryStageRun | null;
  attempts: number;
}

function kindOf(value: string | null): Phase1StageKind | null {
  return value && (PHASE1_STAGE_KINDS as readonly string[]).includes(value) ? value as Phase1StageKind : null;
}

/** How the current stage of an ended run ended: a stopped run's unfinished stage is cancelled, not done. */
function endedState(run: Pick<FactoryRun, "status" | "outcome">): StepState {
  if (run.status === "failed") return "failed";
  if (run.status === "cancelled" || run.outcome === "cancelled") return "cancelled";
  return "done";
}

/** Implement, review, checks, ship gate with what each has done so far: done before the current stage, upcoming after it. */
export function timelineSteps(run: Pick<FactoryRun, "currentStage" | "status" | "outcome">, stages: readonly FactoryStageRun[]): TimelineStep[] {
  // currentStage is the configured stage id; resolve its kind from the stage records, and fall back to the id for stages with no record yet.
  const currentRecord = run.currentStage ? stages.findLast((stage) => stage.stageId === run.currentStage && stage.kind === "stage") : undefined;
  const current = kindOf(currentRecord?.stageKind ?? null) ?? kindOf(run.currentStage);
  const currentIndex = current ? PHASE1_STAGE_KINDS.indexOf(current) : -1;
  const merged = run.outcome === "merged_clean" || run.outcome === "merged_rework";
  return PHASE1_STAGE_KINDS.map((kind, index) => {
    const ofKind = stages.filter((stage) => kindOf(stage.stageKind) === kind && stage.kind === "stage");
    const latest = ofKind.at(-1) ?? null;
    let state: StepState = "upcoming";
    if (merged || index < currentIndex) state = "done";
    else if (index === currentIndex) state = isRunEnded(run) ? endedState(run) : "current";
    else if (latest?.status === "finished") state = "done";
    if (latest?.status === "failed" && state !== "done") state = "failed";
    return { kind, state, stage: latest, attempts: ofKind.length };
  });
}

export function StageTimeline({ run, stages, employees, nowMs }: {
  run: FactoryRun; stages: readonly FactoryStageRun[]; employees: readonly FactoryEmployee[]; nowMs: number;
}) {
  return <ol className="ct-timeline" aria-label="Stages">
    {timelineSteps(run, stages).map((step) => {
      const employee = step.stage?.employeeId ? employees.find((candidate) => candidate.id === step.stage!.employeeId) ?? null : null;
      const minutes = step.stage ? minutesBetween(step.stage.startedAt, step.stage.finishedAt, nowMs) : null;
      return <li key={step.kind} className="ct-stage" data-state={step.state}>
        <span className="ct-stage__dot" aria-hidden>
          {step.state === "done" ? <Check size={12} strokeWidth={3} /> : step.state === "failed" ? <X size={12} strokeWidth={3} />
            : step.state === "cancelled" ? <Minus size={12} strokeWidth={3} /> : null}
        </span>
        <span className="ct-section" style={{ gap: 2, minWidth: 0 }}>
          <span className="ct-stage__name">{KIND_LABEL[step.kind]}{step.attempts > 1 ? ` · round ${step.attempts}` : ""}
            <span className="sr-only"> ({step.state})</span></span>
          {employee || step.stage ? <span className="ct-stage__who">
            {employee ? <><EmployeeAvatar name={employee.name} size={18} />{employee.name}</> : null}
            {step.stage ? <span>{costText(step.stage.usage)}</span> : null}
          </span> : null}
        </span>
        <span className="ct-mono ct-muted">{minutes !== null ? formatMinutes(minutes) : ""}</span>
      </li>;
    })}
  </ol>;
}
