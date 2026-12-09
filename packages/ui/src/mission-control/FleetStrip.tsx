import { Server } from "lucide-react";
import type { FleetSnapshot } from "@matrix-os/contracts/agents-mission";
import { Button } from "../Button.js";
import { pct } from "./board-model.js";

const HEALTH_DOT = { ok: "connected", busy: "reconnecting", saturated: "offline", offline: "signed-out" } as const;

/** Figma `Mission/Fleet strip` `3314:224199`: computer health, then one usage meter per account. */
export function FleetStrip({ fleet, onOpen }: { fleet: FleetSnapshot; onOpen: () => void }) {
  return (
    <div className="sx-card" data-testid="fleet-strip" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: "var(--studio-space-3)" }}>
      {fleet.computers.map((computer) => (
        <div key={computer.computerId} className="sx-list-row" aria-label={`${computer.name} ${computer.state}`}>
          <Server aria-hidden size={14} strokeWidth={1.75} />
          <span className="st-dot" data-state={HEALTH_DOT[computer.state]} aria-hidden />
          <span>{computer.name}</span>
          <span className="sx-meta">{computer.state === "offline" ? "Offline" : `CPU ${pct(computer.cpuPct)} · RAM ${pct(computer.ramPct)}`}</span>
        </div>
      ))}
      {fleet.accounts.map((account) => (
        <div key={account.accountId} className="sx-list-row" aria-label={`${account.label} usage`}>
          <span>{account.label}</span>
          <span className="sx-meter" data-level={account.level}><span style={{ width: `${account.fiveHourPct ?? 0}%` }} /></span>
          <span className="sx-meta">{pct(account.fiveHourPct)}</span>
        </div>
      ))}
      <span className="sx-spacer" />
      <Button tone="studio" variant="ghost" size="sm" onClick={onOpen}>Open fleet</Button>
    </div>
  );
}
