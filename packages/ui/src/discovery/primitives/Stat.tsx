import type { OverviewStat } from "@matrix-os/contracts/discovery";

/** Discover/Stat (03 Components): label, number, detail line. The whole tile links to what it counts. */
export function Stat({ stat, onOpen }: { stat: OverviewStat; onOpen: (stat: OverviewStat) => void }) {
  return (
    <button type="button" className="mdisc-stat" onClick={() => onOpen(stat)} aria-label={`${stat.label}: ${stat.value}${stat.detail ? `, ${stat.detail}` : ""}. Open the list`}>
      <span className="mdisc-stat-label">{stat.label}</span>
      <span className="mdisc-stat-value">{stat.value}</span>
      <span className="mdisc-stat-detail">{stat.detail ?? "Nothing yet"}</span>
    </button>
  );
}
