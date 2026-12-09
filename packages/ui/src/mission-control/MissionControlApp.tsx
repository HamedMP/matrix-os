import { useState } from "react";
import { LayoutList } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { CapacityOverview, GoalsListResponse, MissionActivity, Move } from "@matrix-os/contracts/agents-mission";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource, type SectionResource } from "../studio-section/use-section-resource.js";
import { ActivityPanels } from "./ActivityPanels.js";
import { AgentPageView } from "./AgentPageView.js";
import { JobComputerDialog, PlacementPanel, ReclaimPanel } from "./CapacityPanels.js";
import { FleetDrawer } from "./FleetDrawer.js";
import { FleetStrip } from "./FleetStrip.js";
import { GoalDrawer } from "./GoalDrawer.js";
import { MissionBoard } from "./MissionBoard.js";
import { MoveDialog } from "./MoveDialog.js";
import { NewGoalDialog, type NewGoalInput } from "./NewGoalDialog.js";
import { HeavyQueuePanel, MovesSection } from "./RunningPanels.js";

export type MissionTab = "board" | "running" | "activity";
type Drawer = { kind: "goal"; goalId: string } | { kind: "fleet" } | null;
type OpenMove = (nodeIds: string[]) => void;

const TABS: Array<{ id: MissionTab; label: string }> = [{ id: "board", label: "Board" }, { id: "running", label: "Running" }, { id: "activity", label: "Activity" }];
const TERMINAL_MOVES = new Set(["done", "failed", "cancelled"]);

function BoardTab({ board, capacity, now, onProgram, onOpenGoal, onReviewJob, onNewGoal }: {
  board: SectionResource<GoalsListResponse>; capacity: CapacityOverview | null; now: Date;
  onProgram: (id: string) => void; onOpenGoal: (id: string) => void; onReviewJob: (request: { goalId: string; jobLabel: string }) => void; onNewGoal?: () => void;
}) {
  const plan = capacity?.plan ?? null;
  let body;
  if (board.data) body = <MissionBoard data={board.data} now={now} onProgram={onProgram} onOpenGoal={onOpenGoal} onNewGoal={onNewGoal} />;
  else if (board.status === "error") body = <SectionError title="Board unavailable" onRetry={board.reload} />;
  else body = <SectionLoading slow={board.slow} label="Loading board" />;
  return (
    <>
      {board.status === "error" && board.data ? <SectionStaleBanner text="Board unavailable · showing cached rows" onRetry={board.reload} /> : null}
      {plan ? <PlacementPanel plan={plan} onReviewJobComputer={(jobLabel) => onReviewJob({ goalId: plan.goalId, jobLabel })} /> : null}
      {body}
    </>
  );
}

function RunningTab({ client, fleetComputers, queue, moves, now, onMove, onChanged }: {
  client: AgentsMissionClient; fleetComputers: NonNullable<ReturnType<typeof saturatedOf>>; queue: SectionResource<Awaited<ReturnType<AgentsMissionClient["heavyQueue"]["list"]>>>;
  moves: SectionResource<Move[]>; now: Date; onMove: OpenMove; onChanged: () => void;
}) {
  const idle = fleetComputers.length === 0 && moves.data?.length === 0;
  return (
    <>
      {fleetComputers.map((computer) => (
        <HeavyQueuePanel key={computer.computerId} client={client} computer={computer} now={now} onChanged={onChanged}
          items={(queue.data ?? []).filter((item) => item.computerId === computer.computerId)} />
      ))}
      {moves.data ? <MovesSection client={client} moves={moves.data} now={now} onMove={onMove} onChanged={moves.reload} /> : null}
      {idle ? <p className="sx-meta">No moves or queued jobs. Running agents are on the Agents page.</p> : null}
    </>
  );
}

function ActivityTab({ client, capacity, activity, onMove, onOpenRules, onCapacityChanged }: {
  client: AgentsMissionClient; capacity: CapacityOverview | null; activity: SectionResource<MissionActivity>; onMove: OpenMove; onOpenRules?: () => void; onCapacityChanged: () => void;
}) {
  const proposals = capacity?.reclaim.filter((proposal) => proposal.state === "proposed") ?? [];
  let body;
  if (activity.data) body = <ActivityPanels client={client} activity={activity.data} onChanged={activity.reload} onMove={onMove} onOpenRules={onOpenRules} />;
  else if (activity.status === "error") body = <SectionError title="Activity unavailable" onRetry={activity.reload} />;
  else body = <SectionLoading slow={activity.slow} label="Loading activity" />;
  return (
    <>
      {proposals.map((proposal) => <ReclaimPanel key={proposal.id} client={client} proposal={proposal} onChanged={onCapacityChanged} />)}
      {body}
    </>
  );
}

function saturatedOf(fleet: Awaited<ReturnType<AgentsMissionClient["fleet"]["get"]>> | null) {
  return fleet?.computers.filter((computer) => computer.state === "saturated") ?? [];
}

function activeCount(activity: MissionActivity | null): number {
  if (!activity) return 0;
  return activity.approvals.length + activity.needsYou.filter((item) => item.kind !== "maybe_input").length;
}

function Tabs({ tab, counts, onTab }: { tab: MissionTab; counts: Record<MissionTab, number | undefined>; onTab: (tab: MissionTab) => void }) {
  return (
    <div className="mc-tabs" role="tablist" aria-label="Mission control">
      {TABS.map((entry) => (
        <button key={entry.id} type="button" role="tab" className="mc-tab" aria-selected={tab === entry.id} onClick={() => onTab(entry.id)}>
          {entry.label}
          {counts[entry.id] ? <span className="mc-tab-count" data-tone={entry.id === "activity" ? "needs-you" : undefined}>{counts[entry.id]}</span> : null}
        </button>
      ))}
    </div>
  );
}

