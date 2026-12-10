import type { FleetAccount, GoalSummary } from "@matrix-os/contracts/agents-mission";
import { ChevronRight, FileText, GitPullRequestArrow, Plus, Server } from "lucide-react";
import { useState } from "react";
import { hasCommand, useRunCommand } from "@/shell/commands";
import { AgentMark, Button, cx, Dot, EmptyState, Icon, InfoTip, Pill, Select, StatusGlyph, SwarmIcon } from "@matrix-os/studio-ui";
import { ago } from "./running-model";
import { boardFooter, GOAL_STATUS, layerBar, programLine, programPills } from "./board-model";
import { useBoard, type FleetTile } from "./board-data";
import type { AgentsActivity } from "./data";
import { GoalDrawer } from "./GoalDrawer";
import { NewGoalDialog } from "./NewGoalDialog";
import { useAgentsView } from "./store";

const BAR_TONE = { failed: "bg-status-failed", "needs-you": "bg-status-needs-you", working: "bg-status-info", done: "bg-status-done" } as const;
const LEVEL_TONE = { ok: "bg-status-done", warn: "bg-status-needs-you", critical: "bg-status-failed", out: "bg-status-failed" } as const;
const FLEET_DOT = { ok: "done", busy: "working", saturated: "needs-you", offline: "idle" } as const;

/** Agents › Board, mission control (85.1 `3315:280850`, Dark 85.12 `3324:218764`, opened goal 85.2). */
export function BoardTab({ activity, computer }: { activity: AgentsActivity; computer: string }) {
  const [programId, setProgramId] = useState<string | null>(null);
  const board = useBoard(programId);
  const [openGoal, setOpenGoal] = useState<string | null>(null);
  const newGoal = useAgentsView((state) => state.newGoal);
  const setNewGoal = useAgentsView((state) => state.setNewGoal);
  const fleet = board.fleet.filter((tile) => computer === "all" || tile.slot === computer);
  const program = board.program;

  return (
    <div className="-mx-7 flex min-h-0 flex-1 flex-col overflow-y-auto px-7 pt-4 pb-10">
      <FleetStrip fleet={fleet} accounts={board.accounts} />
      {program || board.goals.length ? (
        <>
          <div className="mt-4 flex h-8 shrink-0 items-center gap-2">
            <Icon icon={SwarmIcon} size={16} className="text-text-muted" />
            <h2 className="type-heading m-0 text-text-primary">{program?.name ?? "Goals"}</h2>
            {program ? <span className="type-body truncate text-text-faint">{programLine(program, board.goals)}</span> : null}
            <span className="min-w-0 flex-1" />
            {programPills(program).map((pill) => <Pill key={pill.label} tone={pill.tone}>{pill.label}</Pill>)}
            {board.programs.length > 0 && program ? (
              <Select label="Program" value={program?.id ?? ""} onChange={(id) => setProgramId(id)} options={board.programs.map((p) => ({ value: p.id, label: p.name }))} />
            ) : null}
            <Button variant="outline" icon={Plus} onClick={() => setNewGoal(true)}>New goal</Button>
          </div>
          <GoalTable goals={board.goals} selected={openGoal} onOpen={setOpenGoal} footer={boardFooter(board.goals.length, program, board.observedAt ? ago(board.observedAt, new Date()) : null)} />
        </>
      ) : board.status === "loading" ? <div className="flex-1" /> : (
        <div className="flex min-h-0 flex-1 items-center justify-center pb-16">
          <EmptyState icon={SwarmIcon} title={board.status === "error" ? "The Board isn't reachable" : "No goals yet"}
            description={board.status === "error" ? "Your Main computer didn't answer." : "A goal runs a swarm of agents across your computers."}
            actions={board.status === "error"
              ? <Button variant="outline" onClick={() => void board.reload()}>Try again</Button>
              : <Button variant="primary" icon={Plus} onClick={() => setNewGoal(true)}>New goal</Button>} />
        </div>
      )}
      {openGoal ? <GoalDrawer goalId={openGoal} activity={activity} fleet={board.fleet} onClose={() => setOpenGoal(null)} /> : null}
      <NewGoalDialog open={newGoal} programId={program?.id ?? null} fleet={board.fleet} onClose={() => setNewGoal(false)}
        onCreated={(goal) => { setNewGoal(false); void board.reload(); setOpenGoal(goal.id); }} />
    </div>
  );
}

