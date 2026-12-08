import { useCallback, useEffect, useState } from "react";
import { DELETE_CONFIRMATION, type ParticipantRow } from "@matrix-os/contracts/discovery";
import { DiscoverDialog as Dialog } from "../primitives/DiscoverDialog.js";
import { DialogFooter } from "../../DialogFooter.js";
import { DialogTitle } from "../../DialogTitle.js";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

/** R38b People and roles: the role and team labels that anonymous attribution uses. */
export function PeopleAndRoles({ client, programmeId }: { client: DiscoveryClient; programmeId: string }) {
  const [rows, setRows] = useState<ParticipantRow[] | null>(null);
  const [erasing, setErasing] = useState<ParticipantRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setRows((await client.privacy.participants(programmeId, signal)).items);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programmeId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const saveLabels = async (row: ParticipantRow, roleLabel: string, teamLabel: string) => {
    if (roleLabel === row.roleLabel && teamLabel === row.teamLabel) return;
    try {
      await client.privacy.updateLabels(programmeId, row.id, row.labelsRevision, roleLabel, teamLabel);
      setNotice("Labels saved. Attribution on shared findings follows.");
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
    await load();
  };

  const erase = async (confirm: string) => {
    if (!erasing) return;
    try {
      await client.privacy.erase(programmeId, erasing.id, confirm);
      setNotice("Their data was deleted and findings were recounted.");
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setErasing(null);
      await load();
    }
  };

  return (
    <section className="mdisc-card mdisc-settings" aria-labelledby="mdisc-people-title">
      <h3 id="mdisc-people-title">People and roles</h3>
      <p className="mdisc-muted">Findings show “role, team”. With fewer than 3 people in a role, only the team; with fewer than 3 in a team, “a participant”.</p>
      {rows === null ? null : rows.length === 0 ? <p className="mdisc-muted">Nobody has been invited yet.</p> : (
        <table className="mdisc-table">
          <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Team</th><th scope="col">Shared</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((row) => <PersonRow key={`${row.id}:${row.labelsRevision}`} row={row} onSave={(role, team) => void saveLabels(row, role, team)} onErase={() => setErasing(row)} />)}
          </tbody>
        </table>
      )}
      {notice ? <p className="mdisc-muted" role="status">{notice}</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {erasing ? <EraseDialog name={erasing.displayName} onCancel={() => setErasing(null)} onConfirm={(confirm) => void erase(confirm)} /> : null}
    </section>
  );
}

function PersonRow({ row, onSave, onErase }: { row: ParticipantRow; onSave: (role: string, team: string) => void; onErase: () => void }) {
  const [role, setRole] = useState(row.roleLabel);
  const [team, setTeam] = useState(row.teamLabel);
  return (
    <tr>
      <th scope="row">{row.displayName}<span className="mdisc-muted"> · {row.kind === "member" ? "member" : "outside"}</span></th>
      <td><input aria-label={`Role of ${row.displayName}`} value={role} maxLength={60} onChange={(e) => setRole(e.target.value)} onBlur={() => onSave(role.trim(), team.trim())} /></td>
      <td><input aria-label={`Team of ${row.displayName}`} value={team} maxLength={60} onChange={(e) => setTeam(e.target.value)} onBlur={() => onSave(role.trim(), team.trim())} /></td>
      <td>{row.shared}</td>
      <td><button type="button" className="mdisc-link" onClick={onErase}>Delete their data</button></td>
    </tr>
  );
}

function EraseDialog({ name, onCancel, onConfirm }: { name: string; onCancel: () => void; onConfirm: (confirm: string) => void }) {
  const [confirm, setConfirm] = useState("");
  return (
    <Dialog open onClose={onCancel} aria-label={`Delete ${name}'s data`} className="mdisc-dialog">
      <form onSubmit={(e) => { e.preventDefault(); onConfirm(confirm); }}>
        <DialogTitle>Delete {name}'s data?</DialogTitle>
        <p className="mdisc-muted">Their transcripts, captures and quotes in this programme are deleted and findings are recounted. The consent record keeps its counts. This cannot be undone. Type {DELETE_CONFIRMATION} to confirm.</p>
        <label className="mdisc-field"><span>Confirmation</span><input value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Type DELETE to confirm" /></label>
        <DialogFooter>
          <button type="button" className="mdisc-button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="mdisc-button mdisc-button-danger" disabled={confirm !== DELETE_CONFIRMATION}>Delete their data</button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
