import { useState } from "react";
import { ArrowRight, CheckCheck, Circle, Clock, Cpu, Loader } from "lucide-react";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { FleetComputer, HeavyQueueItem, Move, MoveState } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { randomUUID } from "../random-uuid.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Status } from "../studio/primitives/Status.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { computerLoadLine, harnessName } from "./board-model.js";
import { useMissionAction } from "./use-mission-action.js";
import { useTickingNow } from "./use-live-refresh.js";

const ORDER: MoveState[] = ["requested", "summarizing", "approvals_cancelled", "starting", "verifying", "stopping_old", "done"];
const ACTIVE: ReadonlySet<MoveState> = new Set(["requested", "summarizing", "approvals_cancelled", "starting", "verifying", "stopping_old"]);

function elapsed(from: string, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - Date.parse(from)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The four visible steps of MC-4.5, each done / current / waiting from the move's committed state. */
export function moveSteps(move: Move): Array<{ text: string; status: "done" | "current" | "waiting" }> {
  const at = ORDER.indexOf(move.state);
  const step = (text: string, doneFrom: number, currentFrom: number) => ({ text, status: at >= doneFrom ? "done" as const : at >= currentFrom ? "current" as const : "waiting" as const });
  const kb = move.summaryBytes === null ? "" : ` (${(move.summaryBytes / 1024).toFixed(1)} KB)`;
  return [
    step(at >= 2 ? `Summary written${kb}` : "Writing summary", 2, 0),
    step(`${move.approvalsReset} approval${move.approvalsReset === 1 ? "" : "s"} reset`, 3, 2),
    step(`Starting ${harnessName(move.to.harness)} · ${move.toComputerName}…`, 5, 3),
    step(`Stop ${move.fromLabel} after start`, 6, 5),
  ];
}

const STEP_ICON = { done: CheckCheck, current: Loader, waiting: Circle } as const;

function MovingCard({ client, move, now, onChanged }: { client: AgentsMissionClient; move: Move; now: Date; onChanged: () => void }) {
  const action = useMissionAction();
  const cancellable = ORDER.indexOf(move.state) < ORDER.indexOf("stopping_old");
  return (
    <article className="mc-panel" data-tone="info" aria-label={`${move.agentLabel} moving`}>
      <div className="mc-panel-body">
        <div className="mc-row">
          {isAgentMarkKind(move.from.harness) ? <AgentMark agent={move.from.harness} /> : null}
          <ArrowRight aria-hidden />
          {isAgentMarkKind(move.to.harness) ? <AgentMark agent={move.to.harness} /> : null}
          <span className="mc-title mc-truncate">{move.agentLabel} · moving to {move.toLabel}</span>
          <span className="mc-row-end">{elapsed(move.createdAt, now)}</span>
        </div>
        <ul className="mc-steps">
          {moveSteps(move).map((step) => {
            const Icon = STEP_ICON[step.status];
            return <li key={step.text} data-status={step.status}><Icon aria-hidden />{step.text}</li>;
          })}
        </ul>
        {cancellable ? (
          <div className="sx-row-actions">
            <Button tone="studio" variant="ghost" size="sm" disabled={action.busy !== null}
              onClick={() => action.run("cancel", () => client.moves.cancel({ moveId: move.id, baseRevision: move.revision }), "Couldn't cancel. The move continues.", onChanged)}>
              Cancel move
            </Button>
          </div>
        ) : null}
        {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
      </div>
    </article>
  );
}

function FailedMoveCard({ move, onMoveElsewhere, onKeep }: { move: Move; onMoveElsewhere: () => void; onKeep: () => void }) {
  return (
    <article className="mc-panel" data-tone="failed" aria-label={`${move.agentLabel} move failed`}>
      <div className="mc-panel-body">
        <div className="mc-row"><Status status="failed" /><span className="mc-title">{move.agentLabel} · move to {move.toLabel} failed</span><InfoTip label="The new session was stopped and the old one resumed. Nothing moved halfway." /></div>
        <span className="sx-meta">{move.error ?? "Nothing moved."}</span>
        <div className="sx-row-actions">
          <Button tone="studio" size="sm" onClick={onMoveElsewhere}>Move elsewhere…</Button>
          <Button tone="studio" variant="ghost" size="sm" onClick={onKeep}>Keep on {move.fromLabel}</Button>
        </div>
      </div>
    </article>
  );
}

function MovedCard({ client, move, onChanged, onDismiss }: { client: AgentsMissionClient; move: Move; onChanged: () => void; onDismiss: () => void }) {
  const action = useMissionAction();
  const at = move.finishedAt ? new Date(move.finishedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <article className="mc-panel" aria-label={`${move.agentLabel} moved`}>
      <div className="mc-panel-body">
        <div className="mc-row"><Status status="done" /><span className="mc-title">Moved {move.agentLabel} to {move.toLabel}</span></div>
        <span className="sx-meta">{move.initiator === "pool_policy" ? `Auto hand-off at ${at} limit · Undo (10m).` : `Moved at ${at}.`}</span>
        <div className="sx-row-actions">
          <Button tone="studio" variant="secondary" size="sm" disabled={action.busy !== null}
            onClick={() => action.run("undo", () => client.moves.start({ nodeIds: [move.newNodeId ?? move.nodeId], to: move.from, clientRequestId: randomUUID() }), "Couldn't move it back.", onChanged)}>
            Undo
          </Button>
          <Button tone="studio" variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
        </div>
        {action.error ? <p role="alert" className="sx-meta">{action.error}</p> : null}
      </div>
    </article>
  );
}

export interface MovesSectionProps {
  client: AgentsMissionClient;
  moves: readonly Move[];
  onMove: (nodeIds: string[]) => void;
  onChanged: () => void;
  now?: Date;
}

/** Running › Moving (Figma 85.7): progress per step, a failed move with nothing moved, and the auto hand-off result. */
export function MovesSection({ client, moves, onMove, onChanged, now: fixedNow }: MovesSectionProps) {
  const now = useTickingNow(fixedNow);
  const [hidden, setHidden] = useState<string[]>([]);
  const hiddenIds = new Set(hidden);
  const visible = moves.filter((move) => !hiddenIds.has(move.id) && (ACTIVE.has(move.state) || move.state === "failed" || (move.state === "done" && move.initiator === "pool_policy")));
  if (visible.length === 0) return null;
  const hide = (id: string) => setHidden((prev) => [...prev, id]);
  return (
    <section className="sx-body" aria-label="Moving">
      <h2 className="mc-group-label"><Status status="working" />Moving <span className="mc-tab-count">{visible.filter((move) => ACTIVE.has(move.state)).length}</span></h2>
      <div className="mc-grid-2">
        {visible.map((move) => {
          if (ACTIVE.has(move.state)) return <MovingCard key={move.id} client={client} move={move} now={now} onChanged={onChanged} />;
          if (move.state === "failed") return <FailedMoveCard key={move.id} move={move} onMoveElsewhere={() => onMove([move.nodeId])} onKeep={() => hide(move.id)} />;
          return <MovedCard key={move.id} client={client} move={move} onChanged={onChanged} onDismiss={() => hide(move.id)} />;
        })}
      </div>
    </section>
  );
}

export interface HeavyQueuePanelProps {
  computer: FleetComputer;
  /** Null while the queue has not loaded or failed to load; the count then comes from the fleet report. */
  items: readonly HeavyQueueItem[] | null;
  actions?: { queue: AgentsMissionClient["heavyQueue"]; onChanged: () => void };
  estimateKind?: "start" | "reported" | "unavailable";
  onRetry?: () => void;
  now?: Date;
}

/** Agents › machine load (Figma 85.10): a saturated computer queues heavy jobs; light work keeps running. */
export function HeavyQueuePanel({ computer, items, actions, estimateKind = "start", onRetry, now = new Date() }: HeavyQueuePanelProps) {
  const action = useMissionAction();
  const estimatePrefix = estimateKind === "reported" ? "Reported estimate · " : "est. start ";
  const unknownEstimate = estimateKind === "start" ? "—" : "Estimate unavailable";
  return (
    <section className="mc-panel" data-tone="alert" aria-label={`${computer.name} queue`} data-testid="heavy-queue">
      <div className="mc-panel-head" data-tone="alert">
        <Cpu aria-hidden size={16} />
        <div className="mc-stack">
          <span className="mc-title">{computer.name} saturated · {items?.length ?? computer.queuedCount} queued</span>
          <span className="sx-meta" style={{ color: "inherit" }}>{computerLoadLine(computer, now)} · heavy jobs queued.</span>
        </div>
        <span className="sx-spacer" />
        {actions ? <InfoTip label="Builds, test runs, races and new agents wait here. Reads, edits, chat and approvals keep running. A held job starts by itself after 10 minutes." /> : null}
      </div>
      {items === null && onRetry ? (
        <div className="mc-panel-row sx-meta">Queue unavailable<span className="sx-spacer" /><Button tone="studio" variant="ghost" size="sm" onClick={onRetry}>Retry</Button></div>
      ) : null}
      {(items ?? []).map((item) => (
        <div key={item.id} className="mc-panel-row">
          <span className="sx-meta">{item.position}</span>
          <Clock aria-hidden size={16} />
          <span className="mc-stack"><span className="mc-title">{item.label}</span><span className="sx-meta">{item.detail}</span></span>
          <span className="sx-spacer" />
          <span className="sx-meta">{item.estimate && estimateKind !== "unavailable" ? `${estimatePrefix}${item.estimate}` : unknownEstimate}</span>
          {actions && item.runOnComputerName ? (
            <Button tone="studio" variant="secondary" size="sm" disabled={action.busy !== null}
              onClick={() => action.run(`run:${item.id}`, () => actions.queue.runElsewhere({ id: item.id }), "Couldn't move the job.", actions.onChanged)}>
              Run on {item.runOnComputerName}
            </Button>
          ) : null}
          {actions ? <Button tone="studio" variant="ghost" size="sm" disabled={action.busy !== null}
            onClick={() => action.run(`start:${item.id}`, () => actions.queue.startAnyway({ id: item.id }), "Every slot on this computer is busy. It stays queued.", actions.onChanged)}>
            Start anyway
          </Button> : null}
        </div>
      ))}
      {action.error ? <p role="alert" className="sx-meta mc-panel-body">{action.error}</p> : null}
    </section>
  );
}
