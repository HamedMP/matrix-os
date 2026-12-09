import type { AgentsMissionClient } from "@matrix-os/client";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { pct, USAGE_TONE } from "./board-model.js";

function gb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/** Fleet drawer (Figma 85.5) with capacity (85.19, 85.20): usage per account, credit, reclaim and job computers. */
export function FleetDrawer({ client }: { client: AgentsMissionClient }) {
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "fleet");
  const capacity = useSectionResource((signal) => client.capacity.get({ signal }), "capacity");
  if (fleet.status === "loading" && !fleet.data) return <SectionLoading slow={fleet.slow} label="Loading fleet" />;
  if (!fleet.data) return <SectionError title="Usage unavailable" onRetry={fleet.reload} />;
  const { accounts, creditMinor } = fleet.data;
  return (
    <div className="sx-body" data-testid="fleet-drawer">
      <h2 className="sx-section-title">Fleet</h2>
      {accounts.length === 0 ? <span className="sx-meta">No accounts yet · Connect one in Agents &amp; providers</span> : (
        <ul className="sx-list">
          {accounts.map((account) => (
            <li key={account.accountId} className="sx-card" data-dim={account.stale ? "true" : undefined}>
              <div className="sx-list-row">
                <span className="sx-card-title">{account.label}</span>
                <span className="sx-spacer" />
                <Pill tone={USAGE_TONE[account.level]}>{account.level}</Pill>
              </div>
              <span className="sx-meter" data-level={account.level}><span style={{ width: `${account.fiveHourPct ?? 0}%` }} /></span>
              <span className="sx-meta">5 h {pct(account.fiveHourPct)} · week {pct(account.weeklyPct)} · {account.agentCount} agents</span>
              {account.runOutEstimate ? <span className="sx-meta">{account.runOutEstimate}</span> : null}
            </li>
          ))}
        </ul>
      )}
      <span className="sx-meta">Matrix AI credit · {creditMinor === null ? "—" : `$${(creditMinor / 100).toFixed(2)}`}</span>
      {capacity.data && capacity.data.reclaim.length > 0 ? (
        <>
          <h3 className="sx-section-title">Memory pressure</h3>
          {capacity.data.reclaim.map((proposal) => (
            <div key={proposal.id} className="sx-card" data-tone="warn">
              <span className="sx-card-title">{proposal.computerName}</span>
              <span className="sx-meta">{proposal.items.length} items · {gb(proposal.items.reduce((sum, item) => sum + item.bytes, 0))}</span>
              <div className="sx-row-actions">
                <Button tone="studio" size="sm" disabled>Reclaim {gb(proposal.items.reduce((sum, item) => sum + item.bytes, 0))}</Button>
                <Button tone="studio" variant="secondary" size="sm" disabled>Choose…</Button>
              </div>
            </div>
          ))}
        </>
      ) : null}
      {capacity.data && capacity.data.jobComputers.length > 0 ? (
        <>
          <h3 className="sx-section-title">Job computers</h3>
          <ul className="sx-list">
            {capacity.data.jobComputers.map((job) => (
              <li key={job.id} className="sx-list-row"><span>{job.label}</span><span className="sx-spacer" /><Pill tone={job.state === "running" ? "working" : "neutral"}>{job.state.replace("_", " ")}</Pill></li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
