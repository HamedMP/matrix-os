import { Server } from "lucide-react";
import type { FleetSnapshot } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { computerLoadLine, harnessUsage, pct } from "./board-model.js";

// Figma 85.10: a saturated computer reads orange (needs you), never grey like an offline one.
const HEALTH_DOT = { ok: "connected", busy: "reconnecting", saturated: "saturated", offline: "signed-out" } as const;

export interface FleetStripProps {
  fleet: FleetSnapshot;
  onOpen: () => void;
  /** "Move 3 agents…" when an account is at a limit (85.10, 85.19). */
  onMoveAgents?: (nodeIds: string[]) => void;
  now?: Date;
}

/** Figma `Mission/Fleet strip` (85.1, 85.10): computer health chips, then one usage chip per harness. */
export function FleetStrip({ fleet, onOpen, onMoveAgents, now = new Date() }: FleetStripProps) {
  const limit = fleet.limits[0];
  return (
    <div className="mc-strip" data-testid="fleet-strip">
      {fleet.computers.map((computer) => {
        const alert = computer.state === "saturated";
        return (
          <div key={computer.computerId} className="mc-chip" data-tone={alert ? "alert" : undefined} aria-label={`${computer.name} ${computer.state}`}>
            <Server className="mc-chip-icon" aria-hidden strokeWidth={1.75} />
            <div className="mc-stack">
              <span className="mc-chip-name"><span className="st-dot" data-state={HEALTH_DOT[computer.state]} aria-hidden />{computer.name}</span>
              <span className="mc-chip-load" data-tone={alert ? "alert" : undefined}>{computerLoadLine(computer, now)}</span>
            </div>
            {computer.queuedCount > 0 ? <Pill tone="needs-you">{computer.queuedCount} queued</Pill> : alert ? <Pill tone="needs-you">At capacity</Pill> : null}
          </div>
        );
      })}
      {fleet.computers.length > 0 && fleet.accounts.length > 0 ? <span className="mc-chip-sep" aria-hidden /> : null}
      {harnessUsage(fleet.accounts).map((usage) => {
        const alert = usage.level === "critical" || usage.level === "out";
        return (
          <div key={usage.harness} className="mc-chip" data-tone={alert ? "alert" : undefined} aria-label={`${usage.label} usage ${pct(usage.pct)}`}>
            {isAgentMarkKind(usage.harness) ? <AgentMark agent={usage.harness} /> : null}
            <span className="mc-chip-name">{usage.label}</span>
            <span className="sx-meter" data-level={usage.level}><span style={{ width: `${usage.pct ?? 0}%` }} /></span>
            <span className="mc-chip-load">{pct(usage.pct)}</span>
          </div>
        );
      })}
      <span className="sx-spacer" />
      {limit && onMoveAgents ? <Button tone="studio" variant="secondary" size="sm" onClick={() => onMoveAgents(limit.nodeIds)}>Move {limit.nodeIds.length} agents…</Button> : null}
      <Button tone="studio" variant="ghost" size="sm" data-mc-sheet-toggle="" onClick={onOpen}>Open fleet</Button>
    </div>
  );
}