function FleetStrip({ fleet, accounts }: { fleet: readonly FleetTile[]; accounts: readonly FleetAccount[] }) {
  const runNamed = useRunCommand();
  if (!fleet.length && !accounts.length) return null;
  return (
    <div role="group" aria-label="Fleet" className="flex shrink-0 items-center gap-1.5 overflow-x-auto rounded-xl bg-surface-sunken px-3 py-2">
      {fleet.map((tile) => (
        <div key={tile.slot} className={cx("flex h-12 w-[172px] shrink-0 items-center gap-3 rounded-lg border bg-surface-base px-3",
          tile.state === "saturated" ? "border-status-needs-you" : "border-border-default")}>
          <Icon icon={Server} size={16} className="text-text-muted" />
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-2">
              {tile.state === "busy" ? <StatusGlyph status="working" size={12} /> : <Dot tone={FLEET_DOT[tile.state]} ring={tile.state === "offline"} />}
              <span className={cx("type-small-medium truncate", tile.state === "offline" ? "text-text-muted" : "text-text-primary")}>{tile.name}</span>
            </span>
            <span className={cx("type-caption truncate", tile.state === "saturated" ? "text-tint-text-needs-you" : "text-text-muted")}>{tile.line}</span>
          </span>
          {tile.queued ? <Pill tone="needs-you" className="ml-auto">{tile.queued} queued</Pill> : null}
        </div>
      ))}
      {fleet.length && accounts.length ? <span aria-hidden className="mx-1 h-8 w-px shrink-0 bg-border-default" /> : null}
      {accounts.map((account) => (
        <div key={account.accountId} className="flex h-[38px] shrink-0 items-center gap-2 rounded-lg border border-border-default bg-surface-base px-3" title={account.runOutEstimate ?? undefined}>
          <AgentMark agent={account.harness} size={20} />
          <span className="type-small-medium text-text-primary">{account.label}</span>
          <span className="relative h-1 w-10 overflow-hidden rounded-full bg-action-secondary">
            <span className={cx("absolute inset-y-0 left-0 rounded-full", LEVEL_TONE[account.level])} style={{ width: `${account.fiveHourPct ?? 0}%` }} />
          </span>
          <span className="type-caption w-8 text-right text-text-muted">{account.fiveHourPct === null ? "—" : `${Math.round(account.fiveHourPct)}%`}</span>
        </div>
      ))}
      {/* 85.1 "Open fleet": each computer's load and queue live on the Computers page. */}
      {hasCommand("computers.manage") ? (
        <>
          <span className="min-w-4 flex-1" />
          <Button size="sm" variant="ghost" onClick={() => runNamed("computers.manage")}>Open fleet</Button>
        </>
      ) : null}
    </div>
  );
}

const COLUMNS = "grid grid-cols-[minmax(200px,250px)_96px_150px_minmax(200px,250px)_130px_minmax(200px,1fr)_24px] items-center gap-4";

function GoalTable({ goals, selected, onOpen, footer }: { goals: readonly GoalSummary[]; selected: string | null; onOpen(id: string): void; footer: string }) {
  return (
    <div role="table" aria-label="Goals" className="mt-[15px] shrink-0 overflow-hidden rounded-lg border border-border-default bg-surface-base">
      <div role="row" className={cx(COLUMNS, "type-caption h-[30px] border-b border-border-default px-4 text-text-faint")}>
        <span role="columnheader">Goal</span><span role="columnheader">Spec</span><span role="columnheader">Layers</span>
        <span role="columnheader">PR stack · review · CI</span><span role="columnheader">Findings</span><span role="columnheader">Visual QA · Last activity</span><span />
      </div>
      {goals.map((goal) => {
        const bar = layerBar(goal);
        const stalled = goal.state === "stalled";
        return (
          <button key={goal.id} type="button" role="row" onClick={() => onOpen(goal.id)} aria-current={selected === goal.id || undefined}
            className={cx(COLUMNS, "h-[60px] w-full border-b border-border-default px-4 text-left last:border-b-0",
              stalled ? "bg-tint-needs-you" : selected === goal.id ? "bg-sidebar-selected" : "hover:bg-surface-hover")}>
            <span role="cell" className="flex min-w-0 items-start gap-2">
              <StatusGlyph status={GOAL_STATUS[goal.state]} className="mt-[3px]" />
              <span className="flex min-w-0 flex-col">
                <span className="type-body-medium truncate text-text-primary">{goal.title}</span>
                <span className="type-small truncate text-text-muted">{goal.subtitle || `${goal.agentCount} agents`}</span>
              </span>
            </span>
            <span role="cell" className="type-small flex items-center gap-1.5 whitespace-nowrap text-text-muted">
              <Icon icon={FileText} size={14} />{goal.specState === "ok" ? "spec ✓" : goal.specState === "changed" ? "spec · change" : "—"}
            </span>
            <span role="cell" className="flex flex-col gap-1.5">
              <span className="relative h-1 w-[130px] overflow-hidden rounded-full bg-action-secondary">
                <span className={cx("absolute inset-y-0 left-0 rounded-full", BAR_TONE[bar.tone])} style={{ width: `${Math.max(bar.pct, goal.layersPlanned ? 4 : 0)}%` }} />
              </span>
              <span className="type-small text-text-muted">{goal.layersPlanned ? `${goal.layersDone} of ${goal.layersPlanned} layers` : "No layers yet"}</span>
            </span>
            <span role="cell" className="type-small flex min-w-0 items-center gap-1.5 text-text-primary">
              <Icon icon={GitPullRequestArrow} size={14} className="shrink-0 text-text-muted" /><span className="truncate">{goal.prLine ?? "—"}</span>
            </span>
            <span role="cell" className={cx("type-small", /P[01]/.test(goal.findingsLine ?? "") && goal.state === "failed" ? "text-tint-text-failed" : "text-text-primary")}>{goal.findingsLine ?? "—"}</span>
            <span role="cell" className="flex min-w-0 items-center gap-2">
              <Pill tone={goal.qa === "pass" ? "done" : goal.qa === "fail" ? "failed" : "neutral"}>{goal.qa === "pass" ? "QA pass" : goal.qa === "fail" ? "QA fail" : "QA —"}</Pill>
              <span className={cx("type-small truncate", stalled || goal.state === "failed" ? "text-tint-text-failed" : "text-text-primary")}>{goal.lastActivity}</span>
              {goal.needsYouCount ? <Pill tone="needs-you" className="ml-auto">{goal.needsYouCount} needs you</Pill> : null}
            </span>
            <Icon icon={ChevronRight} size={14} className="text-text-muted" />
          </button>
        );
      })}
      <div className="type-small flex h-9 items-center gap-1.5 px-4 text-text-muted">
        {footer}
        <InfoTip label="About the Board">Goals, layers and PRs come from GitHub and your agents. Rows refresh every 20 seconds.</InfoTip>
      </div>
    </div>
  );
}
