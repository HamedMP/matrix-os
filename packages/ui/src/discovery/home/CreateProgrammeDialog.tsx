import { useState } from "react";
import { CreateProgrammeRequestSchema, PROGRAMME_LIMITS, type CreateProgrammeRequest } from "@matrix-os/contracts/discovery";
import { DiscoverDialog as Dialog } from "../primitives/DiscoverDialog.js";
import { DialogFooter } from "../../DialogFooter.js";
import { DialogTitle } from "../../DialogTitle.js";
import { parseTeams } from "./parse-teams.js";

/** R1: title, purpose, teams and a 1–26 week plan. */
export function CreateProgrammeDialog({ open, hostLabel, busy, error, onClose, onCreate }: {
  open: boolean;
  hostLabel: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onCreate: (body: CreateProgrammeRequest) => void;
}) {
  const [title, setTitle] = useState("");
  const [purpose, setPurpose] = useState("");
  const [teams, setTeams] = useState("");
  const [weeks, setWeeks] = useState(6);
  const [touched, setTouched] = useState(false);
  const candidate = { title, purpose, teams: parseTeams(teams), weeks };
  const parsed = CreateProgrammeRequestSchema.safeParse(candidate);
  const problems = parsed.success ? [] : parsed.error.issues.map((issue) => String(issue.path[0] ?? "form"));

  return (
    <Dialog open={open} onClose={onClose} aria-label="New programme" className="mdisc-dialog">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setTouched(true);
          if (parsed.success && !busy) onCreate(parsed.data);
        }}
      >
        <DialogTitle>New discovery programme</DialogTitle>
        <p className="mdisc-muted">Runs on {hostLabel}. Tully, Ledger and Quill join it.</p>
        <label className="mdisc-field">
          <span>Title</span>
          <input value={title} maxLength={PROGRAMME_LIMITS.titleMax} onChange={(event) => setTitle(event.target.value)} placeholder="Finance ops discovery" aria-invalid={touched && problems.includes("title")} />
        </label>
        <label className="mdisc-field">
          <span>Purpose</span>
          <textarea value={purpose} maxLength={PROGRAMME_LIMITS.purposeMax} onChange={(event) => setPurpose(event.target.value)} rows={3} placeholder="What should this programme find out?" />
        </label>
        <label className="mdisc-field">
          <span>Teams</span>
          <input value={teams} onChange={(event) => setTeams(event.target.value)} placeholder="Finance, Operations, Sales" aria-invalid={touched && problems.includes("teams")} aria-describedby="mdisc-teams-help" />
          <small id="mdisc-teams-help" className="mdisc-muted">Separate teams with commas. Up to {PROGRAMME_LIMITS.teamsMax}, each listed once.</small>
        </label>
        <label className="mdisc-field">
          <span>Plan length</span>
          <select value={weeks} onChange={(event) => setWeeks(Number(event.target.value))}>
            {Array.from({ length: PROGRAMME_LIMITS.weeksMax }, (_, index) => index + 1).map((n) => <option key={n} value={n}>{n} {n === 1 ? "week" : "weeks"}</option>)}
          </select>
        </label>
        {touched && problems.length ? <p className="mdisc-error" role="alert">Add a title and at least one team, each listed once.</p> : null}
        {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
        <DialogFooter>
          <button type="button" className="mdisc-button" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="mdisc-button mdisc-button-dark" disabled={busy}>{busy ? "Creating…" : "Create programme"}</button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
