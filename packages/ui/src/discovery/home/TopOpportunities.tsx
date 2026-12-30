import { ArrowRight, Bot } from "lucide-react";
import type { DiscoveryLink, TopOpportunity } from "@matrix-os/contracts/discovery";
import { EvidenceChip } from "../primitives/EvidenceChip.js";
import { StatusPill, type PillTone } from "../primitives/StatusPill.js";
import { EmptyTile } from "../empty/EmptyTiles.js";

const IMPACT_TONE: Record<TopOpportunity["impact"], PillTone> = { high: "success", medium: "info", low: "neutral" };
const EFFORT_TONE: Record<TopOpportunity["effort"], PillTone> = { low: "info", medium: "warning", high: "danger" };
const cap = (value: string) => value.slice(0, 1).toUpperCase() + value.slice(1);

export function TopOpportunities({ items, programmeId, onOpen }: { items: TopOpportunity[]; programmeId: string; onOpen: (link: DiscoveryLink) => void }) {
  return (
    <section className="mdisc-card mdisc-opps" aria-labelledby="mdisc-opps-title">
      <header className="mdisc-card-head">
        <h3 id="mdisc-opps-title">Top opportunities</h3>
        <span className="mdisc-muted">ranked by impact, effort and evidence</span>
        {items.length ? (
          <button type="button" className="mdisc-link mdisc-push" onClick={() => onOpen({ view: "opportunities", programmeId })}><ArrowRight size={14} aria-hidden="true" /> Open matrix</button>
        ) : null}
      </header>
      {items.length === 0 ? (
        <EmptyTile kind="ideas" />
      ) : (
        <ol>
          {items.map((item) => (
            <li key={item.id} className="mdisc-opp">
              <span className="mdisc-muted">{item.rank}</span>
              <button type="button" className="mdisc-opp-title" onClick={() => onOpen(item.href)}>
                <strong>{item.title}</strong>
                <span className="mdisc-muted">{item.teams.join(" · ")}</span>
              </button>
              <span className="mdisc-chips">{item.sources.map((source) => <EvidenceChip key={source.kind} kind={source.kind} count={source.count} />)}</span>
              <StatusPill tone={IMPACT_TONE[item.impact]}>{cap(item.impact)} impact</StatusPill>
              <StatusPill tone={EFFORT_TONE[item.effort]}>{cap(item.effort)} effort</StatusPill>
              <span className="mdisc-hours">{item.hoursPerWeek === null ? "—" : `≈ ${item.hoursPerWeek} h/week`}</span>
              <button type="button" className="mdisc-button" onClick={() => onOpen(item.href)}><Bot size={14} aria-hidden="true" /> Automate</button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