export interface MissionControlAppProps {
  client: AgentsMissionClient;
  initialAgent?: string | null;
  initialTab?: MissionTab;
  /** Opens Settings › Permission rules (85.9) on hosts that have Settings. */
  onOpenRules?: () => void;
  /** Fixed clock for tests and stories. */
  now?: Date;
}

/**
 * Mission control surface `__mission-control__` (Figma 85.1-85.23): Board, Running (moves, heavy queue) and Activity
 * (approvals, blocked states, memory pressure), plus agent pages opened from any of them.
 * WS-4 follow-up: fold Board, the queue and the new Activity rows into the Agents page tabs (Running · Board · Rabbits · Activity).
 */
/** WS-4's `goals.create` (93.8), when the client carries it; New goal stays hidden until then. */
function goalCreator(client: AgentsMissionClient): ((input: NewGoalInput) => Promise<unknown>) | null {
  const goals = client.goals as AgentsMissionClient["goals"] & { create?: (input: NewGoalInput) => Promise<unknown> };
  return typeof goals.create === "function" ? (input) => goals.create!(input) : null;
}

export function MissionControlApp({ client, initialAgent = null, initialTab = "board", onOpenRules, now }: MissionControlAppProps) {
  const [agent, setAgent] = useState<string | null>(initialAgent);
  const [tab, setTab] = useState<MissionTab>(initialTab);
  const [programId, setProgramId] = useState<string | undefined>(undefined);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [moving, setMoving] = useState<string[] | null>(null);
  const [jobRequest, setJobRequest] = useState<{ goalId: string; jobLabel: string } | null>(null);
  const [newGoal, setNewGoal] = useState(false);
  const createGoal = goalCreator(client);
  const board = useSectionResource((signal) => client.goals.list({ programId }, { signal }), `board:${programId ?? ""}`);
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "fleet-strip");
  const capacity = useSectionResource((signal) => client.capacity.get({ signal }), "capacity");
  const moves = useSectionResource((signal) => client.moves.list({ signal }), "moves");
  const queue = useSectionResource((signal) => client.heavyQueue.list({}, { signal }), "heavy-queue");
  const activity = useSectionResource((signal) => client.activity.get({ signal }), "activity");
  const clock = now ?? new Date();

  const moveDialog = (
    <MoveDialog client={client} nodeIds={moving} onClose={() => setMoving(null)}
      onMoved={() => { setMoving(null); moves.reload(); board.reload(); setTab("running"); }} />
  );
  if (agent) {
    return (
      <>
        <AgentPageView key={agent} client={client} lineageId={agent} onOpenAgent={setAgent} onBack={() => setAgent(null)} onMove={setMoving} />
        {moveDialog}
      </>
    );
  }

  const aside = drawer?.kind === "goal"
    ? <GoalDrawer computers={fleet.data?.computers ?? []} jobs={capacity.data?.jobComputers.filter(job => job.goalId === drawer.goalId)} onReviewJob={setJobRequest} client={client} goalId={drawer.goalId} now={clock} onClose={() => setDrawer(null)} onOpenAgent={setAgent} onMove={setMoving} />
    : drawer?.kind === "fleet" ? <FleetDrawer client={client} now={clock} onClose={() => setDrawer(null)} onMove={setMoving} /> : undefined;
  const counts = { board: board.data?.program?.goalCount, running: moves.data?.filter((move) => !TERMINAL_MOVES.has(move.state)).length, activity: activeCount(activity.data) };
  const program = board.data?.program;
  const showStrip = tab !== "activity" && fleet.data && (fleet.data.computers.length > 0 || fleet.data.accounts.length > 0);
  return (
    <div className="mc-root" style={{ height: "100%" }}>
      <SectionPage icon={LayoutList} title="Agents" subtitle={program ? `${program.goalCount} goals across ${program.computerCount} computers` : undefined}
        testId="mission-board" tabs={<Tabs tab={tab} counts={counts} onTab={setTab} />} aside={aside}>
        {showStrip ? <FleetStrip fleet={fleet.data!} now={clock} onOpen={() => setDrawer({ kind: "fleet" })} onMoveAgents={setMoving} /> : null}
        {tab === "board" ? <BoardTab board={board} capacity={capacity.data} now={clock} onProgram={setProgramId} onOpenGoal={(goalId) => setDrawer({ kind: "goal", goalId })} onReviewJob={setJobRequest}
          onNewGoal={createGoal && board.data?.program ? () => setNewGoal(true) : undefined} /> : null}
        {tab === "running" ? <RunningTab client={client} fleetComputers={saturatedOf(fleet.data)} queue={queue} moves={moves} now={clock} onMove={setMoving} onChanged={() => { queue.reload(); fleet.reload(); }} /> : null}
        {tab === "activity" ? <ActivityTab client={client} capacity={capacity.data} activity={activity} onMove={setMoving} onOpenRules={onOpenRules} onCapacityChanged={capacity.reload} /> : null}
      </SectionPage>
      {moveDialog}
      {createGoal && board.data?.program ? (
        <NewGoalDialog open={newGoal} programId={board.data.program.id} computers={fleet.data?.computers ?? []} onClose={() => setNewGoal(false)}
          onCreate={createGoal} onCreated={board.reload} />
      ) : null}
      <JobComputerDialog client={client} request={jobRequest} onClose={() => setJobRequest(null)} onCreated={() => { setJobRequest(null); capacity.reload(); }} />
    </div>
  );
}
