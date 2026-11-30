"use client";

import { useMemo, useState } from "react";
import { ControlTower, createFixtureControlTowerClient, type ControlTowerProps, type FixtureControlTowerOptions } from "@matrix-os/ui/control-tower";

/**
 * Development only (`?ct-demo=1`): Control Tower on sample data, so its populated
 * states can be reviewed against a dev gateway with no runs. ShellControlTower
 * loads this module only when NODE_ENV is not production, so production builds
 * never reach it.
 */
const SCENARIOS: Record<string, { label: string; options: FixtureControlTowerOptions }> = {
  team: { label: "Team at work", options: { demo: true } },
  first: { label: "First run", options: { firstRun: true, localMode: true, devGithubToken: false } },
  journey: { label: "Spec journey", options: {} },
  "no-employees": { label: "No employees", options: { noEmployees: true } },
  unavailable: { label: "Not set up", options: { unavailableCode: "factory_unavailable" } },
};

const barStyle: React.CSSProperties = {
  position: "absolute", right: 12, bottom: 12, zIndex: 5, display: "flex", alignItems: "center", gap: 8, padding: "6px 8px 6px 12px",
  borderRadius: 12, fontSize: 12, background: "var(--bg-overlay, var(--popover))", color: "var(--text-secondary, var(--muted-foreground))",
  boxShadow: "0 0 0 1px var(--border-default, var(--border)), 0 4px 16px rgba(0, 0, 0, 0.06)",
};

export default function ControlTowerDemo(props: Omit<ControlTowerProps, "client" | "storage" | "selectionKey">) {
  const [scenario, setScenario] = useState("team");
  const [member, setMember] = useState(false);
  const [local, setLocal] = useState(false);
  const client = useMemo(() => createFixtureControlTowerClient({
    ...SCENARIOS[scenario]!.options, ...(member ? { role: "member" as const } : {}), ...(local ? { localMode: true } : {}),
  }), [scenario, member, local]);
  return <div className="relative flex min-h-0 flex-1 flex-col" data-slot="control-tower-demo">
    <ControlTower key={`${scenario}:${member}:${local}`} client={client} {...props} />
    <div style={barStyle} role="group" aria-label="Control Tower demo data">
      <span style={{ fontWeight: 600 }}>Demo data</span>
      <select aria-label="Scenario" value={scenario} onChange={(event) => setScenario(event.target.value)}
        style={{ font: "inherit", background: "transparent", color: "inherit", border: 0 }}>
        {Object.entries(SCENARIOS).map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
      </select>
      <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <input type="checkbox" checked={member} onChange={(event) => setMember(event.target.checked)} />Member
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <input type="checkbox" checked={local} onChange={(event) => setLocal(event.target.checked)} />Local mode
      </label>
    </div>
  </div>;
}
