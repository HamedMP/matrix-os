import { useState } from "react";
import { LayoutList } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { SectionError, SectionLoading, SectionPage, SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ActivityPanels } from "./ActivityPanels.js";
import { AgentPageView } from "./AgentPageView.js";
import { JobComputerDialog, PlacementPanel, ReclaimPanel } from "./CapacityPanels.js";
import { FleetDrawer } from "./FleetDrawer.js";
import { FleetStrip } from "./FleetStrip.js";
import { GoalDrawer } from "./GoalDrawer.js";
import { MissionBoard } from "./MissionBoard.js";
import { MoveDialog } from "./MoveDialog.js";
import { HeavyQueuePanel, MovesSection } from "./RunningPanels.js";

export type MissionTab = "board" | "running" | "activity";
type Drawer = { kind: "goal"; goalId: string } | { kind: "fleet" } | null;

const TABS: Array<{ id: MissionTab; label: string }> = [{ id: "board", label: "Board" }, { id: "running", label: "Running" }, { id: "activity", label: "Activity" }];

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
export function MissionControlApp({ client, initialAgent = null, initialTab = "board", onOpenRules, now }: MissionControlAppProps) {
  const [agent, setAgent] = useState<string | null>(initialAgent);
  const [tab, setTab] = useState<MissionTab>(initialTab);
  const [programId, setProgramId] = useState<string | undefined>(undefined);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [moving, setMoving] = useState<string[] | null>(null);
  const [jobRequest, setJobRequest] = useState<{ goalId: string; jobLabel: string } | null>(null);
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
    ? <GoalDrawer client={client} goalId={drawer.goalId} now={clock} onClose={() => setDrawer(null)} onOpenAgent={setAgent} onMove={setMoving} />
    : drawer?.kind === "fleet" ? <FleetDrawer client={client} now={clock} onClose={() => setDrawer(null)} onMove={setMoving} /> : undefined;

  const counts = { board: board.data?.program?.goalCount, running: moves.data?.filter((move) => !["done", "failed", "cancelled"].includes(move.state)).length, activity: (activity.data?.approvals.length ?? 0) + (activity.data?.needsYou.filter((item) => item.kind !== "maybe_input").length ?? 0) };
  const tabs = (
    <div className="mc-tabs" role="tablist" aria-label="Mission control">
      {TABS.map((entry) => (
        <button key={entry.id} type="button" role="tab" className="mc-tab" aria-selected={tab === entry.id} onClick={() => setTab(entry.id)}>
          {entry.label}
          {counts[entry.id] ? <span className="mc-tab-count" data-tone={entry.id === "activity" ? "needs-you" : undefined}>{counts[entry.id]}</span> : null}
        </button>
      ))}
    </div>
  );

  const saturated = fleet.data?.computers.filter((computer) => computer.state === "saturated") ?? [];
  const program = board.data?.program;
  return (
    <div className="mc-root" style={{ height: "100%" }}>
      <SectionPage icon={LayoutList} title="Agents" subtitle={program ? `${program.goalCount} goals across ${program.computerCount} computers` : undefined}
        testId="mission-board" tabs={tabs} aside={aside}>
        {tab !== "activity" && fleet.data && (fleet.data.computers.length > 0 || fleet.data.accounts.length > 0)
          ? <FleetStrip fleet={fleet.data} now={clock} onOpen={() => setDrawer({ kind: "fleet" })} onMoveAgents={setMoving} /> : null}
        {tab === "board" ? (
          <>
            {board.status === "error" && board.data ? <SectionStaleBanner text="Board unavailable · showing cached rows" onRetry={board.reload} /> : null}
            {capacity.data?.plan ? <PlacementPanel plan={capacity.data.plan} onReviewJobComputer={(jobLabel) => setJobRequest({ goalId: capacity.data!.plan!.goalId, jobLabel })} /> : null}
            {board.data ? <MissionBoard data={board.data} now={clock} onProgram={setProgramId} onOpenGoal={(goalId) => setDrawer({ kind: "goal", goalId })} />
              : board.status === "error" ? <SectionError title="Board unavailable" onRetry={board.reload} /> : <SectionLoading slow={board.slow} label="Loading board" />}
          </>
        ) : null}
        {tab === "running" ? (
          <>
            {saturated.map((computer) => (
              <HeavyQueuePanel key={computer.computerId} client={client} computer={computer} now={clock} onChanged={() => { queue.reload(); fleet.reload(); }}
                items={(queue.data ?? []).filter((item) => item.computerId === computer.computerId)} />
            ))}
            {moves.data ? <MovesSection client={client} moves={moves.data} now={clock} onMove={setMoving} onChanged={moves.reload} /> : null}
            {saturated.length === 0 && moves.data?.length === 0 ? <p className="sx-meta">No moves or queued jobs. Running agents are on the Agents page.</p> : null}
          </>
        ) : null}
        {tab === "activity" ? (
          <>
            {capacity.data?.reclaim.filter((proposal) => proposal.state === "proposed").map((proposal) => (
              <ReclaimPanel key={proposal.id} client={client} proposal={proposal} onChanged={capacity.reload} />
            ))}
            {activity.data ? <ActivityPanels client={client} activity={activity.data} onChanged={activity.reload} onMove={setMoving} onOpenRules={onOpenRules} />
              : activity.status === "error" ? <SectionError title="Activity unavailable" onRetry={activity.reload} /> : <SectionLoading slow={activity.slow} label="Loading activity" />}
          </>
        ) : null}
      </SectionPage>
      {moveDialog}
      <JobComputerDialog client={client} request={jobRequest} onClose={() => setJobRequest(null)} onCreated={() => { setJobRequest(null); capacity.reload(); }} />
    </div>
  );
}
