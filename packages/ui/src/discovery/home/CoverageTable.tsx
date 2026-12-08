import type { CoverageRow, CoverageStatus, DiscoveryLink } from "@matrix-os/contracts/discovery";
import { StatusPill, type PillTone } from "../primitives/StatusPill.js";

const STATUS: Record<CoverageStatus, { label: string; tone: PillTone }> = {
  on_track: { label: "On track", tone: "success" },
  in_progress: { label: "In progress", tone: "warning" },
  needs_captures: { label: "Needs captures", tone: "danger" },
  not_started: { label: "Not started", tone: "neutral" },
};

export function CoverageTable({ rows, onOpen }: { rows: CoverageRow[]; onOpen: (link: DiscoveryLink) => void }) {
  return (
    <section className="mdisc-card mdisc-coverage" aria-labelledby="mdisc-coverage-title">
      <header className="mdisc-card-head">
        <h3 id="mdisc-coverage-title">Coverage by team</h3>
        <span className="mdisc-muted">interviews · captures · SOPs</span>
      </header>
      <table className="mdisc-table">
        <thead>
          <tr><th scope="col">Team</th><th scope="col">Interviews</th><th scope="col">Captures</th><th scope="col"><abbr title="Standard operating procedures">SOPs</abbr></th><th scope="col">Status</th></tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const status = STATUS[row.status];
            return (
              <tr key={row.team}>
                <th scope="row"><button type="button" className="mdisc-link" onClick={() => onOpen(row.href)}>{row.team}</button></th>
                <td>
                  {row.ratio === null ? (
                    <span className="mdisc-muted" aria-label="Nobody invited yet">—</span>
                  ) : (
                    <span className="mdisc-progress">
                      <span className={`mdisc-bar mdisc-bar-${status.tone}`} role="progressbar" aria-valuemin={0} aria-valuemax={row.invited} aria-valuenow={row.done} aria-label={`${row.team} interviews`}>
                        <span style={{ width: `${Math.round(row.ratio * 100)}%` }} />
                      </span>
                      <span className="mdisc-muted">{row.done} of {row.invited}</span>
                    </span>
                  )}
                </td>
                <td>{row.captures}</td>
                <td>{row.sops}</td>
                <td><StatusPill tone={status.tone}>{status.label}</StatusPill></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
