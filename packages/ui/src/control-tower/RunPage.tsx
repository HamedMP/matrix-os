"use client";

import { useState } from "react";
import { ExternalLink, X } from "lucide-react";
import type { FactoryCommandName, FactoryEmployee, FactoryRun, FactoryStageRun } from "@matrix-os/contracts/factory/client";
import { factoryErrorCopy } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient, RunDetail } from "./client.js";
import {
  RUN_OUTCOME_LABEL, RUN_STATUS_LABEL, costText, formatMinutes, formatTokens, minutesBetween, runSemantic, threadChannelsText, usageTokens,
} from "./model.js";
import { ActionButton, StatusPill } from "./primitives.js";
import { focusRing, panelStyle, tone } from "./style.js";
import { MessageBox, QuestionCard, ThreadMessages } from "./ThreadView.js";
import { useRunDetail, useThread } from "./use-thread.js";

const COMMANDS: readonly FactoryCommandName[] = ["stop", "pause", "resume", "retry", "status"];

export interface RunPageProps {
  client: ControlTowerClient;
  runId: string;
  employees: readonly FactoryEmployee[];
  nowMs: number;
  onClose(): void;
  /** Runs a client action with the overview's error handling (notice on failure). */
  runAction<T>(action: () => Promise<T>): Promise<T | null>;
  onOpenComputer?(employee: FactoryEmployee): void;
  onOpenCard?(run: FactoryRun): void;
  onOpenUrl?(url: string): void;
  onOpenLinear?(run: FactoryRun): void;
}

function activeStage(stages: readonly FactoryStageRun[]): FactoryStageRun | null {
  return [...stages].reverse().find((stage) => stage.finishedAt === null) ?? stages.at(-1) ?? null;
}

/** One run: current stage, versions, the thread with question cards and message box, cost with its basis, and links out. */
export function RunPage({ client, runId, employees, nowMs, onClose, runAction, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear }: RunPageProps) {
  const { detail, phase, error } = useRunDetail(client, runId);
  const thread = useThread(client, detail?.thread ? { threadId: detail.thread.id } : null);
  // A command's reply (/status) is returned, not written to the thread.
  const [reply, setReply] = useState<string | null>(null);
  if (phase === "loading" && !detail) return <p role="status" className="px-4 py-6 text-[13px]" style={tone.muted}>Loading the run…</p>;
  if (!detail) return <p role="alert" className="px-4 py-6 text-[13px]" style={tone.secondary}>{error ?? factoryErrorCopy("internal_error")}</p>;

  const { run, stages, questions, roleVersions } = detail;
  const stage = activeStage(stages);
  const worker = stage?.employeeId ? employees.find((employee) => employee.id === stage.employeeId) ?? null : null;
  const openQuestions = questions.filter((question) => question.status === "open");
  const key = run.taskKey ?? run.title.slice(0, 24);
  const stageMinutes = stage ? minutesBetween(stage.startedAt, stage.finishedAt, nowMs) : null;
  const command = async (name: FactoryCommandName) => setReply((await runAction(() => client.runCommand(run.id, name)))?.reply ?? null);

  return <section aria-label={`Run ${key}`} className="mx-4 mb-4 flex flex-col gap-3 rounded-2xl border p-4" style={panelStyle} data-slot="control-tower-run">
    <RunHeader run={run} runKey={key} stage={stage} worker={worker} stageMinutes={stageMinutes} roleVersions={roleVersions} onClose={onClose} />

    <div className="flex flex-col gap-2">
      <h3 className="text-[12px] font-semibold" style={tone.secondary}>
        Thread{detail.thread ? ` (${threadChannelsText(detail.thread.channels)})` : ""}
      </h3>
      <ThreadMessages messages={thread.messages} employees={employees} empty="No messages yet." />
      {openQuestions.map((question) => <QuestionCard key={question.id} question={question}
        onAnswer={async (answer) => { await runAction(() => client.answerQuestion(question.id, answer)); }} />)}
      {detail.thread ? <MessageBox label={`Message ${worker?.name ?? "the factory"}`} sending={thread.sending} error={thread.error}
        onSend={(body) => thread.send(body)} commands={COMMANDS} onCommand={(name) => void command(name as FactoryCommandName)} /> : null}
      {reply ? <p role="status" className="whitespace-pre-wrap text-[12.5px]" style={tone.secondary}>{reply}</p> : null}
    </div>

    <p className="text-[12.5px]" style={tone.secondary}>
      Tokens {formatTokens(usageTokens(run.usage))} · {costText(run.usage)} · {run.interventions} {run.interventions === 1 ? "intervention" : "interventions"}
    </p>

    <RunActions run={run} worker={worker} onOpenComputer={onOpenComputer} onOpenCard={onOpenCard} onOpenUrl={onOpenUrl} onOpenLinear={onOpenLinear} />
  </section>;
}

function RunHeader({ run, runKey, stage, worker, stageMinutes, roleVersions, onClose }: {
  run: FactoryRun; runKey: string; stage: FactoryStageRun | null; worker: FactoryEmployee | null; stageMinutes: number | null;
  roleVersions: RunDetail["roleVersions"]; onClose(): void;
}) {
  const stageText = stage ? [stage.stageId, worker?.name, stageMinutes !== null ? formatMinutes(stageMinutes) : null].filter(Boolean).join(" · ") : "No stage yet";
  return <>
    <header className="flex flex-wrap items-center gap-2">
      <h2 className="text-[14px] font-semibold" style={tone.primary}>{runKey} · {run.title}</h2>
      <StatusPill semantic={runSemantic(run)}>{run.outcome ? RUN_OUTCOME_LABEL[run.outcome] : RUN_STATUS_LABEL[run.status]}</StatusPill>
      {run.failureCode ? <span className="text-[12px]" style={tone.secondary}>{factoryErrorCopy(run.failureCode)}</span> : null}
      <button type="button" aria-label="Close run" onClick={onClose} className={`ml-auto grid size-7 place-items-center rounded-md hover:bg-[var(--bg-hover)] ${focusRing}`} style={tone.secondary}>
        <X size={14} aria-hidden />
      </button>
    </header>
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]" style={tone.secondary}>
      <span>{stageText}</span>
      <span>{[`${run.factoryId} v${run.factoryVersion}`, ...roleVersions.map((role) => `${role.roleId} v${role.version}`)].join(" · ")}</span>
    </p>
  </>;
}

function RunActions({ run, worker, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear }: Pick<RunPageProps, "onOpenComputer" | "onOpenCard" | "onOpenUrl" | "onOpenLinear"> & {
  run: FactoryRun; worker: FactoryEmployee | null;
}) {
  const prUrl = run.prUrl;
  return <div className="flex flex-wrap gap-2">
    <ActionButton onClick={worker && onOpenComputer ? () => onOpenComputer(worker) : undefined}>Open computer</ActionButton>
    <ActionButton onClick={onOpenCard ? () => onOpenCard(run) : undefined}>Open card</ActionButton>
    {prUrl ? <ActionButton onClick={onOpenUrl ? () => onOpenUrl(prUrl) : undefined} label={`PR #${run.prNumber ?? ""}`}>
      PR #{run.prNumber}<ExternalLink size={12} aria-hidden />
    </ActionButton> : null}
    {run.source === "linear" ? <ActionButton onClick={onOpenLinear ? () => onOpenLinear(run) : undefined} label="Linear">
      Linear<ExternalLink size={12} aria-hidden />
    </ActionButton> : null}
  </div>;
}
