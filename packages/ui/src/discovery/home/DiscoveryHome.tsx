import type { DiscoveryLink, ProgrammeOverview, ProgrammeRabbitRole } from "@matrix-os/contracts/discovery";
import { Stat } from "../primitives/Stat.js";
import { CoverageTable } from "./CoverageTable.js";
import { RabbitsCard } from "./RabbitsCard.js";
import { TopOpportunities } from "./TopOpportunities.js";

/** 78.1 Discovery home. Every number links to the filtered evidence it counts (R2). */
export function DiscoveryHome({ overview, now, onOpen, onRetryHatch }: {
  overview: ProgrammeOverview;
  now: number;
  onOpen: (link: DiscoveryLink) => void;
  onRetryHatch: (role: ProgrammeRabbitRole) => void;
}) {
  const needsCredit = overview.needs.some((need) => need.kind === "needs_credit");
  return (
    <div className="mdisc-home">
      {needsCredit ? <p className="mdisc-banner" role="status">Analysis is waiting for AI credit. Add credit to keep Ledger and Quill working.</p> : null}
      <div className="mdisc-stats">
        {overview.stats.map((stat) => <Stat key={stat.key} stat={stat} onOpen={(s) => onOpen(s.href)} />)}
      </div>
      <div className="mdisc-row">
        <CoverageTable rows={overview.coverage} onOpen={onOpen} />
        <RabbitsCard rabbits={overview.rabbits} now={now} onRetryHatch={onRetryHatch} />
      </div>
      <TopOpportunities items={overview.topOpportunities} programmeId={overview.programme.id} onOpen={onOpen} />
    </div>
  );
}
