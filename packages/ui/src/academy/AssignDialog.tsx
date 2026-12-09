import { useState } from "react";
import type { AcademyOrgClient } from "@matrix-os/client";
import type { AssignmentTarget, TeamOverview, TrackSummary } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { Pill } from "../studio/primitives/Pill.js";
import { StudioDialog } from "../studio/shell/StudioDialog.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { weekdayDate } from "./parts.js";

type Overview = Extract<TeamOverview, { status: "enabled" }>;
type Choice = { key: string; label: string; people: number; target: AssignmentTarget };

const DUE_DAYS = [7, 10, 14, 28] as const;

export function assignChoices(overview: Overview): Choice[] {
  return [
    ...overview.roles.map((role) => ({ key: `role:${role.role}`, label: `Role: ${role.label}`, people: role.people, target: { kind: "role", role: role.role } as const })),
    ...overview.rows.filter((row) => row.people >= 5).map((row) => ({ key: `group:${row.groupId}`, label: `Team: ${row.name}`, people: row.people, target: { kind: "group", groupId: row.groupId } as const })),
  ];
}

/** Catalog tracks first, then the tracks recommended for roles and teams. */
export function trackOptions(tracks: TrackSummary[], overview: Overview): Array<{ id: string; label: string }> {
  const options = tracks.map((track) => ({ id: track.id, label: `${track.title} · ${track.lessonCount} lessons · ${track.estimate}` }));
  for (const ref of [...overview.roles.map((role) => role.track), ...overview.rows.map((row) => row.track)]) {
    if (ref && !options.some((option) => option.id === ref.id)) options.push({ id: ref.id, label: ref.title });
  }
  return options;
}

export interface AssignDialogProps {
  open: boolean;
  onClose: () => void;
  onAssigned: (people: number) => void;
  client: AcademyOrgClient;
  orgId: string;
  overview: Overview;
  tracks: TrackSummary[];
  /** Preselected from a role card's Assign. */
  preset?: { trackId?: string; targetKey?: string };
  now?: () => Date;
}

/** Assign a track (Figma 86.10): track, who, due date and what admins will and won't see. */
export function AssignDialog({ open, onClose, onAssigned, client, orgId, overview, tracks, preset, now = () => new Date() }: AssignDialogProps) {
  const choices = assignChoices(overview);
  const options = trackOptions(tracks, overview);
  const [trackId, setTrackId] = useState(preset?.trackId ?? options[0]?.id ?? "");
  const [picked, setPicked] = useState<string[]>(preset?.targetKey ? [preset.targetKey] : choices.slice(0, 1).map((choice) => choice.key));
  const [dueDays, setDueDays] = useState<string>("10");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = choices.filter((choice) => picked.includes(choice.key));
  const people = selected.reduce((sum, choice) => sum + choice.people, 0);
  const dueAt = (days: string) => (days === "none" ? null : new Date(now().getTime() + Number(days) * 86_400_000).toISOString());
  const toggle = (key: string) => setPicked((current) => (current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]));

  const submit = () => {
    setBusy(true);
    setError(null);
    client.assignments.create({ orgId, trackId, targets: selected.map((choice) => choice.target), dueAt: dueAt(dueDays), note: note.trim() }).then(
      (result) => onAssigned(result.people),
      (cause: unknown) => {
        console.warn("[academy] assign failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("Couldn't assign. Nothing changed.");
      },
    ).finally(() => setBusy(false));
  };

  return (
    <StudioDialog open={open} onClose={onClose} title="Assign a track"
      footer={(
        <>
          <span className="sx-meta ac-faint ac-grow">{people} people · included</span>
          <Button tone="studio" variant="ghost" size="md" onClick={onClose}>Cancel</Button>
          <Button tone="studio" size="md" disabled={busy || selected.length === 0 || !trackId} onClick={submit}>Assign ({people})</Button>
        </>
      )}>
      <div className="ac-col" style={{ gap: "var(--studio-space-3)" }} data-testid="assign-dialog">
        <div className="ac-col">
          <span className="st-field-label">Track</span>
          <Select value={trackId} onValueChange={setTrackId}>
            <SelectTrigger tone="studio" aria-label="Track"><SelectValue /></SelectTrigger>
            <SelectContent>
              {options.map((option) => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="ac-col">
          <span className="st-field-label">Assign to</span>
          <div className="ac-row ac-wrap" role="group" aria-label="Assign to">
            {choices.map((choice) => (
              <button key={choice.key} type="button" className="ac-chip" style={{ background: "none", padding: 0 }} aria-pressed={picked.includes(choice.key)} onClick={() => toggle(choice.key)}>
                <Pill>{choice.label} · {choice.people}</Pill>
              </button>
            ))}
          </div>
        </div>
        <div className="ac-col">
          <span className="st-field-label">Due</span>
          <div className="ac-row">
            <Select value={dueDays} onValueChange={setDueDays}>
              <SelectTrigger tone="studio" aria-label="Due"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DUE_DAYS.map((days) => <SelectItem key={days} value={String(days)}>{weekdayDate(dueAt(String(days))!)}</SelectItem>)}
                <SelectItem value="none">No due date</SelectItem>
              </SelectContent>
            </Select>
            <span className="sx-meta ac-faint">Rabbit reminders: 3d &amp; 1d before</span>
            <InfoTip label="Each person's own rabbit reminds them. You see completion only." />
          </div>
        </div>
        <Input tone="studio" id="academy-assign-note" label="Note (optional)" value={note} maxLength={500}
          onChange={(event) => setNote(event.target.value)} placeholder="Try subagents before Q1 planning." />
        <div className="ac-callout">
          <div className="ac-col"><span className="ac-strong">Visible to you</span><span className="sx-meta">Track completion, certificates, and 5+ team aggregates.</span></div>
          <div className="ac-col"><span className="ac-strong">Always private</span><span className="sx-meta">Profiles, history, transcripts, attempts, quiz answers.</span></div>
        </div>
        {error ? <p role="alert" className="sx-meta ac-bad" style={{ margin: 0 }}>{error}</p> : null}
      </div>
    </StudioDialog>
  );
}
