import { useState } from "react";
import { ChevronRight, FileText, GitPullRequest, LayoutList, Target } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { GoalSummary, ProgramSummary } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { GOAL_STATE_STATUS, GOAL_STATE_TONE, programCountPills, sortGoals } from "./board-model.js";
import { FleetDrawer } from "./FleetDrawer.js";
import { FleetStrip } from "./FleetStrip.js";
import { GoalDrawer } from "./GoalDrawer.js";
import { MoveDialog } from "./MoveDialog.js";

type Drawer = { kind: "goal"; goalId: string } | { kind: "fleet" } | null;

function GoalRow({ goal, onOpen }: { goal: GoalSummary; onOpen: () => void }) {
  const tone = goal.state === "stalled" ? "stalled" : undefined;
  return (
    <tr data-tone={tone} data-testid="board-row">
      <td>
        <button type="button" className="sx-choice sx-list-row" style={{ background: "none", border: 0, padding: 0 }} onClick={onOpen}>
          <Status status={GOAL_STATE_STATUS[goal.state]} stale={goal.stamp.stale} />
          <span className="sx-card-title">{goal.title}</span>
        </button>
        <div className="sx-meta">{goal.subtitle}</div>
      </td>
      <td className="sx-meta"><FileText aria-hidden size={12} /> {goal.specPath ? "spec" : "—"}</td>
      <td>
        <span className="sx-meter" data-level={goal.state === "failed" ? "failed" : goal.state === "stalled" ? "stalled" : undefined}>
          <span style={{ width: `${goal.layersPlanned === 0 ? 0 : (goal.layersDone / goal.layersPlanned) * 100}%` }} />
        </span>
        <div className="sx-meta">{goal.layersDone} of {goal.layersPlanned} layers</div>
      </td>
      <td className="sx-meta"><GitPullRequest aria-hidden size={12} /> {goal.prLine ?? "—"}</td>
      <td className="sx-meta">{goal.findingsLine ?? "0 open"}</td>
      <td><Pill tone={goal.qa === "pass" ? "done" : goal.qa === "fail" ? "failed" : "neutral"}>{goal.qa === "not_reported" ? "QA —" : `QA ${goal.qa}`}</Pill></td>
      <td className="sx-meta">{goal.lastActivity}</td>
      <td>{goal.needsYouCount > 0 ? <Pill tone="needs-you">{goal.needsYouCount} needs you</Pill> : <ChevronRight aria-hidden size={14} />}</td>
    </tr>
  );
}

function ProgramHeader({ program }: { program: ProgramSummary }) {
  return (
    <div className="sx-list-row">
      <Target aria-hidden size={16} />
      <h2 className="sx-section-title">{program.name}</h2>
      <span className="sx-meta">{program.goalCount} goals · {program.agentCount} agents on {program.computerCount} computers</span>
      <span className="sx-spacer" />
      {programCountPills(program).map((pill) => <Pill key={pill.state} tone={GOAL_STATE_TONE[pill.state]}>{pill.text}</Pill>)}
      {program.githubConnected ? null : <Button tone="studio" variant="secondary" size="sm" disabled>Connect GitHub</Button>}
    </div>
  );
}

export interface MissionBoardProps {
  client: AgentsMissionClient;
  onOpenAgent: (lineageId: string) => void;
}

/** Agents › Board (Figma 85.1, 85.12, 85.13): fleet strip, program header and goal rows, worst first. */
export function MissionBoard({ client, onOpenAgent }: MissionBoardProps) {
  const board = useSectionResource((signal) => client.goals.list({}, { signal }), "board");
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "fleet-strip");
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [moving, setMoving] = useState<string | null>(null);

  let body;
  if (!board.data) body = board.status === "error" ? <SectionError title="Board unavailable" onRetry={board.reload} /> : <SectionLoading slow={board.slow} label="Loading board" />;
  else if (!board.data.program || board.data.goals.length === 0) {
    body = <EmptyState icon={LayoutList} title="No goals yet" description="Group agents into a program to track goals" actions={<Button tone="studio" size="sm" disabled>Add a goal</Button>} />;
  } else {
    body = (
      <>
        <ProgramHeader program={board.data.program} />
        <table className="sx-table" aria-label="Goals">
          <thead><tr><th>Goal</th><th>Spec</th><th>Layers</th><th>PR stack · review · CI</th><th>Findings</th><th>Visual QA</th><th>Last activity</th><th><span className="sr-only">Open</span></th></tr></thead>
          <tbody>{sortGoals(board.data.goals).map((goal) => <GoalRow key={goal.id} goal={goal} onOpen={() => setDrawer({ kind: "goal", goalId: goal.id })} />)}</tbody>
        </table>
      </>
    );
  }

  const aside = drawer?.kind === "goal"
    ? <GoalDrawer client={client} goalId={drawer.goalId} onOpenAgent={onOpenAgent} onMove={setMoving} />
    : drawer?.kind === "fleet" ? <FleetDrawer client={client} /> : undefined;

  return (
    <SectionPage icon={LayoutList} title="Board" subtitle={board.data?.program ? `${board.data.program.goalCount} goals` : undefined}
      info="Goals update from GitHub and from what agents report. Unknown values show —." testId="mission-board" aside={aside}>
      {fleet.data && (fleet.data.computers.length > 0 || fleet.data.accounts.length > 0) ? <FleetStrip fleet={fleet.data} onOpen={() => setDrawer({ kind: "fleet" })} /> : null}
      {board.status === "error" && board.data ? <SectionStaleBanner text="Board unavailable · showing cached rows" onRetry={board.reload} /> : null}
      {body}
      <MoveDialog client={client} nodeId={moving} onClose={() => setMoving(null)} onMoved={() => { setMoving(null); board.reload(); }} />
    </SectionPage>
  );
}
