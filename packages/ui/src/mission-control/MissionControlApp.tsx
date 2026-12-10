import { counted } from "./board-model.js";
import { useState } from "react";
import { LayoutList } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { CapacityOverview, FleetSnapshot, GoalsListResponse, HeavyQueueItem, MissionActivity, Move } from "@matrix-os/contracts/agents-mission";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource, type SectionResource } from "../studio-section/use-section-resource.js";
import { ActivityPanels } from "./ActivityPanels.js";
import { AgentPageView } from "./AgentPageView.js";
import { JobComputerDialog, PlacementPanel, ReclaimPanel } from "./CapacityPanels.js";
import { FleetDrawer } from "./FleetDrawer.js";
import { FleetStrip } from "./FleetStrip.js";
import { GoalDrawer } from "./GoalDrawer.js";
import { MissionBoard } from "./MissionBoard.js";
import { MissionSheet } from "./MissionSheet.js";
import { MoveDialog } from "./MoveDialog.js";
import { NewGoalDialog, type NewGoalInput } from "./NewGoalDialog.js";
import { HeavyQueuePanel, MovesSection } from "./RunningPanels.js";
import { useLiveRefresh } from "./use-live-refresh.js";

export type MissionTab = "board" | "running" | "activity";
type Drawer = { kind: "goal"; goalId: string; title: string } | { kind: "fleet" } | null;
type OpenMove = (nodeIds: string[]) => void;

const TAB_LABEL: Record<MissionTab, string> = { board: "Board", running: "Running", activity: "Activity" };
const TERMINAL_MOVES = new Set(["done", "failed", "cancelled"]);

