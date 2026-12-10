import { useState } from "react";
import { ChevronRight, FileText, GitPullRequest, MessageSquare, Network, Plus, Terminal, WifiOff } from "lucide-react";
import type { GoalSummary, GoalsListResponse, ProgramSummary } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { ago, BOARD_VISIBLE_ROWS, counted, GOAL_STATE_STATUS, GOAL_STATE_TONE, hiddenGoalsLine, programCountPills, sortGoals } from "./board-model.js";

const SPEC_TEXT = { ok: "spec ✓", changed: "spec · change", missing: "—" } as const;

const ALERT_STATES: ReadonlySet<GoalSummary["state"]> = new Set(["stalled", "failed"]);
const QA_TONE = { pass: "done", fail: "failed", not_reported: "neutral" } as const;
const QA_TEXT = { pass: "QA pass", fail: "QA fail", not_reported: "QA —" } as const;

function LayersCell({ goal }: { goal: GoalSummary }) {
  if (goal.layersPlanned === 0) return <span className="sx-meta">Not planned yet</span>;
  const ratio = goal.layersPlanned === 0 ? 0 : (goal.layersDone / goal.layersPlanned) * 100;
  return (
    <div className="mc-layers">
      <span className="sx-meter" data-level={ALERT_STATES.has(goal.state) ? goal.state : undefined}><span style={{ width: `${ratio}%` }} /></span>
      <span className="sx-meta">{goal.layersDone} of {goal.layersPlanned} layers</span>
    </div>
  );
}

function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** 85.13: one banner above the table while any goal's GitHub data is stale; Retry reloads the Board. */
function StaleBanner({ goals, onRetry }: { goals: readonly GoalSummary[]; onRetry?: () => void }) {
  const stale = goals.filter((goal) => goal.stamp.stale);
  if (stale.length === 0) return null;
  const oldest = stale.reduce((min, goal) => (goal.stamp.observedAt < min ? goal.stamp.observedAt : min), stale[0]!.stamp.observedAt);
  return (
    <div className="mc-stale-banner" role="status" aria-label="GitHub data is stale">
      <WifiOff aria-hidden size={14} />
      <span>GitHub stale ({clockTime(oldest)})</span>
      <InfoTip label="PR, review and CI values are shown as of that time and never as passing until GitHub answers again." />
      <span className="sx-spacer" />
      {onRetry ? <Button tone="studio" variant="ghost" size="sm" onClick={onRetry}>Retry</Button> : null}
    </div>
  );
}

function GoalRow({ goal, onOpen, now }: { goal: GoalSummary; onOpen: () => void; now: Date }) {
  const tone = ALERT_STATES.has(goal.state) ? goal.state : undefined;
  const stale = goal.stamp.stale;
  return (
    // Figma 85.1: the whole row opens the goal (chevron rows); the title button keeps it reachable by keyboard.
    <tr data-tone={tone} data-testid="board-row" className="mc-board-row" data-mc-sheet-toggle="" onClick={(event) => { if (!(event.target as HTMLElement).closest("button")) onOpen(); }}>
      <td>
        <button type="button" className="mc-goal-button" data-mc-sheet-toggle="" onClick={onOpen}>
          <Status status={GOAL_STATE_STATUS[goal.state]} stale={stale} />
          <span className="mc-truncate">{goal.title}</span>
        </button>
        <div className="sx-meta mc-truncate mc-goal-sub">{goal.subtitle}</div>
      </td>
      <td><span className="mc-inline sx-meta mc-spec-cell" title={goal.specPath ?? SPEC_TEXT[goal.specState]}><FileText aria-hidden /><span className="mc-truncate">{SPEC_TEXT[goal.specState]}</span></span></td>
      <td><LayersCell goal={goal} /></td>
      {/* Figma 85.13: stale GitHub data is one muted line with its time, never a passing CI. */}
      <td className={stale ? "mc-stale-cell" : undefined} title={stale ? `GitHub · ${ago(goal.stamp.observedAt, now)}` : undefined}>
        <span className="mc-inline mc-spec-cell" title={stale ? undefined : goal.prLine ?? undefined}><GitPullRequest aria-hidden /><span className="mc-truncate">{goal.prLine ?? "—"}{stale ? ` · as of ${clockTime(goal.stamp.observedAt)}` : ""}</span></span>
      </td>
      <td className={goal.state === "failed" && goal.findingsLine ? "mc-alert-text" : undefined}>{goal.findingsLine ?? "0 open"}</td>
      <td><Pill tone={QA_TONE[goal.qa]}>{QA_TEXT[goal.qa]}</Pill></td>
      <td className="mc-last">
        <span className="mc-last-line">
          <span className="mc-truncate">{goal.lastActivity}</span>
          {goal.needsYouCount > 0 ? <Pill tone="needs-you">{goal.needsYouCount} needs you</Pill> : null}
        </span>
      </td>
      <td aria-hidden className="mc-chevron"><ChevronRight size={16} /></td>
    </tr>
  );
}

function ProgramHeader({ program, programs, onProgram, onNewGoal }: { program: ProgramSummary; programs: readonly ProgramSummary[]; onProgram: (id: string) => void; onNewGoal?: () => void }) {
  return (
    <div className="mc-program">
      <Network aria-hidden size={16} strokeWidth={1.75} />
      <h2 className="mc-program-name">{program.name}</h2>
      <span className="sx-meta">space · {counted(program.goalCount, "goal")} · {counted(program.agentCount, "agent")} on {counted(program.computerCount, "computer")}</span>
      <span className="sx-spacer" />
      {programCountPills(program).map((pill) => <Pill key={pill.state} tone={GOAL_STATE_TONE[pill.state]}>{pill.text}</Pill>)}
      {programs.length > 0 ? (
        <Select value={program.id} onValueChange={onProgram}>
          <SelectTrigger tone="studio" aria-label="Program"><SelectValue /></SelectTrigger>
          <SelectContent>{programs.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.name}</SelectItem>)}</SelectContent>
        </Select>
      ) : null}
      {onNewGoal ? <Button tone="studio" variant="outline" onClick={onNewGoal}><Plus aria-hidden />New goal</Button> : null}
    </div>
  );
}

