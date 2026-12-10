import { ChevronRight, FileText, Plus, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { AgentMark, Button, EmptyState, Icon, InfoTip, Pill, SwarmIcon } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { useComputers } from "@/platform/use-computers";
import { useRunCommand } from "@/shell/commands";
import { approveAndStart, useGoals, useGoalsFeed, type GoalEntry } from "./data";
import { awaitingApproval, budgetLabel, goalPill, hoursLabel, planRows, specName, totalAgents } from "./model";
import { openGoalTab } from "./open";

/**
 * The Matrix orchestrator's lane (Figma 94.1 `3526:260312` / `3534:263956`): plans wait here for
 * approval (layers of agents, computers, budget, hard denies); Approve and start places the agents.
 * Real data: the main computer's Board goals (`agents.goals.list/get`) and `agents.spawn`.
 */
export function OrchestratorSurface(_props: SurfaceProps) {
  useGoalsFeed();
  const goals = useGoals((state) => state.goals);
  const status = useGoals((state) => state.status);
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const waiting = useMemo(() => awaitingApproval(goals).filter((entry) => !hidden.includes(entry.summary.id)), [goals, hidden]);
  const driven = useMemo(() => goals.filter((entry) => entry.detail?.plan && entry.started), [goals]);
  const runNamed = useRunCommand();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border-default px-4">
        <AgentMark agent="pi" size={16} />
        <span className="type-body-strong text-text-primary">Matrix orchestrator</span>
        <span className="type-mono text-text-muted">Pi · Matrix AI · own lane</span>
        <InfoTip label="About the orchestrator">It plans goals from a request or a spec, starts agents only after you approve, and acts through the same Board and Activity you see.</InfoTip>
        <span className="flex-1" />
        {waiting.length ? <Pill tone="needs-you">Waiting for you</Pill> : driven.length ? <Pill tone="info">{`${driven.length} running`}</Pill> : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* 94.1: a 720px chat column with 640px cards on its left edge. */}
        <div className="mx-auto flex w-[720px] max-w-[calc(100%-48px)] flex-col gap-4 pt-8 pb-16 [&>*]:max-w-[640px]">
          {waiting.length ? <p className="type-chat m-0 text-text-primary">{waiting.length === 1 ? "Here is a plan. Nothing starts until you approve." : `${waiting.length} plans. Nothing starts until you approve.`}</p> : null}
          {waiting.map((entry) => <PlanCard key={entry.summary.id} entry={entry} onHide={() => setHidden((ids) => [...ids, entry.summary.id])} onEdit={() => runNamed("agents.board")} />)}
          {status !== "ready" && !goals.length ? (
            <EmptyState className="mt-16 self-center" icon={SwarmIcon} title={status === "error" ? "Couldn't read your goals" : "Reading your goals"} description={status === "error" ? "Your main computer didn't answer. This retries on its own." : "Plans show here for approval."} />
          ) : null}
          {status === "ready" && !waiting.length ? (
            <EmptyState
              className="mt-10 self-center"
              icon={SwarmIcon}
              title="No plan waiting"
              description="Turn a request or a spec into a goal. Its plan shows here first."
              actions={<Button variant="outline" icon={Plus} onClick={() => runNamed("agents.goal.new")}>New goal</Button>}
            />
          ) : null}
          {driven.length ? (
            <section aria-label="Planned goals" className="mt-6 flex flex-col gap-2">
              <span className="type-overline text-text-faint">Planned goals</span>
              <div className="overflow-hidden rounded-[12px] border border-border-default [&>*:last-child]:border-b-0">
                {driven.map((entry) => <DrivenRow key={entry.summary.id} entry={entry} />)}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function PlanCard({ entry, onHide, onEdit }: { entry: GoalEntry; onHide(): void; onEdit(): void }) {
  const client = useClient();
  const { computers } = useComputers();
  const starting = useGoals((state) => state.starting.includes(entry.summary.id));
  const plan = entry.detail!.plan!;
  const nameOf = (id: string) => computers.find((computer) => computer.slot === id)?.label ?? (id === "primary" ? "Main computer" : id === "this-mac" ? "This Mac" : id);
  const rows = planRows(plan, nameOf);
  const spec = specName(plan.specPath ?? entry.summary.specPath);
  const total = totalAgents(plan);
  return (
    <article aria-label={`Plan · ${entry.summary.title}`} className="flex flex-col gap-3 rounded-[12px] border border-border-default bg-surface-base p-4">
      <header className="flex items-center gap-2">
        <SwarmIcon size={16} className="shrink-0 text-text-primary" />
        <h2 className="type-heading m-0 min-w-0 flex-1 truncate text-text-primary">{`Plan · ${entry.summary.title}`}</h2>
        {spec ? <span className="type-mono inline-flex items-center gap-1 rounded-md border border-border-default px-1.5 py-0.5 text-text-muted"><Icon icon={FileText} size={12} />{spec}</span> : null}
        <Pill tone="needs-you">Needs approval</Pill>
      </header>
      <ol className="m-0 flex list-none flex-col overflow-hidden rounded-[10px] border border-border-default p-0">
        {rows.map((row) => (
          <li key={row.harness} className="flex h-[38px] items-center gap-3 border-b border-border-default px-3 last:border-b-0">
            <span className="type-small w-3 shrink-0 text-text-faint">{row.index}</span>
            <span className="type-body min-w-0 flex-1 truncate text-text-primary">{`${row.label} agents`}</span>
            <AgentMark agent={row.harness} size={16} />
            <span className="type-small w-6 shrink-0 text-text-muted">{`× ${row.count}`}</span>
            <span className="type-small w-[200px] shrink-0 truncate text-text-muted">{row.computers.join(", ")}</span>
          </li>
        ))}
      </ol>
      <dl className="m-0 flex gap-4">
        <Metric label="Budget" value={budgetLabel(plan.stopAt.budgetMinor)} />
        <Metric label="At once" value={`≤ ${total} agents`} />
        <Metric label="Time" value={hoursLabel(plan.stopAt.maxHours)} />
      </dl>
      <div className="flex items-center gap-2 rounded-md bg-surface-sunken px-3 py-2">
        <Icon icon={ShieldCheck} size={14} className="shrink-0 text-text-muted" />
        <span className="type-small min-w-0 flex-1 text-text-muted">Always asks you first: merge, push to main, deploy, spending.</span>
        <InfoTip label="Hard denies">Agents in this goal can't merge, push to main, deploy or spend money. Those reach you in Activity, whatever the plan says.</InfoTip>
      </div>
      <footer className="flex items-center gap-2">
        <Button variant="primary" loading={starting} disabled={starting} onClick={() => void approveAndStart(client, entry)}>Approve and start</Button>
        <Button variant="outline" onClick={onEdit}>Edit plan</Button>
        <Button variant="ghost" onClick={onHide}>Not now</Button>
      </footer>
    </article>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="type-caption text-text-muted">{label}</dt>
      <dd className="type-body-medium m-0 text-text-primary">{value}</dd>
    </div>
  );
}

function DrivenRow({ entry }: { entry: GoalEntry }) {
  const pill = entry.detail ? goalPill(entry.detail) : null;
  return (
    <button type="button" onClick={() => openGoalTab(entry.summary.id, entry.summary.title)} className="flex h-11 w-full items-center gap-3 border-b border-border-default px-3 text-left hover:bg-surface-hover">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{entry.summary.title}</span>
        <span className="type-caption truncate text-text-muted">{entry.summary.lastActivity || entry.programName}</span>
      </span>
      {pill ? <Pill tone={pill.tone}>{pill.label}</Pill> : null}
      <Icon icon={ChevronRight} size={14} className="text-text-faint" />
    </button>
  );
}
