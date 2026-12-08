import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { InvitationFilter, ProgrammeInvitationList } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

const COLUMNS = ["Person", "Team", "Interview", "Status"] as const;
const STATUS_LABEL: Record<string, string> ={ invited: "Invited", in_progress: "In progress", done: "Done", declined: "Declined", abandoned: "Left", expired: "Expired" };

/** #4210: the evidence behind a home count — the programme's invitations for one status and/or team. */
export function FilteredInvitations({ client, programmeId, filter, onClear }: { client: DiscoveryClient; programmeId: string; filter: InvitationFilter; onClear: () => void }) {
  const [data, setData] = useState<ProgrammeInvitationList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { status, team } = filter;

  useEffect(() => {
    const controller = new AbortController();
    client.invitations.across(programmeId, { ...(status ? { status } : {}), ...(team ? { team } : {}) }, controller.signal)
      .then((next) => { if (!controller.signal.aborted) setData(next); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again."); });
    return () => controller.abort();
  }, [client, programmeId, status, team]);

  const label = [status ? STATUS_LABEL[status] ?? status : null, team ? `Team ${team}` : null].filter(Boolean).join(" · ");
  return (
    <section className="mdisc-results" aria-label="Filtered invitations">
      <header className="mdisc-card-head">
        <h3>Interviews</h3>
        <span className="mdisc-pill">{label}</span>
        <button type="button" className="mdisc-link mdisc-push" onClick={onClear}><X size={14} aria-hidden="true" /> Clear filter</button>
      </header>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {data === null ? null : data.items.length === 0 ? <p className="mdisc-muted">Nobody matches this filter yet.</p> : (
        <>
          <table className="mdisc-table">
            <thead><tr>{COLUMNS.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
            <tbody>
              {data.items.map((row) => (
                <tr key={row.id}><td>{row.participant.displayName}</td><td>{row.participant.teamLabel || "—"}</td><td>{row.interviewTitle || "Untitled"}</td><td>{STATUS_LABEL[row.status] ?? row.status}</td></tr>
              ))}
            </tbody>
          </table>
          {data.total > data.items.length ? <p className="mdisc-muted">Showing the newest {data.items.length} of {data.total}.</p> : null}
        </>
      )}
    </section>
  );
}