export interface MissionBoardProps {
  data: GoalsListResponse;
  onOpenGoal: (goalId: string) => void;
  onProgram: (programId: string) => void;
  /** Opens New goal (93.8); omitted while the host has no create path. */
  onNewGoal?: () => void;
  /** Reloads the Board (the stale banner's Retry). */
  onRetry?: () => void;
  /** Host actions for the empty Board (85.13); each button shows only when its host wires it. */
  onNewChat?: () => void;
  onNewTerminal?: () => void;
  now?: Date;
}

/** 85.13 empty card: names the space, then New chat / New terminal (when the host has them) and Add a goal. */
function EmptyBoard({ program, onNewGoal, onNewChat, onNewTerminal }: { program: ProgramSummary | null; onNewGoal?: () => void; onNewChat?: () => void; onNewTerminal?: () => void }) {
  const title = program ? `"${program.name}" has no goals yet` : "Your Board has no goals yet";
  return (
    <section className="mc-empty-board" aria-label={title}>
      <div className="mc-empty-main">
        <span className="mc-empty-icon" aria-hidden><Terminal size={16} /></span>
        <h3 className="mc-empty-title">{title}</h3>
        <p className="mc-empty-text">{onNewGoal ? "Add a goal and agents plan, split and report back here." : "Goals appear here once this computer can create them."}</p>
        {onNewChat || onNewTerminal ? (
          <div className="sx-row-actions">
            {onNewChat ? <Button tone="studio" size="md" onClick={onNewChat}><MessageSquare aria-hidden />New chat</Button> : null}
            {onNewTerminal ? <Button tone="studio" variant="outline" size="md" onClick={onNewTerminal}><Terminal aria-hidden />New terminal</Button> : null}
          </div>
        ) : null}
      </div>
      {onNewGoal ? <Button tone="studio" variant={onNewChat || onNewTerminal ? "secondary" : "primary"} size="md" onClick={onNewGoal}>Add a goal</Button> : null}
    </section>
  );
}

/** Agents › Board (Figma 85.1, 85.12 dark, 85.13): program header and goal rows, worst first, then a summary footer. */
export function MissionBoard({ data, onOpenGoal, onProgram, onNewGoal, onRetry, onNewChat, onNewTerminal, now = new Date() }: MissionBoardProps) {
  const [expanded, setExpanded] = useState(false);
  if (!data.program || data.goals.length === 0) {
    return (
      <>
        {/* The program picker stays, so an empty program never strands the owner (85.13). */}
        {data.program ? <ProgramHeader program={data.program} programs={data.programs} onProgram={onProgram} onNewGoal={onNewGoal} /> : null}
        <EmptyBoard program={data.program} onNewGoal={onNewGoal} onNewChat={onNewChat} onNewTerminal={onNewTerminal} />
      </>
    );
  }
  const program = data.program;
  const sorted = sortGoals(data.goals);
  const rows = expanded ? sorted : sorted.slice(0, BOARD_VISIBLE_ROWS);
  const hidden = expanded ? null : hiddenGoalsLine(sorted, BOARD_VISIBLE_ROWS);
  const newest = data.goals.reduce((latest, goal) => (goal.stamp.observedAt > latest ? goal.stamp.observedAt : latest), data.goals[0]!.stamp.observedAt);
  return (
    <>
      <ProgramHeader program={program} programs={data.programs} onProgram={onProgram} onNewGoal={onNewGoal} />
      <StaleBanner goals={data.goals} onRetry={onRetry} />
      <div className="mc-table-wrap">
        <table className="sx-table mc-board-table" aria-label="Goals">
          {/* Column widths from Figma 85.1 (Goal 266 · Spec 112 · Layers 166 · PR 266 · Findings 146 · QA 72 · Last activity · chevron). */}
          <colgroup><col style={{ width: "20%" }} /><col style={{ width: "9%" }} /><col style={{ width: "11%" }} /><col style={{ width: "21%" }} /><col style={{ width: "8%" }} /><col style={{ width: "8%" }} /><col /><col style={{ width: "32px" }} /></colgroup>
          <thead>
            <tr>
              <th>Goal</th><th>Spec</th><th>Layers</th>
              <th>{program.githubConnected ? "PR stack · review · CI" : <span className="mc-inline">PR stack · <span className="mc-alert-text">Connect GitHub</span><InfoTip label="Run gh auth login in a terminal on this program's computer." /></span>}</th>
              <th>Findings</th><th>Visual QA</th><th>Last activity</th><th className="mc-chevron"><span>Open</span></th>
            </tr>
          </thead>
          <tbody>{rows.map((goal) => <GoalRow key={goal.id} goal={goal} now={now} onOpen={() => onOpenGoal(goal.id)} />)}</tbody>
        </table>
        <div className="mc-footer-row">
          {hidden ? <Button tone="studio" variant="ghost" size="sm" onClick={() => setExpanded(true)}>{hidden}</Button> : null}
          <span>GitHub {ago(newest, now)}</span>
          <InfoTip label="Goals update from GitHub and from what agents report. Unknown values show —; GitHub data older than 10 minutes is dimmed." />
        </div>
      </div>
    </>
  );
}