function BoardTab({ board, capacity, now, onProgram, onOpenGoal, onReviewJob, onNewGoal, onNewChat, onNewTerminal }: {
  board: SectionResource<GoalsListResponse>; capacity: CapacityOverview | null; now: Date;
  onProgram: (id: string) => void; onOpenGoal: (id: string) => void; onReviewJob: (request: { goalId: string; jobLabel: string }) => void; onNewGoal?: () => void;
  onNewChat?: () => void; onNewTerminal?: () => void;
}) {
  const plan = capacity?.plan ?? null;
  let body;
  if (board.data) body = <MissionBoard data={board.data} now={now} onProgram={onProgram} onOpenGoal={onOpenGoal} onNewGoal={onNewGoal} onRetry={board.reload} onNewChat={onNewChat} onNewTerminal={onNewTerminal} />;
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

function RunningTab({ client, fleet, queue, moves, now, onMove, onChanged }: {
  client: AgentsMissionClient; fleet: FleetSnapshot | null; queue: SectionResource<HeavyQueueItem[]>;
  moves: SectionResource<Move[]>; now?: Date; onMove: OpenMove; onChanged: () => void;
}) {
  if (!moves.data) {
    // P2-4: never a blank tab; a load shows skeletons and a failure says so with Retry.
    return moves.status === "error" ? <SectionError title="Running unavailable" onRetry={moves.reload} /> : <SectionLoading slow={moves.slow} label="Loading moves" />;
  }
  const saturated = fleet?.computers.filter((computer) => computer.state === "saturated") ?? [];
  return (
    <>
      {saturated.map((computer) => (
        <HeavyQueuePanel key={computer.computerId} computer={computer} now={now} actions={{ queue: client.heavyQueue, onChanged }}
          items={queue.data ? queue.data.filter((item) => item.computerId === computer.computerId) : null}
          onRetry={queue.status === "error" && !queue.data ? queue.reload : undefined} />
      ))}
      <MovesSection client={client} moves={moves.data} now={now} onMove={onMove} onChanged={moves.reload} />
      {saturated.length === 0 && moves.data.length === 0 ? <p className="sx-meta">No moves or queued jobs. Running agents are on the Agents page.</p> : null}
    </>
  );
}

function ActivityTab({ client, capacity, activity, onMove, onOpenRules, onCapacityChanged, onOpenAgent }: {
  client: AgentsMissionClient; capacity: CapacityOverview | null; activity: SectionResource<MissionActivity>; onMove: OpenMove; onOpenRules?: () => void; onCapacityChanged: () => void; onOpenAgent?: (nodeId: string) => void;
}) {
  const proposals = capacity?.reclaim.filter((proposal) => proposal.state === "proposed") ?? [];
  let body;
  if (activity.data) body = <ActivityPanels client={client} activity={activity.data} onChanged={activity.reload} onMove={onMove} onOpenRules={onOpenRules} onOpenAgent={onOpenAgent} />;
  else if (activity.status === "error") body = <SectionError title="Activity unavailable" onRetry={activity.reload} />;
  else body = <SectionLoading slow={activity.slow} label="Loading activity" />;
  return (
    <>
      {proposals.map((proposal) => <ReclaimPanel key={proposal.id} client={client} proposal={proposal} onChanged={onCapacityChanged} />)}
      {body}
    </>
  );
}

/** Needs-you count for the tab badge: prompts plus structured blocked items; permission items are the prompts, guesses never count. */
export function activityBadgeCount(activity: MissionActivity | null): number {
  if (!activity) return 0;
  return activity.approvals.length + activity.needsYou.filter((item) => item.kind !== "maybe_input" && item.kind !== "permission").length;
}

export interface MissionControlAppProps {
  client: AgentsMissionClient;
  initialAgent?: string | null;
  initialTab?: MissionTab;
  /** Opens Settings › Permission rules (85.9) on hosts that have Settings. */
  onOpenRules?: () => void;
  /** Fixed clock for tests and stories; live surfaces tick. */
  now?: Date;
  /** "board": the Board alone (fleet strip, goals, its sheets and dialogs) for a host tab that supplies its own header and tabs (Agents › Board, Figma 90.1). */
  chrome?: "page" | "board";
  /** Host actions for the empty Board's New chat / New terminal (85.13); omitted, the buttons stay hidden. */
  onNewChat?: () => void;
  onNewTerminal?: () => void;
  /** The picked program, when the host keeps it (so its tab badge and subtitle count what the Board shows); omitted, the app keeps its own. */
  programId?: string;
  onProgram?: (programId: string) => void;
}

/**
 * Mission control surface `__mission-control__` (Figma 85.1-85.23): Board, Running (moves, heavy queue) and Activity
 * (approvals, blocked states, memory pressure), plus agent pages opened from any of them. Every tab refreshes while visible.
 * WS-4 follow-up: fold Board, the queue and the new Activity rows into the Agents page tabs (Running · Board · Rabbits · Activity).
 */
/** WS-4's `goals.create` (93.8); a host client without it (older computer) keeps New goal hidden. */
function goalCreator(client: AgentsMissionClient): ((input: NewGoalInput) => Promise<unknown>) | null {
  return typeof client.goals.create === "function" ? (input) => client.goals.create(input) : null;
}

export function MissionControlApp({ client, initialAgent = null, initialTab = "board", onOpenRules, now, chrome = "page", onNewChat, onNewTerminal, programId: hostProgram, onProgram }: MissionControlAppProps) {
  const boardOnly = chrome === "board";
  const [agent, setAgent] = useState<string | null>(initialAgent);
  const [pageTab, setTab] = useState<MissionTab>(boardOnly ? "board" : initialTab);
  const tab: MissionTab = boardOnly ? "board" : pageTab;
  const [ownProgram, setOwnProgram] = useState<string | undefined>(undefined);
  const programId = onProgram ? hostProgram : ownProgram;
  const setProgramId = onProgram ?? setOwnProgram;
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

  // P1: the tab in view refreshes until the agents stream carries mission events to the client.
  const live = { board: [board, fleet, capacity], running: [moves, queue, fleet], activity: [activity, capacity] }[tab];
  useLiveRefresh(() => { for (const resource of live) resource.reload(); }, {
    enabled: agent === null, failing: live.some((resource) => resource.status === "error"), busy: live.some((resource) => resource.status === "loading"),
  });

  const moveDialog = (
    <MoveDialog key={moving?.join(",") ?? "closed"} client={client} nodeIds={moving} onClose={() => setMoving(null)}
      onMoved={() => { setMoving(null); moves.reload(); board.reload(); if (!boardOnly) setTab("running"); }} />
  );
  if (agent) {
    return (
      <>
        <AgentPageView key={agent} client={client} lineageId={agent} onOpenAgent={setAgent} onBack={() => setAgent(null)} onMove={setMoving} />
        {moveDialog}
      </>
    );
  }

  const openGoal = (goalId: string) => {
    const title = board.data?.goals.find((goal) => goal.id === goalId)?.title ?? "Goal";
    setDrawer((prev) => (prev?.kind === "goal" && prev.goalId === goalId ? null : { kind: "goal", goalId, title }));
  };
  const closeDrawer = () => setDrawer(null);
  const counts: Record<MissionTab, number | undefined> = {
    board: board.data?.program?.goalCount, running: moves.data?.filter((move) => !TERMINAL_MOVES.has(move.state)).length, activity: activityBadgeCount(activity.data),
  };
  const tabs = (
    <PageTabs label="Mission control" value={tab} onChange={(id) => setTab(id as MissionTab)}
      items={(Object.keys(TAB_LABEL) as MissionTab[]).map((id) => ({ id, label: counts[id] ? `${TAB_LABEL[id]} · ${counts[id]}` : TAB_LABEL[id] }))} />
  );
  const program = board.data?.program;
  const showStrip = tab !== "activity" && fleet.data && (fleet.data.computers.length > 0 || fleet.data.accounts.length > 0);
  const strip = showStrip ? <FleetStrip fleet={fleet.data!} now={clock} onOpen={() => setDrawer((prev) => (prev?.kind === "fleet" ? null : { kind: "fleet" }))} onMoveAgents={setMoving} /> : null;
  const boardTab = <BoardTab board={board} capacity={capacity.data} now={clock} onProgram={setProgramId} onOpenGoal={openGoal} onReviewJob={setJobRequest}
    onNewGoal={createGoal && board.data ? () => setNewGoal(true) : undefined} onNewChat={onNewChat} onNewTerminal={onNewTerminal} />;
  return (
    <div className="mc-root" data-chrome={chrome}>
      {boardOnly ? <div className="mc-board-panel" data-testid="mission-board">{strip}{boardTab}</div> : (
        <SectionPage icon={LayoutList} title="Agents" subtitle={program ? `${counted(program.goalCount, "goal")} across ${counted(program.computerCount, "computer")}` : undefined} testId="mission-board" tabs={tabs}>
          {strip}
          {tab === "board" ? boardTab : null}
          {tab === "running" ? <RunningTab client={client} fleet={fleet.data} queue={queue} moves={moves} now={now} onMove={setMoving} onChanged={() => { queue.reload(); fleet.reload(); }} /> : null}
          {tab === "activity" ? <ActivityTab client={client} capacity={capacity.data} activity={activity} onMove={setMoving} onOpenRules={onOpenRules} onCapacityChanged={capacity.reload} onOpenAgent={setAgent} /> : null}
        </SectionPage>
      )}
      {drawer?.kind === "goal" ? (
        <MissionSheet key={drawer.goalId} label={drawer.title} onClose={closeDrawer}>
          <GoalDrawer computers={fleet.data?.computers ?? []} key={drawer.goalId} client={client} goalId={drawer.goalId} now={clock}
            jobs={capacity.data?.jobComputers.filter((job) => job.goalId === drawer.goalId)}
            onClose={closeDrawer} onOpenAgent={setAgent} onMove={setMoving} />
        </MissionSheet>
      ) : null}
      {drawer?.kind === "fleet" ? (
        <MissionSheet key="fleet" label="Fleet" onClose={closeDrawer}><FleetDrawer client={client} now={clock} onClose={closeDrawer} onMove={setMoving} /></MissionSheet>
      ) : null}
      {moveDialog}
      {/* No program yet (a fresh owner): the gateway files the first goal under "My goals". */}
      {createGoal && board.data ? (
        <NewGoalDialog open={newGoal} programId={board.data.program?.id} computers={fleet.data?.computers ?? []} onClose={() => setNewGoal(false)}
          onCreate={createGoal} onCreated={board.reload} />
      ) : null}
      <JobComputerDialog client={client} request={jobRequest} onClose={() => setJobRequest(null)} onCreated={() => { setJobRequest(null); capacity.reload(); }} />
    </div>
  );
}
