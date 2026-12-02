"use client";

import { useState } from "react";
import { ExternalLink, MessageSquare, Monitor } from "lucide-react";
import type { FactoryCommandName, FactoryEmployee, FactoryRun, FactoryStageRun } from "@matrix-os/contracts/factory/client";
import { factoryErrorCopy } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient, RunDetail } from "./client.js";
import {
  COST_BASIS_LABEL, RUN_OUTCOME_LABEL, RUN_STATUS_LABEL, formatTokens, formatUsd, runSemantic, threadChannelsText, usageTokens,
} from "./model.js";
import { ActionButton, PanelClose, Skeleton, StatusPill } from "./primitives.js";
import { StageTimeline } from "./StageTimeline.js";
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

/** One run, in the side panel: stages, open questions, the thread and message box, cost with its basis, and links out. */
export function RunPage({ client, runId, employees, nowMs, onClose, runAction, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear }: RunPageProps) {
  const { detail, phase, error } = useRunDetail(client, runId);
  if (phase === "loading" && !detail) {
    return <div className="ct-panel__body" role="status" aria-label="Loading the run">
      <Skeleton width="60%" height={24} /><Skeleton height={140} radius={14} /><Skeleton height={200} radius={14} />
    </div>;
  }
  if (!detail) {
    return <>
      <div className="ct-panel__head"><span style={{ flex: 1 }} /><PanelClose label="Close run" onClose={onClose} /></div>
      <p role="alert" className="ct-alert">{error ?? factoryErrorCopy("internal_error")}</p>
    </>;
  }
  return <RunDetailView detail={detail} client={client} employees={employees} nowMs={nowMs} onClose={onClose} runAction={runAction}
    onOpenComputer={onOpenComputer} onOpenCard={onOpenCard} onOpenUrl={onOpenUrl} onOpenLinear={onOpenLinear} />;
}

function RunDetailView({ detail, client, employees, nowMs, onClose, runAction, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear }: Omit<RunPageProps, "runId"> & { detail: RunDetail }) {
  const thread = useThread(client, detail.thread ? { threadId: detail.thread.id } : null);
  const { run, stages, questions, roleVersions } = detail;
  const stage = activeStage(stages);
  const worker = stage?.employeeId ? employees.find((employee) => employee.id === stage.employeeId) ?? null : null;
  const openQuestions = questions.filter((question) => question.status === "open");
  const key = run.taskKey ?? run.title.slice(0, 24);
  // A command's reply (/status) is returned, not written to the thread.
  const [reply, setReply] = useState<string | null>(null);
  const command = async (name: FactoryCommandName) => setReply((await runAction(() => client.runCommand(run.id, name)))?.reply ?? null);

  return <section aria-label={`Run ${key}`} data-slot="control-tower-run" style={{ display: "contents" }}>
    <RunHeader run={run} runKey={key} roleVersions={roleVersions} onClose={onClose} />

    <div className="ct-panel__body">
      {openQuestions.map((question) => <QuestionCard key={question.id} question={question}
        onAnswer={async (answer) => { await runAction(() => client.answerQuestion(question.id, answer)); }} />)}

      <div className="ct-facts">
        <div className="ct-fact">
          <span className="ct-fact__value">{run.usage.costBasis === "unknown" ? "Unknown" : formatUsd(run.usage.costUsd)}</span>
          <span className="ct-fact__label">{run.usage.costBasis === "unknown" ? "Cost" : `Cost, ${COST_BASIS_LABEL[run.usage.costBasis]}`}</span>
        </div>
        <div className="ct-fact"><span className="ct-fact__value">{formatTokens(usageTokens(run.usage))}</span><span className="ct-fact__label">Tokens</span></div>
        <div className="ct-fact"><span className="ct-fact__value">{run.interventions}</span>
          <span className="ct-fact__label">{run.interventions === 1 ? "Intervention" : "Interventions"}</span></div>
      </div>

      <div className="ct-section">
        <h3 className="ct-section__label">Stages</h3>
        <StageTimeline run={run} stages={stages} employees={employees} nowMs={nowMs} />
      </div>

      <div className="ct-section">
        <h3 className="ct-section__label">Thread{detail.thread ? ` (${threadChannelsText(detail.thread.channels)})` : ""}</h3>
        <ThreadMessages messages={thread.messages} employees={employees} empty="No messages yet. Anything you write here reaches the employee working the run." />
        {detail.thread ? <MessageBox label={`Message ${worker?.name ?? "the factory"}`} sending={thread.sending} error={thread.error}
          onSend={(body) => thread.send(body)} commands={COMMANDS} onCommand={(name) => void command(name as FactoryCommandName)} /> : null}
        {reply ? <p role="status" className="ct-muted" style={{ whiteSpace: "pre-wrap", fontSize: 12.5 }}>{reply}</p> : null}
      </div>
    </div>

    <RunLinks run={run} worker={worker} onOpenComputer={onOpenComputer} onOpenCard={onOpenCard} onOpenUrl={onOpenUrl} onOpenLinear={onOpenLinear} />
  </section>;
}

function RunHeader({ run, runKey: key, roleVersions, onClose }: { run: FactoryRun; runKey: string; roleVersions: RunDetail["roleVersions"]; onClose(): void }) {
  return <header className="ct-panel__head">
      <span className="ct-section" style={{ gap: 6, flex: 1, minWidth: 0 }}>
        <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span className="ct-mono ct-quiet">{key}</span>
          <StatusPill semantic={runSemantic(run)}>{run.outcome ? RUN_OUTCOME_LABEL[run.outcome] : RUN_STATUS_LABEL[run.status]}</StatusPill>
        </span>
        <h2 className="ct-panel__title">{run.title}</h2>
        <span className="ct-muted" style={{ fontSize: 12 }}>
          {[`${run.factoryId} v${run.factoryVersion}`, ...roleVersions.map((role) => `${role.roleId} v${role.version}`)].join(", ")}
        </span>
        {run.failureCode ? <span className="ct-error">{factoryErrorCopy(run.failureCode)}</span> : null}
      </span>
      <PanelClose label="Close run" onClose={onClose} />
    </header>;
}

function RunLinks({ run, worker, onOpenComputer, onOpenCard, onOpenUrl, onOpenLinear }: Pick<RunPageProps, "onOpenComputer" | "onOpenCard" | "onOpenUrl" | "onOpenLinear"> & {
  run: FactoryRun; worker: FactoryEmployee | null;
}) {
  const prUrl = run.prUrl;
  return <footer className="ct-panel__foot">
      <ActionButton onClick={worker && onOpenComputer ? () => onOpenComputer(worker) : undefined}><Monitor size={14} aria-hidden />Open computer</ActionButton>
      <ActionButton onClick={onOpenCard ? () => onOpenCard(run) : undefined}><MessageSquare size={14} aria-hidden />Open card</ActionButton>
      {prUrl ? <ActionButton onClick={onOpenUrl ? () => onOpenUrl(prUrl) : undefined} label={`PR #${run.prNumber ?? ""}`}>
        PR #{run.prNumber}<ExternalLink size={12} aria-hidden />
      </ActionButton> : null}
      {run.source === "linear" ? <ActionButton onClick={onOpenLinear ? () => onOpenLinear(run) : undefined} label="Linear">
        Linear<ExternalLink size={12} aria-hidden />
      </ActionButton> : null}
    </footer>;
}
